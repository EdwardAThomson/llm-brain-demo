// Unit tests for the doc lane's pure parts and its plumbing.
//
// What these can prove: the fusion arithmetic, the envelope shape, that both
// searches are bound to one hatted session, and that the pinned embedding model
// still matches the one ingestion used.
//
// What they cannot prove, and must not be mistaken for: that retrieval returns
// the right chunks, or that a management chunk is invisible to support. Those
// are database behaviour, and a stubbed session has no row-level security to
// violate -- the SQL lane already learned this the expensive way, where a fake
// session endorsed a retry that could not work against a real transaction.
// `scripts/doc_lane_check.sh` is where those claims are actually tested.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { KEYWORD_SEARCH_SQL, TsvectorKeywordSearch } from './adapters/keyword_search.js';
import type { Chunk, ScoredChunk } from './adapters/types.js';
import { RETRIEVAL_TOP_K, rowToScoredChunk } from './adapters/types.js';
import { PgVectorSearch, VECTOR_SEARCH_SQL, toVectorLiteral } from './adapters/vector_search.js';
import type { Database, PersonaSession, QueryResult } from './db.js';
import { FUSED_TOP_N, RRF_K, reciprocalRankFusion, runDocLane } from './doc_lane.js';
import { EMBED_DIM } from './embedder.js';

const chunk = (id: string, extra: Partial<Chunk> = {}): Chunk => ({
    id,
    doc_id: `doc-${id}`,
    title: `Title ${id}`,
    section: 'Section',
    acl: 'public',
    text: `text of ${id}`,
    ...extra,
});

const hit = (id: string, rank: number, score = 0.5): ScoredChunk => ({ chunk: chunk(id), rank, score });

// The model/width pin against scripts/ingest.ts is asserted in
// scripts/doc_lane_check.ts, not here. Importing the ingest script from this
// file would pull it under tsconfig.test.json's stricter settings
// (noUncheckedIndexedAccess), which tsconfig.scripts.json does not set -- so the
// import fails typecheck for reasons that have nothing to do with this lane.
// Aligning the two configs is worth doing and is recorded in LATER.md.

// --- reciprocal rank fusion -------------------------------------------------

test('a chunk found by both lanes outranks one found by either alone', () => {
    // The property that justifies fusing at all. The chunk ranked 2nd and 3rd
    // must beat the chunks each lane ranked 1st.
    const fused = reciprocalRankFusion(
        [hit('both', 2), hit('vector-only', 1)],
        [hit('both', 3), hit('keyword-only', 1)],
    );

    assert.equal(fused[0]?.chunk.id, 'both');
    assert.equal(fused[0]?.rrf_score, 1 / (RRF_K + 2) + 1 / (RRF_K + 3));
    assert.ok((fused[0]?.rrf_score ?? 0) > (fused[1]?.rrf_score ?? 0));
});

test('a chunk in one lane only keeps that lane hit and nulls the other', () => {
    const fused = reciprocalRankFusion([hit('v', 1, 0.25)], [hit('k', 1, 3.5)]);
    const v = fused.find((f) => f.chunk.id === 'v');
    const k = fused.find((f) => f.chunk.id === 'k');

    assert.deepEqual(v?.vector, { rank: 1, score: 0.25 });
    assert.equal(v?.keyword, null);
    assert.equal(k?.vector, null);
    // Both lanes' native scores survive fusion: §4 requires the UI to show
    // them, and they are incomparable units, so neither is normalised away.
    assert.deepEqual(k?.keyword, { rank: 1, score: 3.5 });
});

test('fusion merges by chunk id, not object identity', () => {
    // The two lanes return separate row objects for the same database row. If
    // fusion compared objects it would never merge anything, and the symptom --
    // more results than expected, all plausible -- reads as a ranking quirk.
    const fused = reciprocalRankFusion([hit('same', 1)], [hit('same', 1)]);

    assert.equal(fused.length, 1);
    assert.equal(fused[0]?.rrf_score, 2 / (RRF_K + 1));
});

test('fusion cuts to the spec top-4 and orders by fused score', () => {
    const many = Array.from({ length: RETRIEVAL_TOP_K }, (_, i) => hit(`v${i}`, i + 1));
    const fused = reciprocalRankFusion(many, []);

    assert.equal(FUSED_TOP_N, 4);
    assert.equal(fused.length, FUSED_TOP_N);
    assert.deepEqual(
        fused.map((f) => f.chunk.id),
        ['v0', 'v1', 'v2', 'v3'],
    );
});

test('ties resolve deterministically rather than by map insertion order', () => {
    // Same rank in the same lane -> same RRF score. The order must still be
    // fixed, or the demo's output shifts between runs for no visible reason.
    const a = reciprocalRankFusion([hit('b', 1), hit('a', 1)], []);
    const b = reciprocalRankFusion([hit('a', 1), hit('b', 1)], []);

    assert.deepEqual(
        a.map((f) => f.chunk.id),
        b.map((f) => f.chunk.id),
    );
});

test('fusion of two empty lanes is empty, not an error', () => {
    assert.deepEqual(reciprocalRankFusion([], []), []);
});

// --- row mapping ------------------------------------------------------------

test('a chunks row maps to a ScoredChunk, converting id and null section', () => {
    const mapped = rowToScoredChunk(
        { id: 7, doc_id: 'refund-policy', title: 'Refunds', section: null, acl: 'public', content: 'body', score: '0.5' },
        3,
    );

    // integer id -> string, because a citation is a label and not arithmetic.
    assert.equal(mapped.chunk.id, '7');
    // A preamble chunk has no heading; empty string beats the string "null".
    assert.equal(mapped.chunk.section, '');
    assert.equal(mapped.rank, 3);
    // node-pg hands back some numerics as strings, and a string score sorts
    // lexicographically wherever a caller sorts it.
    assert.equal(mapped.score, 0.5);
    assert.equal(typeof mapped.score, 'number');
});

// --- the search adapters ----------------------------------------------------

test('neither search query filters on acl', () => {
    // The demo's entire governance claim on this lane. An app-side acl
    // predicate would pass every other test in this file while moving the
    // enforcement to the layer core spec §4 argues against.
    for (const sql of [VECTOR_SEARCH_SQL, KEYWORD_SEARCH_SQL]) {
        assert.ok(!/\bacl\s*=/.test(sql), `acl predicate in: ${sql}`);
    }
});

test('both searches bind their parameters rather than interpolating', async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const session: PersonaSession = {
        query: async (sql, values = []) => {
            calls.push({ sql, values });
            return { columns: [], rows: [] };
        },
    };

    const evil = "refund'; RESET ROLE; --";
    await new PgVectorSearch(session).search([0.1, 0.2], 8);
    await new TsvectorKeywordSearch(session).search(evil, 8);

    // Binding is what keeps node-pg on the extended query protocol, which
    // Postgres refuses to run more than one statement over -- the same property
    // the SQL lane's injection defence rests on.
    assert.deepEqual(calls[0]?.values, ['[0.1,0.2]', 8]);
    assert.deepEqual(calls[1]?.values, [evil, 8]);
    for (const call of calls) assert.ok(!call.sql.includes(evil));
});

test('toVectorLiteral produces pgvector text format, not a JS array', () => {
    assert.equal(toVectorLiteral([1, -0.5, 0]), '[1,-0.5,0]');
});

// --- the lane ---------------------------------------------------------------

const chunkRow = (id: number, score: number, acl = 'public'): Record<string, unknown> => ({
    id,
    doc_id: 'refund-policy',
    title: 'Refund Policy',
    section: 'Partial refunds',
    acl,
    content: 'Partial refunds are issued within 14 days.',
    score,
});

/** A database whose session records every statement, and returns canned rows. */
function fakeDb(rows: Record<string, unknown>[]): { db: Database; personas: string[]; sql: string[] } {
    const personas: string[] = [];
    const sql: string[] = [];
    const db: Database = {
        withPersonaSession: async (persona, fn) => {
            personas.push(persona);
            const session: PersonaSession = {
                query: async (text): Promise<QueryResult> => {
                    sql.push(text);
                    return { columns: [], rows };
                },
            };
            return fn(session);
        },
        end: async () => {},
    };
    return { db, personas, sql };
}

const stubEmbedder = { embed: async () => Array.from({ length: EMBED_DIM }, () => 0.01) };

test('the lane runs both searches under one persona session', async () => {
    const { db, personas, sql } = fakeDb([chunkRow(1, 0.1)]);

    const result = await runDocLane(
        {
            db,
            embedder: stubEmbedder,
            searches: (session) => ({
                vector: new PgVectorSearch(session),
                keyword: new TsvectorKeywordSearch(session),
            }),
        },
        { query: 'partial refunds', persona: 'support' },
    );

    // One hat, worn once, for both halves of the answer -- so the two lanes
    // cannot be assembled from two different privilege states.
    assert.deepEqual(personas, ['support']);
    assert.equal(sql.length, 2);
    assert.equal(result.lane, 'docs');
    assert.equal(result.error, null);
    assert.equal(result.counts.fused, 1);
});

test('the lane asks each search for the spec top-8', async () => {
    const limits: unknown[] = [];
    const db: Database = {
        withPersonaSession: async (_persona, fn) =>
            fn({
                query: async (_sql, values = []) => {
                    limits.push(values[1]);
                    return { columns: [], rows: [] };
                },
            }),
        end: async () => {},
    };

    await runDocLane(
        {
            db,
            embedder: stubEmbedder,
            searches: (session) => ({
                vector: new PgVectorSearch(session),
                keyword: new TsvectorKeywordSearch(session),
            }),
        },
        { query: 'q', persona: 'analyst' },
    );

    assert.equal(RETRIEVAL_TOP_K, 8);
    assert.deepEqual(limits, [8, 8]);
});

test('an embedding failure fails the lane rather than degrading to keyword-only', async () => {
    const { db, sql } = fakeDb([chunkRow(1, 0.1)]);

    const result = await runDocLane(
        {
            db,
            embedder: {
                embed: async () => {
                    throw new Error('onnx model missing');
                },
            },
            searches: (session) => ({
                vector: new PgVectorSearch(session),
                keyword: new TsvectorKeywordSearch(session),
            }),
        },
        { query: 'q', persona: 'support' },
    );

    // Silently answering from one lane would let synthesis cite half a hybrid
    // with full confidence, and the trace panel would show nothing wrong.
    assert.match(result.error ?? '', /onnx model missing/);
    assert.deepEqual(result.chunks, []);
    assert.equal(sql.length, 0, 'no search should run without an embedding');
});

test('a database failure comes back as an envelope, not a thrown exception', async () => {
    const db: Database = {
        withPersonaSession: async () => {
            throw new Error('relation "core.chunks" does not exist');
        },
        end: async () => {},
    };

    const result = await runDocLane(
        { db, embedder: stubEmbedder, searches: () => ({ vector: null as never, keyword: null as never }) },
        { query: 'q', persona: 'support' },
    );

    assert.match(result.error ?? '', /core\.chunks/);
    assert.equal(result.counts.fused, 0);
});

test('timings are reported for each stage', async () => {
    const { db } = fakeDb([]);
    let clock = 1000;
    const now = (): number => (clock += 5);

    const result = await runDocLane(
        {
            db,
            embedder: stubEmbedder,
            now,
            searches: (session) => ({
                vector: new PgVectorSearch(session),
                keyword: new TsvectorKeywordSearch(session),
            }),
        },
        { query: 'q', persona: 'support' },
    );

    // The trace panel shows these; a zero everywhere would mean the stopwatch
    // was never started rather than that the work was fast.
    assert.ok(result.timings.embed_ms > 0);
    assert.ok(result.timings.vector_ms > 0);
    assert.ok(result.timings.keyword_ms > 0);
    assert.ok(result.timings.total_ms >= result.timings.embed_ms);
});
