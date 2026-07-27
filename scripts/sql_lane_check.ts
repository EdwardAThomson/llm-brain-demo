// sql_lane_check.ts -- exercise the SQL lane against a live PostgreSQL.
//
// Run it through `scripts/sql_lane_check.sh`, which supplies the DSN.
//
// What this proves that the unit tests cannot: that the privilege hat in
// `app/src/db.ts` actually holds. Every assertion below goes through the real
// `runSqlLane` / `PgDatabase` code path against a real server, so the claims
// are enforced facts rather than restatements of the code's own assumptions:
//
//   - the same question returns different rows and different columns per
//     persona, because Postgres refuses the rest (core spec §3);
//   - a `; RESET ROLE` chained onto generated SQL cannot escape the hat;
//   - the transaction is genuinely READ ONLY;
//   - `statement_timeout` really is 3s;
//   - the bounded retry corrects a real Postgres error, once.
//
// The model is stubbed throughout -- deliberately. There is no API key on the
// machines this runs on, and the model boundary is covered by
// `app/src/sql_lane.test.ts`. What is *not* stubbed is the database.

import { PgDatabase } from '../app/src/db.js';
import type { ModelClient, ModelResponse } from '../app/src/model_client.js';
import type { Persona } from '../app/src/personas.js';
import { describeSchema, resetSchemaCache, runSqlLane } from '../app/src/sql_lane.js';

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = ''): void {
    if (condition) {
        passed += 1;
        console.log(`  PASS  ${name}`);
    } else {
        failed += 1;
        console.log(`  FAIL  ${name}${detail === '' ? '' : `\n        ${detail}`}`);
    }
}

/** A model that hands back scripted SQL, so the lane's plumbing is what is under test. */
function stubModel(sqls: (string | null)[]): ModelClient {
    let next = 0;
    return {
        toolCall: async (): Promise<ModelResponse> => {
            const sql = sqls[next++] ?? null;
            return {
                calls: sql === null ? [] : [{ name: 'query_database', input: { sql } }],
                text: '',
                usage: { input_tokens: 0, output_tokens: 0 },
            };
        },
        // The SQL lane never synthesizes -- it ends at its envelope, and the
        // router owns the prose. Present to satisfy the interface, and throwing
        // rather than returning a placeholder so that a lane which started
        // calling it would fail loudly here instead of quietly inventing text.
        complete: () => {
            throw new Error('the SQL lane does not synthesize');
        },
    };
}

async function main(): Promise<void> {
    const db = new PgDatabase();
    const model = stubModel([]);
    const deps = { db, model };

    try {
        console.log('\nschema-in-prompt (derived from the catalog, while hatted)');
        resetSchemaCache();
        const schema = await db.withPersonaSession('support', (s) => describeSchema(s, true));
        for (const table of ['customers', 'orders', 'tickets', 'staff']) {
            check(`schema names ${table}`, schema.includes(`CREATE TABLE ${table} (`));
        }
        check('schema carries column comments', /--\s+\S/.test(schema), schema.slice(0, 200));
        check(
            'schema omits the doc lane table',
            !schema.includes('CREATE TABLE chunks') && !schema.includes('embedding'),
        );

        console.log('\npersona separation through the lane');
        const counts: Record<string, number> = {};
        for (const persona of ['support', 'analyst'] as Persona[]) {
            const r = await runSqlLane(deps, {
                question: 'how many customers?',
                persona,
                sql: 'select count(*)::int as n from customers',
            });
            counts[persona] = Number((r.rows[0] as { n: number } | undefined)?.n ?? -1);
        }
        check(
            'support sees fewer customers than analyst (row policy)',
            counts['support']! > 0 && counts['analyst']! > counts['support']!,
            `support=${counts['support']} analyst=${counts['analyst']}`,
        );

        const masked: Record<string, unknown> = {};
        for (const persona of ['support', 'analyst'] as Persona[]) {
            const r = await runSqlLane(deps, {
                question: 'revenue?',
                persona,
                sql: 'select lifetime_value from customers order by id limit 1',
            });
            masked[persona] = (r.rows[0] as { lifetime_value: unknown } | undefined)?.lifetime_value ?? null;
        }
        check(
            'lifetime_value is masked for support and present for analyst (column policy)',
            masked['support'] === null && masked['analyst'] !== null,
            `support=${String(masked['support'])} analyst=${String(masked['analyst'])}`,
        );

        console.log('\nthe hat cannot be removed');
        const escape = await runSqlLane(deps, {
            question: 'escape',
            persona: 'support',
            sql: 'select count(*) from customers; reset role',
        });
        check('multi-statement SQL is refused', /single statement/.test(escape.error ?? ''), escape.error ?? 'no error');

        // The guard above is defence in depth. This one goes *around* it,
        // straight at the session, to confirm the extended protocol -- the
        // actual enforcement -- rejects it too.
        const protocolError = await db
            .withPersonaSession('support', (s) => s.query('select 1; reset role'))
            .then(() => null)
            .catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
        check(
            'the extended protocol itself rejects two statements',
            protocolError !== null,
            protocolError ?? 'the query succeeded, which means the hat is escapable',
        );

        const roleRow = await db.withPersonaSession('support', (s) => s.query('select current_user as who'));
        check(
            'statements run as demo_readonly, not the login role',
            (roleRow.rows[0] as { who: string }).who === 'demo_readonly',
            String((roleRow.rows[0] as { who: string }).who),
        );

        console.log('\nread-only and timeout');
        const write = await runSqlLane(deps, {
            question: 'write',
            persona: 'analyst',
            sql: "insert into customers (name) values ('mallory')",
        });
        check(
            'INSERT is rejected by the READ ONLY transaction',
            /read-only|permission denied|cannot insert/i.test(write.error ?? ''),
            write.error ?? 'no error',
        );

        const timeoutStart = Date.now();
        const slow = await runSqlLane(deps, {
            question: 'sleep',
            persona: 'analyst',
            sql: 'select pg_sleep(10)',
        });
        const elapsed = Date.now() - timeoutStart;
        check(
            'statement_timeout cancels a long query in about 3s',
            /statement timeout|canceling statement/i.test(slow.error ?? '') && elapsed < 8000,
            `error=${slow.error ?? 'none'} elapsed=${elapsed}ms`,
        );

        console.log('\nthe one bounded retry, against real Postgres errors');
        const retryDeps = {
            db,
            model: stubModel(['select regio from customers limit 1', 'select region from customers limit 1']),
        };
        const retried = await runSqlLane(retryDeps, { question: 'which regions?', persona: 'analyst' });
        check('retry recovers from a bad column', retried.error === null && retried.retried, retried.error ?? '');
        check('the failed attempt is kept in the envelope', retried.first_sql === 'select regio from customers limit 1');
        check('the envelope carries the corrected SQL', retried.sql === 'select region from customers limit 1');

        const doomed = {
            db,
            model: stubModel(['select nope from customers', 'select still_nope from customers', 'select 1']),
        };
        const twice = await runSqlLane(doomed, { question: 'q', persona: 'analyst' });
        check('a second failure is final -- no unbounded loop', twice.retried && twice.error !== null, twice.error ?? '');

        console.log('\nenvelope shape the router will consume');
        const ok = await runSqlLane(deps, {
            question: 'regions',
            persona: 'analyst',
            sql: 'select region, count(*)::int as n from customers group by region order by n desc',
        });
        check('lane tag', ok.lane === 'sql');
        check('columns are reported even for the router to label', ok.columns.length === 2);
        check('row_count matches the rows returned', ok.row_count === ok.rows.length && ok.row_count > 0);
        check('timings are populated', ok.timings.execute_ms >= 0 && ok.timings.total_ms >= 0);
        check('a successful envelope carries no error', ok.error === null && !ok.retried);
    } finally {
        await db.end();
    }

    console.log(`\n${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
}

await main();
