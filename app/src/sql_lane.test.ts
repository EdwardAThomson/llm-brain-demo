// SQL lane unit tests: the model boundary and the envelope.
//
// What these cover is the half of core spec §3 that needs no database -- tool
// call parsing, the bounded retry, truncation, and the single-statement guard.
// The database half (the privilege hat, RLS through the lane, the read-only
// transaction, the statement timeout) is proven by `scripts/sql_lane_check.sh`
// against a live server, because a fake `Database` here would only be
// re-asserting what this file already assumes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Database, PersonaSession, QueryResult } from './db.js';
import type { ModelClient, ModelRequest, ModelResponse } from './model_client.js';
import { MAX_ROWS, assertSingleStatement, runSqlLane } from './sql_lane.js';

/** A session whose answers are scripted per SQL text, in call order. */
function fakeDb(answers: (QueryResult | Error)[]): { db: Database; seen: string[] } {
    const seen: string[] = [];
    let next = 0;

    const session: PersonaSession = {
        query: async (sql) => {
            // The schema read is the lane's own catalog query; serve it from
            // outside the script so tests only describe the queries they care
            // about.
            if (sql.includes('information_schema.columns')) {
                return {
                    columns: ['table_name', 'column_name', 'data_type', 'comment'],
                    rows: [
                        { table_name: 'customers', column_name: 'id', data_type: 'integer', comment: 'Row id.' },
                        {
                            table_name: 'customers',
                            column_name: 'region',
                            data_type: 'text',
                            comment: 'Sales region. Long trailing prose that should be cut.',
                        },
                    ],
                };
            }

            seen.push(sql);
            const answer = answers[next++];
            if (answer === undefined) throw new Error(`unexpected query: ${sql}`);
            if (answer instanceof Error) throw answer;
            return answer;
        },
    };

    return {
        seen,
        db: {
            withPersonaSession: async (_persona, fn) => fn(session),
            end: async () => undefined,
        },
    };
}

/** A model that returns a scripted SQL string per call. */
function fakeModel(sqls: (string | null)[]): { model: ModelClient; requests: ModelRequest[] } {
    const requests: ModelRequest[] = [];
    let next = 0;

    return {
        requests,
        model: {
            toolCall: async (request): Promise<ModelResponse> => {
                requests.push(request);
                const sql = sqls[next++];
                return {
                    calls: sql === null || sql === undefined ? [] : [{ name: 'query_database', input: { sql } }],
                    text: '',
                    usage: { input_tokens: 0, output_tokens: 0 },
                };
            },
            // Synthesis belongs to the router, not to this lane. Throwing keeps
            // that boundary testable: if the lane ever reached for prose, this
            // suite would say so rather than accept a stub's answer.
            complete: () => {
                throw new Error('the SQL lane does not synthesize');
            },
        },
    };
}

const rows = (n: number): QueryResult => ({
    columns: ['id'],
    rows: Array.from({ length: n }, (_, i) => ({ id: i })),
});

describe('assertSingleStatement', () => {
    it('accepts one statement, with or without a trailing semicolon', () => {
        assertSingleStatement('select 1');
        assertSingleStatement('select 1;');
        assertSingleStatement('select 1;   \n  ');
    });

    it('rejects a second statement -- the ; RESET ROLE escape', () => {
        assert.throws(() => assertSingleStatement('select 1; reset role'), /single statement/);
        assert.throws(() => assertSingleStatement('select 1; drop table customers'), /single statement/);
    });

    it('allows a semicolon inside a string literal or comment', () => {
        // A naive regex check rejects these, and they are legal SQL.
        assertSingleStatement("select * from customers where name = 'a;b'");
        assertSingleStatement("select * from customers where name = 'it''s a;b'");
        assertSingleStatement('select 1 -- a ; comment\n');
        assertSingleStatement('select 1 /* a ; comment */');
        assertSingleStatement('select "odd;name" from customers');
    });

    it('rejects an unterminated quote rather than guessing', () => {
        assert.throws(() => assertSingleStatement("select 'unterminated"), /unterminated/);
    });

    it('errs toward refusal on dollar quoting, which it does not track', () => {
        // Pinned rather than fixed. `$$a;b$$` is legal SQL and this refuses it,
        // which is the safe direction of error -- and dollar quoting cannot
        // arise from a correct response to a "one SELECT" tool.
        assert.throws(() => assertSingleStatement('select $$a;b$$'), /single statement/);
    });
});

describe('runSqlLane', () => {
    it('executes router-supplied SQL without calling the model', async () => {
        const { db, seen } = fakeDb([rows(2)]);
        const { model, requests } = fakeModel([]);

        const result = await runSqlLane({ db, model }, {
            question: 'how many customers?',
            persona: 'analyst',
            sql: 'select id from customers',
        });

        assert.equal(requests.length, 0, 'the router already had the SQL');
        assert.deepEqual(seen, ['select id from customers']);
        assert.equal(result.lane, 'sql');
        assert.equal(result.row_count, 2);
        assert.equal(result.retried, false);
        assert.equal(result.error, null);
    });

    it('generates SQL when the router did not, and shows the model the schema', async () => {
        const { db } = fakeDb([rows(1)]);
        const { model, requests } = fakeModel(['select count(*) from customers']);

        const result = await runSqlLane({ db, model }, { question: 'how many?', persona: 'support' });

        assert.equal(result.sql, 'select count(*) from customers');
        assert.equal(requests.length, 1);
        // Derived schema, first sentence of each comment, and the persona.
        assert.match(requests[0]!.system, /CREATE TABLE customers/);
        assert.match(requests[0]!.system, /Sales region\./);
        assert.doesNotMatch(requests[0]!.system, /trailing prose/);
        assert.match(requests[0]!.system, /persona is "support"/);
        // Constrained: the tool is forced, not merely offered.
        assert.deepEqual(requests[0]!.toolChoice, { name: 'query_database' });
    });

    it('retries exactly once on a Postgres error, feeding back the error text', async () => {
        const { db, seen } = fakeDb([new Error('column "regio" does not exist'), rows(3)]);
        const { model, requests } = fakeModel(['select regio from customers', 'select region from customers']);

        const result = await runSqlLane({ db, model }, { question: 'regions?', persona: 'analyst' });

        assert.equal(seen.length, 2, 'one failed attempt, one correction');
        assert.equal(result.retried, true);
        assert.equal(result.error, null);
        assert.equal(result.sql, 'select region from customers');
        assert.equal(result.first_sql, 'select regio from customers');
        assert.equal(result.row_count, 3);
        assert.match(requests[1]!.messages.at(-1)!.content, /column "regio" does not exist/);
    });

    it('does not retry a second time -- the bound in §3 is one', async () => {
        const { db, seen } = fakeDb([new Error('boom one'), new Error('boom two')]);
        const { model } = fakeModel(['select 1', 'select 2', 'select 3']);

        const result = await runSqlLane({ db, model }, { question: 'q', persona: 'analyst' });

        assert.equal(seen.length, 2, 'stopped after the retry, did not loop');
        assert.equal(result.retried, true);
        assert.equal(result.error, 'boom two');
        assert.equal(result.rows.length, 0);
    });

    it('reports a model that produced no SQL rather than throwing', async () => {
        const { db } = fakeDb([]);
        const { model } = fakeModel([null]);

        const result = await runSqlLane({ db, model }, { question: 'q', persona: 'support' });

        assert.equal(result.sql, null);
        assert.match(result.error ?? '', /did not produce any SQL/);
    });

    it('keeps the failed SQL when the retry itself produces nothing', async () => {
        const { db } = fakeDb([new Error('bad column')]);
        const { model } = fakeModel(['select nope from customers', null]);

        const result = await runSqlLane({ db, model }, { question: 'q', persona: 'support' });

        assert.equal(result.sql, 'select nope from customers');
        assert.equal(result.retried, true);
        assert.equal(result.error, 'bad column');
    });

    it('truncates rows and says so, keeping the true count', async () => {
        const { db } = fakeDb([rows(MAX_ROWS + 7)]);
        const { model } = fakeModel([]);

        const result = await runSqlLane({ db, model }, {
            question: 'everything',
            persona: 'analyst',
            sql: 'select id from customers',
        });

        assert.equal(result.rows.length, MAX_ROWS);
        assert.equal(result.row_count, MAX_ROWS + 7, 'the real count survives truncation');
        assert.equal(result.truncated, true);
    });

    it('refuses multi-statement SQL before it reaches the database', async () => {
        const { db, seen } = fakeDb([rows(1)]);
        const { model } = fakeModel([null]);

        const result = await runSqlLane({ db, model }, {
            question: 'q',
            persona: 'support',
            sql: 'select 1; reset role',
        });

        assert.equal(seen.length, 0, 'never executed');
        assert.match(result.error ?? '', /single statement/);
    });

    it('records timings in the envelope', async () => {
        const { db } = fakeDb([rows(1)]);
        const { model } = fakeModel(['select 1']);
        let clock = 1000;

        const result = await runSqlLane({ db, model, now: () => (clock += 5) }, {
            question: 'q',
            persona: 'analyst',
        });

        assert.ok(result.timings.generate_ms > 0);
        assert.ok(result.timings.execute_ms > 0);
        assert.ok(result.timings.total_ms > 0);
    });
});
