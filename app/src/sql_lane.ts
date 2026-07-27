// The SQL lane: a question becomes SQL, the database decides what that SQL is
// allowed to see, and the result comes back in an envelope the router and the
// trace panel can both read.
//
// Core spec §3 states the flow: "Haiku gets question + schema DDL (with column
// comments) + persona, emits SQL via constrained tool call; server sets the
// persona variable and executes as `demo_readonly`; one bounded retry on
// Postgres error; Sonnet synthesizes."
//
// On the two descriptions of the same call: §3 says the lane's model emits SQL
// via a constrained tool call, and §5 says the router picks `query_database(sql)`
// from three tools. Those are one call seen from two ends, not two calls. So
// the lane exposes both entry points over one tool definition -- `runSqlLane`
// takes SQL when the router already has it, and mints its own when it does not
// (which is also the retry path). The router never has to re-describe the
// schema, and the retry never has to borrow the router's prompt.

import type { Database, PersonaSession, QueryResult } from './db.js';
import type { ModelClient, ToolSpec } from './model_client.js';
import type { Persona } from './personas.js';

/**
 * The tool the model fills in. Named for §5's `query_database(sql)` so the
 * router and this lane cannot disagree about what the call is called.
 */
export const QUERY_DATABASE_TOOL: ToolSpec = {
    name: 'query_database',
    description:
        'Answer a question about customers, orders, tickets or staff by running one read-only SQL SELECT against the demo database.',
    input_schema: {
        type: 'object',
        properties: {
            sql: {
                type: 'string',
                description:
                    'A single PostgreSQL SELECT statement. No semicolons, no CTEs writing data, no DDL. Use only the tables and columns given in the schema.',
            },
        },
        required: ['sql'],
    },
};

/**
 * How many rows travel onward to synthesis.
 *
 * Core spec §8 asks for "input truncation" and caps synthesis at 1,024 tokens.
 * A question like "list every customer" would otherwise push 500 rows into the
 * prompt and crowd out the answer. Truncation is *reported* in the envelope
 * rather than silent, so the UI can say "showing 50 of 500" instead of
 * implying the database only held 50.
 */
export const MAX_ROWS = 50;

/**
 * The tables the SQL lane is told about.
 *
 * `chunks` is deliberately absent even though the query role can see it: it is
 * the document lane's table, its useful columns are a vector and a tsvector,
 * and offering it here would invite the model to attempt retrieval as a SQL
 * query -- badly, and in the wrong lane. §3 names exactly these four.
 */
const LANE_TABLES = ['customers', 'orders', 'tickets', 'staff'] as const;

/** The result envelope, as the router receives it and the trace panel shows it. */
export interface SqlLaneResult {
    lane: 'sql';
    /** The SQL actually executed, or null if the model never produced any. */
    sql: string | null;
    /** The SQL of the first, failed attempt -- present only when a retry happened. */
    first_sql?: string;
    columns: string[];
    rows: Record<string, unknown>[];
    /** Rows returned by Postgres, before {@link MAX_ROWS} truncation. */
    row_count: number;
    truncated: boolean;
    /** Whether the one bounded retry (§3) was used. */
    retried: boolean;
    /** The Postgres or lane error that ended the attempt, or null on success. */
    error: string | null;
    timings: { generate_ms: number; execute_ms: number; total_ms: number };
}

export interface SqlLaneDeps {
    db: Database;
    model: ModelClient;
    /** Injected for tests; defaults to `Date.now`. */
    now?: () => number;
}

export interface SqlLaneRequest {
    question: string;
    persona: Persona;
    /** SQL the router already generated. Omit to have the lane generate it. */
    sql?: string;
}

/**
 * Reject anything that is not exactly one statement.
 *
 * This is defence in depth, not the defence. The real enforcement is the
 * extended query protocol in `db.ts`, which Postgres refuses to run
 * multi-statement -- see the note there about `; RESET ROLE` undoing the
 * privilege hat. The value of this check is that it fails *early and legibly*,
 * with an error naming the problem, instead of surfacing a protocol-level
 * complaint that reads like a bug in the app.
 *
 * It is a scanner rather than a regex because a semicolon inside a string
 * literal or a comment is not a statement separator, and `WHERE name = 'a;b'`
 * is perfectly legal SQL that a naive check would reject.
 *
 * Known and deliberate limit: dollar quoting (`$$a;b$$`) is not tracked, so a
 * semicolon inside one is read as a separator and the statement is refused.
 * That direction of error is the safe one -- it rejects legal SQL rather than
 * admitting a second statement -- and dollar quoting has no place in the
 * single-SELECT the tool asks for. Teaching the scanner about it would add a
 * tag-matching state machine to guard against a case that cannot arise from a
 * correct model response.
 */
export function assertSingleStatement(sql: string): void {
    let inSingle = false;
    let inDouble = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < sql.length; i += 1) {
        const ch = sql[i];
        const next = sql[i + 1];

        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inSingle) {
            // '' is an escaped quote inside a literal, not the end of one.
            if (ch === "'" && next === "'") i += 1;
            else if (ch === "'") inSingle = false;
            continue;
        }
        if (inDouble) {
            if (ch === '"' && next === '"') i += 1;
            else if (ch === '"') inDouble = false;
            continue;
        }

        if (ch === "'") inSingle = true;
        else if (ch === '"') inDouble = true;
        else if (ch === '-' && next === '-') inLineComment = true;
        else if (ch === '/' && next === '*') inBlockComment = true;
        else if (ch === ';') {
            // A single trailing semicolon is idiomatic and harmless; anything
            // after it is a second statement.
            if (sql.slice(i + 1).trim() !== '') {
                throw new Error('generated SQL must be a single statement -- refusing to execute');
            }
        }
    }

    if (inSingle || inDouble || inBlockComment) {
        throw new Error('generated SQL has an unterminated quote or comment -- refusing to execute');
    }
}

/** Strip a lone trailing semicolon so the extended protocol gets a bare statement. */
function normaliseSql(sql: string): string {
    return sql.trim().replace(/;\s*$/, '');
}

interface ColumnRow {
    table_name: string;
    column_name: string;
    data_type: string;
    comment: string | null;
}

let cachedSchema: string | undefined;

/**
 * Render the schema the model is given, read from the live catalog while
 * hatted.
 *
 * Derived, never curated. `information_schema.columns` is privilege-filtered,
 * so what this returns is by construction what `demo_readonly` can actually
 * reach -- a hand-maintained DDL constant would drift, and drift here means
 * the model confidently writing `SELECT lifetime_value` for a persona whose
 * view masks it.
 *
 * Column comments come from the `core` base tables. The persona views do not
 * inherit comments, and `pg_description` is world-readable, so this reads real
 * documentation without needing any privilege on `core` -- which the query
 * role does not have and must not be given.
 *
 * The catalog is reached by joining `pg_class`/`pg_namespace` rather than by
 * casting `'core.customers'::regclass`, and that is not a stylistic
 * preference: the regclass cast performs a schema **permission check** and
 * fails with `permission denied for schema core` under the hat, while a plain
 * catalog join does not. The comments are readable; naming the schema in a
 * cast is what is refused.
 *
 * Cached per process: the view *shape* does not vary by persona (only the rows
 * and the masked values do), so one render serves both.
 */
export async function describeSchema(session: PersonaSession, refresh = false): Promise<string> {
    if (cachedSchema !== undefined && !refresh) return cachedSchema;

    const result = await session.query(
        `select c.table_name,
                c.column_name,
                c.data_type,
                col_description(a.attrelid, a.attnum) as comment
           from information_schema.columns c
           join pg_catalog.pg_class t
             on t.relname = c.table_name
           join pg_catalog.pg_namespace n
             on n.oid = t.relnamespace
            and n.nspname = 'core'
           join pg_catalog.pg_attribute a
             on a.attrelid = t.oid
            and a.attname = c.column_name
          where c.table_schema = 'public'
            and c.table_name = any($1::text[])
          order by c.table_name, c.ordinal_position`,
        [[...LANE_TABLES]],
    );

    const rows = result.rows as unknown as ColumnRow[];
    const byTable = new Map<string, ColumnRow[]>();
    for (const row of rows) {
        const list = byTable.get(row.table_name) ?? [];
        list.push(row);
        byTable.set(row.table_name, list);
    }

    const blocks: string[] = [];
    for (const table of LANE_TABLES) {
        const columns = byTable.get(table);
        if (columns === undefined || columns.length === 0) continue;

        const lines = columns.map((col) => {
            // First sentence only. The schema comments are written for humans
            // reading infra/schema.sql and run to several lines each; the whole
            // set would dominate a 512-token routing call (§8).
            const note = col.comment === null ? '' : `  -- ${firstSentence(col.comment)}`;
            return `    ${col.column_name} ${col.data_type},${note}`;
        });
        blocks.push(`CREATE TABLE ${table} (\n${lines.join('\n')}\n);`);
    }

    cachedSchema = blocks.join('\n\n');
    return cachedSchema;
}

/** Reset the memoised schema. Tests and the checks script. */
export function resetSchemaCache(): void {
    cachedSchema = undefined;
}

function firstSentence(text: string): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    const stop = flat.indexOf('. ');
    return stop === -1 ? flat : flat.slice(0, stop + 1);
}

function systemPrompt(schema: string, persona: Persona): string {
    return [
        'You write PostgreSQL for a read-only reporting database. Answer the question by calling query_database with one SELECT statement.',
        '',
        'Rules:',
        '- One statement. No semicolons inside it, no DDL, no writes; the connection is read-only and will reject them.',
        '- Use only these tables and columns.',
        '- Prefer aggregates over returning many rows.',
        `- The caller's persona is "${persona}". Row-level security is applied by the database, so some rows and some columns will come back empty for this persona. That is correct and is not an error to work around.`,
        '',
        'Schema:',
        '',
        schema,
    ].join('\n');
}

/**
 * Ask the model for SQL. `priorAttempt` present means this is the one retry
 * §3 allows, and the failed SQL plus the database's own error text go into the
 * prompt -- Postgres error messages name the missing column or the syntax
 * position, which is the most useful correction signal available.
 */
async function generateSql(
    deps: SqlLaneDeps,
    question: string,
    persona: Persona,
    schema: string,
    priorAttempt?: { sql: string; error: string },
): Promise<string | null> {
    const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: question }];

    if (priorAttempt !== undefined) {
        messages.push({
            role: 'assistant',
            content: `I ran this SQL:\n${priorAttempt.sql}`,
        });
        messages.push({
            role: 'user',
            content: `PostgreSQL rejected it:\n${priorAttempt.error}\n\nCall query_database once more with corrected SQL. If the error is a permission or empty-result matter rather than a mistake in the SQL, return the closest query you can that the schema supports.`,
        });
    }

    const response = await deps.model.toolCall({
        role: 'router',
        system: systemPrompt(schema, persona),
        messages,
        tools: [QUERY_DATABASE_TOOL],
        toolChoice: { name: QUERY_DATABASE_TOOL.name },
    });

    const call = response.calls.find((c) => c.name === QUERY_DATABASE_TOOL.name);
    const sql = call?.input['sql'];

    // A model that answers in prose despite a forced tool choice, or fills the
    // tool in with the wrong type, is a null result rather than a thrown error:
    // the router still wants an envelope it can show and reason about.
    return typeof sql === 'string' && sql.trim() !== '' ? sql : null;
}

/**
 * Run the lane end to end.
 *
 * The whole flow happens inside **one** hatted transaction, so the schema the
 * model is shown and the query it then runs are read through the same
 * privileges and the same persona. Splitting them across two transactions
 * would leave a window where the two could disagree.
 */
export async function runSqlLane(deps: SqlLaneDeps, request: SqlLaneRequest): Promise<SqlLaneResult> {
    const now = deps.now ?? Date.now;
    const started = now();
    let generateMs = 0;
    let executeMs = 0;

    return deps.db.withPersonaSession(request.persona, async (session) => {
        const envelope = (partial: Partial<SqlLaneResult>): SqlLaneResult => ({
            lane: 'sql',
            sql: null,
            columns: [],
            rows: [],
            row_count: 0,
            truncated: false,
            retried: false,
            error: null,
            timings: { generate_ms: generateMs, execute_ms: executeMs, total_ms: now() - started },
            ...partial,
        });

        const schema = await describeSchema(session);

        let sql = request.sql ?? null;
        if (sql === null) {
            const at = now();
            sql = await generateSql(deps, request.question, request.persona, schema);
            generateMs += now() - at;
        }

        if (sql === null) {
            return envelope({ error: 'the model did not produce any SQL' });
        }

        const attempt = await execute(session, sql, now);
        executeMs += attempt.ms;

        if (attempt.ok) {
            return envelope({ sql: normaliseSql(sql), ...shape(attempt.result) });
        }

        // The one bounded retry. Bounded means bounded: the corrected SQL is
        // executed once and its failure is final. A loop here would turn a
        // model that misunderstands the schema into an unbounded bill on the
        // client's key (§8), and the second failure is more informative to the
        // user than a third attempt would be.
        const at = now();
        const corrected = await generateSql(deps, request.question, request.persona, schema, {
            sql,
            error: attempt.error,
        });
        generateMs += now() - at;

        if (corrected === null) {
            return envelope({ sql: normaliseSql(sql), retried: true, error: attempt.error });
        }

        const second = await execute(session, corrected, now);
        executeMs += second.ms;

        return envelope({
            sql: normaliseSql(corrected),
            first_sql: normaliseSql(sql),
            retried: true,
            ...(second.ok ? shape(second.result) : { error: second.error }),
        });
    });
}

type Attempt = { ok: true; result: QueryResult; ms: number } | { ok: false; error: string; ms: number };

async function execute(session: PersonaSession, sql: string, now: () => number): Promise<Attempt> {
    const at = now();
    try {
        assertSingleStatement(sql);
        const result = await session.query(normaliseSql(sql));
        return { ok: true, result, ms: now() - at };
    } catch (error) {
        return { ok: false, error: errorText(error), ms: now() - at };
    }
}

function shape(result: QueryResult): Pick<SqlLaneResult, 'columns' | 'rows' | 'row_count' | 'truncated'> {
    return {
        columns: result.columns,
        rows: result.rows.slice(0, MAX_ROWS),
        row_count: result.rows.length,
        truncated: result.rows.length > MAX_ROWS,
    };
}

/**
 * Postgres errors carry a `message` plus useful fields (`hint`, `position`).
 * The message alone is what goes to the model and the UI: `hint` is often
 * "Perhaps you meant to reference the column ..." and is genuinely helpful, so
 * it is appended when present.
 */
function errorText(error: unknown): string {
    if (error instanceof Error) {
        const hint = (error as { hint?: unknown }).hint;
        return typeof hint === 'string' && hint !== '' ? `${error.message} (hint: ${hint})` : error.message;
    }
    return String(error);
}
