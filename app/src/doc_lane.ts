// The doc lane: a question becomes a pair of searches, the database decides
// which chunks exist for this persona, and reciprocal rank fusion decides which
// four of them are worth a synthesis budget.
//
// Core spec §4 states the flow in one sentence:
//
//     Retrieval: embed query -> pgvector top-8 (`<=>` cosine) -> tsvector
//     top-8 -> reciprocal-rank-fusion merge -> top-4 to Sonnet. UI displays
//     chunks with scores and source documents, mirroring the SQL lane's
//     transparency.
//
// Every constant below traces to that sentence. The lane stops at the envelope:
// synthesis and citations belong to the router (§5), not here.

// Imported through the seam's barrel rather than from the implementation
// files: `adapters/index.ts` exists so lanes name one path and never reach into
// an implementation directly.
import type { Chunk, KeywordSearch, ScoredChunk, VectorSearch } from './adapters/index.js';
import { RETRIEVAL_TOP_K } from './adapters/index.js';
import type { Database } from './db.js';
import type { QueryEmbedder } from './embedder.js';
import type { Persona } from './personas.js';

/**
 * How many fused chunks reach synthesis. Core spec §4's "top-4".
 *
 * Lives here rather than beside `RETRIEVAL_TOP_K` in the adapter seam, on
 * purpose: the 8 is each adapter's own business, while the 4 is a property of
 * the fusion that happens above the seam. `adapters/types.ts` says so already.
 */
export const FUSED_TOP_N = 4;

/**
 * The RRF damping constant, from Cormack et al. (2009), where the method and
 * this value were introduced together.
 *
 * What it buys: fused score is `Σ 1/(k + rank)`, so with k = 60 the gap between
 * rank 1 and rank 2 (1/61 vs 1/62) is small compared to the gain from appearing
 * in *both* lanes at all. That is the whole point of fusing rather than
 * concatenating -- a chunk both lanes rank modestly should beat a chunk one
 * lane loves and the other has never heard of. Lowering k sharpens the
 * within-lane ordering and, at the limit, turns fusion back into "whatever the
 * better lane said first".
 *
 * Note what RRF does not use: the scores. Cosine distance (lower is nearer) and
 * `ts_rank` (higher is better) are incomparable units pointing in opposite
 * directions, so any formula touching both would be inventing a conversion
 * nobody can justify. Ranks are ordinal and safe.
 */
export const RRF_K = 60;

/** One chunk after fusion, with the evidence for why it placed where it did. */
export interface FusedChunk {
    chunk: Chunk;
    /** The RRF score. Comparable across chunks in this result, and nowhere else. */
    rrf_score: number;
    /**
     * This chunk's rank and native score in each lane, or null where that lane
     * did not return it.
     *
     * Kept because core spec §4 requires the UI to display "chunks with scores
     * and source documents". A single fused number would make the trace panel
     * unable to answer the question a viewer actually asks -- "why is this one
     * here?" -- whose answer is usually "both lanes found it" or "only keyword
     * search did, and it has the exact figure you typed".
     */
    vector: LaneHit | null;
    keyword: LaneHit | null;
}

export interface LaneHit {
    rank: number;
    score: number;
}

/** The result envelope, as the router receives it and the trace panel shows it. */
export interface DocLaneResult {
    lane: 'docs';
    /** The query as searched. */
    query: string;
    /** The fused top-{@link FUSED_TOP_N}, best first. */
    chunks: FusedChunk[];
    /** How many hits each lane returned before fusion, for the trace panel. */
    counts: { vector: number; keyword: number; fused: number };
    /** The lane error that ended the attempt, or null on success. */
    error: string | null;
    timings: { embed_ms: number; vector_ms: number; keyword_ms: number; total_ms: number };
}

export interface DocLaneDeps {
    db: Database;
    embedder: QueryEmbedder;
    /**
     * Builds the two searches over a session that is already hatted.
     *
     * A factory rather than two ready-made adapters, because both must be bound
     * to the *same* `PersonaSession` -- the one open for this request. Handing
     * the lane pre-built adapters would mean building them against some other
     * session, which is precisely the leak this lane exists to prevent.
     */
    searches: (session: import('./db.js').PersonaSession) => { vector: VectorSearch; keyword: KeywordSearch };
    /** Injected for tests; defaults to `Date.now`. */
    now?: () => number;
}

export interface DocLaneRequest {
    query: string;
    persona: Persona;
}

/**
 * Fuse two ranked lists with reciprocal rank fusion.
 *
 * Pure, exported, and tested on its own: it is the only part of this lane with
 * interesting behaviour that does not need a database to exercise.
 *
 * Chunks are identified by `chunk.id`. That matters -- fusing on object
 * identity would silently never merge anything, since the two lanes return
 * separate row objects for the same row, and the bug's symptom (eight results
 * where four were expected, all plausible) reads as a ranking quirk rather than
 * a defect.
 */
export function reciprocalRankFusion(
    vectorHits: readonly ScoredChunk[],
    keywordHits: readonly ScoredChunk[],
    topN: number = FUSED_TOP_N,
): FusedChunk[] {
    const fused = new Map<string, FusedChunk>();

    const absorb = (hits: readonly ScoredChunk[], lane: 'vector' | 'keyword'): void => {
        for (const hit of hits) {
            const id = hit.chunk.id;
            const existing = fused.get(id) ?? {
                chunk: hit.chunk,
                rrf_score: 0,
                vector: null,
                keyword: null,
            };
            existing.rrf_score += 1 / (RRF_K + hit.rank);
            existing[lane] = { rank: hit.rank, score: hit.score };
            fused.set(id, existing);
        }
    };

    absorb(vectorHits, 'vector');
    absorb(keywordHits, 'keyword');

    // Ties broken by best rank in either lane, then by id. Without a total
    // order the result would depend on Map insertion order, which is stable in
    // practice and unspecified in principle -- and a retrieval demo whose
    // output shifts between runs for no visible reason is a bad demo.
    return [...fused.values()]
        .sort((a, b) => {
            if (b.rrf_score !== a.rrf_score) return b.rrf_score - a.rrf_score;
            const bestA = Math.min(a.vector?.rank ?? Infinity, a.keyword?.rank ?? Infinity);
            const bestB = Math.min(b.vector?.rank ?? Infinity, b.keyword?.rank ?? Infinity);
            if (bestA !== bestB) return bestA - bestB;
            return a.chunk.id.localeCompare(b.chunk.id);
        })
        .slice(0, topN);
}

/**
 * Run the doc lane for one question, under one persona.
 *
 * Both searches run inside a single {@link Database.withPersonaSession}
 * transaction. Two reasons, and the second is the one that would be easy to get
 * wrong: the persona hat has to be worn for retrieval or chunk RLS never
 * applies, and running the pair in one transaction means both halves of an
 * answer see one consistent snapshot rather than two.
 *
 * The searches run sequentially, not with `Promise.all`. A `PersonaSession`
 * wraps a single connection in a single transaction; issuing two overlapping
 * statements on it would interleave on one wire protocol. The cost is one round
 * trip against a corpus of a few dozen rows, which is not the bottleneck --
 * embedding is, and that happens once, before either.
 */
export async function runDocLane(deps: DocLaneDeps, request: DocLaneRequest): Promise<DocLaneResult> {
    const now = deps.now ?? Date.now;
    const started = now();
    const timings = { embed_ms: 0, vector_ms: 0, keyword_ms: 0, total_ms: 0 };

    const fail = (error: unknown): DocLaneResult => ({
        lane: 'docs',
        query: request.query,
        chunks: [],
        counts: { vector: 0, keyword: 0, fused: 0 },
        error: error instanceof Error ? error.message : String(error),
        timings: { ...timings, total_ms: now() - started },
    });

    let embedding: number[];
    try {
        const t0 = now();
        embedding = await deps.embedder.embed(request.query);
        timings.embed_ms = now() - t0;
    } catch (error) {
        // Embedding failure is fatal to this lane rather than degradable to
        // keyword-only. A half-hybrid answer that never says it was half would
        // let a model cite four keyword hits with the same confidence as a
        // fused four, and the trace panel would show nothing amiss.
        return fail(error);
    }

    try {
        return await deps.db.withPersonaSession(request.persona, async (session) => {
            const { vector, keyword } = deps.searches(session);

            const t1 = now();
            const vectorHits = await vector.search(embedding, RETRIEVAL_TOP_K);
            timings.vector_ms = now() - t1;

            const t2 = now();
            const keywordHits = await keyword.search(request.query, RETRIEVAL_TOP_K);
            timings.keyword_ms = now() - t2;

            const chunks = reciprocalRankFusion(vectorHits, keywordHits);

            return {
                lane: 'docs',
                query: request.query,
                chunks,
                counts: { vector: vectorHits.length, keyword: keywordHits.length, fused: chunks.length },
                error: null,
                timings: { ...timings, total_ms: now() - started },
            };
        });
    } catch (error) {
        return fail(error);
    }
}
