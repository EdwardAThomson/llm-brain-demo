// The Postgres connection and the per-request privilege hat.
//
// `wiki/rls_contract.md` and the commentary in `infra/roles.sql` specify a
// protocol the application owes the database on every request. This module is
// the only implementation of it, so there is exactly one place that can get it
// wrong:
//
//     BEGIN READ ONLY;
//       SET LOCAL ROLE demo_readonly;
//       SET LOCAL statement_timeout = '3s';
//       SET LOCAL app.persona = 'support';   -- from the signed cookie
//       <one statement, extended protocol>
//     COMMIT;
//
// Nothing above this module is allowed to open its own connection. The lanes
// receive a `PersonaSession` that is already hatted and can do nothing else.

import pg from 'pg';

import type { Persona } from './personas.js';
import { personaSql } from './personas.js';

/**
 * Core spec §3: the query role runs with `statement_timeout = 3s`.
 *
 * Set per transaction as well as on the role. `SET LOCAL ROLE` changes
 * privileges only -- it does **not** apply the role's `ALTER ROLE ... SET`
 * values, because those attach to a session that *logs in* as the role, which
 * this one never does (the role is NOLOGIN). Without this line the timeout
 * silently would not apply.
 */
export const STATEMENT_TIMEOUT = '3s';

/** The role the demo's generated SQL executes as. */
export const QUERY_ROLE = 'demo_readonly';

/**
 * A result set, flattened to what the lanes and the trace panel need.
 *
 * `columns` is carried separately rather than recovered from
 * `Object.keys(rows[0])`, because a query returning zero rows still has a
 * column list, and "no rows" and "no columns" mean very different things to a
 * model being asked to explain the answer.
 */
export interface QueryResult {
    columns: string[];
    rows: Record<string, unknown>[];
}

/**
 * A transaction that is already wearing the hat.
 *
 * The only thing a caller can do with it is run one statement at a time. It
 * deliberately exposes no way to commit, roll back, change role, or reach the
 * underlying client: those are {@link withPersonaSession}'s business, and a
 * lane that could touch them could undo the guarantees above.
 */
export interface PersonaSession {
    /**
     * Run a single statement under the hat.
     *
     * `values` defaults to an empty array on purpose, and the default is
     * load-bearing rather than cosmetic. Passing a values array puts node-pg
     * on the **extended query protocol**, which Postgres refuses to run more
     * than one statement over. That is what stops model-generated SQL from
     * chaining `; RESET ROLE` and stepping out of the hat -- `SET LOCAL ROLE`
     * is undone by a plain `RESET ROLE`, so without single-statement
     * enforcement every other guarantee here is bypassable by a semicolon.
     */
    query(sql: string, values?: unknown[]): Promise<QueryResult>;
}

/**
 * What the lanes need from the database, as an interface so tests can supply
 * their own without a server.
 *
 * This is not a fifth entry in the adapter seam (`app/src/adapters/`): that
 * seam exists because core spec §2 names two runtime profiles for retrieval,
 * session and rate-limiting. The SQL lane has no Cloudflare counterpart -- §3
 * calls it "identical to the hosted profile ... the portable centrepiece" --
 * so this type is here to make the hat testable, not to abstract a runtime.
 */
export interface Database {
    withPersonaSession<T>(persona: Persona, fn: (session: PersonaSession) => Promise<T>): Promise<T>;
    end(): Promise<void>;
}

function toResult(result: pg.QueryResult): QueryResult {
    return {
        columns: result.fields.map((f) => f.name),
        rows: result.rows as Record<string, unknown>[],
    };
}

/**
 * Postgres-backed {@link Database}.
 *
 * The pool connects with the app's own DSN (`DATABASE_URL`). That account is
 * *not* the query role: `demo_readonly` is NOLOGIN by design, a privilege hat
 * rather than an account, which is why no database credential for it exists
 * anywhere in this repository.
 */
export class PgDatabase implements Database {
    private readonly pool: pg.Pool;

    constructor(connectionString: string = requireDatabaseUrl()) {
        this.pool = new pg.Pool({ connectionString });
    }

    async withPersonaSession<T>(persona: Persona, fn: (session: PersonaSession) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();

        try {
            // Order matters and is the contract's, not a preference. READ ONLY
            // must be part of BEGIN (it cannot be set once the transaction has
            // done work), and the persona has to be in place before the
            // caller's statement, or policies evaluate against an unset
            // variable -- which fails closed, but as a confusing empty result
            // rather than an error.
            await client.query('BEGIN READ ONLY');
            await client.query(`SET LOCAL ROLE ${QUERY_ROLE}`);
            await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);

            const persona_ = personaSql(persona);
            await client.query(persona_.text, persona_.values);

            // Every caller statement runs inside its own savepoint. This is
            // not defensive garnish -- without it the lane's one bounded retry
            // (§3) cannot work at all: a failed statement puts PostgreSQL into
            // "current transaction is aborted, commands ignored until end of
            // transaction block", so the *corrected* SQL fails too, with an
            // error that has nothing to do with the correction. The savepoint
            // makes a failed attempt recoverable without giving up the hat,
            // which a fresh transaction would have to re-establish.
            //
            // ROLLBACK TO SAVEPOINT is one of the few things an aborted
            // transaction still accepts, which is what makes this work.
            const session: PersonaSession = {
                query: async (sql, values = []) => {
                    await client.query('SAVEPOINT lane_stmt');
                    try {
                        const result = toResult(await client.query({ text: sql, values }));
                        await client.query('RELEASE SAVEPOINT lane_stmt');
                        return result;
                    } catch (error) {
                        await client.query('ROLLBACK TO SAVEPOINT lane_stmt');
                        throw error;
                    }
                },
            };

            const out = await fn(session);
            await client.query('COMMIT');
            return out;
        } catch (error) {
            // Best-effort: a statement_timeout or a syntax error leaves the
            // transaction aborted, and ROLLBACK is the only thing Postgres will
            // accept next. If even that fails the connection is unusable, and
            // swallowing the rollback error keeps the *original* error -- the
            // one that explains what happened -- as the thing the caller sees.
            try {
                await client.query('ROLLBACK');
            } catch {
                /* the original error below is the informative one */
            }
            throw error;
        } finally {
            client.release();
        }
    }

    async end(): Promise<void> {
        await this.pool.end();
    }
}

/**
 * Read `DATABASE_URL`, or fail loudly at construction.
 *
 * Deliberately no default of `postgres://localhost/...`: a wrong-but-plausible
 * default turns "you did not configure the app" into "the app cannot find your
 * tables", which is a much worse error to debug. The compose file always sets
 * this variable.
 */
export function requireDatabaseUrl(): string {
    const url = process.env['DATABASE_URL'];
    if (url === undefined || url === '') {
        throw new Error('DATABASE_URL is not set -- see .env.example and infra/docker-compose.yml');
    }
    return url;
}
