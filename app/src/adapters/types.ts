// The value types the adapter seam trades in, and the retrieval constants the
// spec fixes.
//
// Core spec §2 requires the router, lanes, envelopes and trace logic to be
// "pure TypeScript with no runtime-specific imports". This file is the floor of
// that rule: it imports nothing at all, so neither a `pg` client nor a Workers
// binding can leak upward through a shared type.

/**
 * A chunk of a corpus document as it comes back from either search lane.
 *
 * The metadata fields are exactly the four core spec §4 names for the `chunks`
 * table -- `{doc_id, title, section, acl}` -- kept in the spec's snake_case so
 * a row maps to this type without a translation layer nobody asked for.
 */
export interface Chunk {
    /** Stable id of the chunk row itself, for citation and de-duplication. */
    id: string;
    /** The document this chunk was cut from. */
    doc_id: string;
    /** Document title, as displayed in the UI's source list. */
    title: string;
    /** Heading the chunk sits under; chunking is heading-aware (§4). */
    section: string;
    /**
     * The row's access label.
     *
     * Carried for display and trace only. It is *not* a filter input: core
     * spec §4 puts chunk-level RLS in Postgres so that "retrieval cannot leak
     * what the role cannot see, because the row never leaves Postgres". If a
     * caller ever needs to compare this against a persona to decide what to
     * show, the governance has already moved to the wrong layer.
     */
    acl: string;
    /** The chunk text handed to synthesis as untrusted data (§8). */
    text: string;
}

/**
 * A chunk with its position and score from one search lane.
 *
 * Both lanes return this shape so the reciprocal-rank-fusion merge (§4) can
 * treat them uniformly. `score` is lane-relative and NOT comparable across
 * lanes -- cosine distance and text-rank are different units. RRF only needs
 * `rank`, which is why it exists as its own field rather than being recovered
 * from array position by a caller that might have re-sorted.
 */
export interface ScoredChunk {
    chunk: Chunk;
    /** 1-based position within this lane's own result list. */
    rank: number;
    /** Lane-native relevance score, surfaced in the UI's trace panel (§4). */
    score: number;
}

/**
 * Build a {@link ScoredChunk} from one `core.chunks` row.
 *
 * Shared by both search lanes so their row handling cannot drift apart -- the
 * two queries select the same column list precisely so one mapper serves both.
 *
 * Two conversions are doing real work, not ceremony:
 *
 * - `id` is `integer` in the database and `string` on {@link Chunk}, because a
 *   citation is an opaque label rather than an arithmetic value. The cast
 *   happens here, once, instead of at every call site that might forget.
 * - `section` is nullable in the schema (a document preamble sits under no
 *   heading) but is a plain `string` here. Empty string is the honest rendering
 *   for a UI source list; `"null"` -- what template interpolation would produce
 *   -- is not.
 *
 * `score` is coerced through `Number` because node-pg returns some numeric
 * types as strings, and a string score would sort lexicographically wherever a
 * caller sorted it: `"0.9"` above `"0.14"` is right, `"10"` below `"9"` is not.
 */
export function rowToScoredChunk(row: Record<string, unknown>, rank: number): ScoredChunk {
    return {
        chunk: {
            id: String(row['id']),
            doc_id: String(row['doc_id']),
            title: String(row['title']),
            // Both branches matter: node-pg returns SQL NULL as `null`, and a
        // missing column would be `undefined`. Either must become '', not the
        // string "null" or "undefined".
        section: row['section'] === null || row['section'] === undefined ? '' : String(row['section']),
            acl: String(row['acl']),
            text: String(row['content']),
        },
        rank,
        score: Number(row['score']),
    };
}

/**
 * One turn of conversation held in session state (§6).
 */
export interface SessionTurn {
    role: 'user' | 'assistant';
    content: string;
    /** Epoch milliseconds, for TTL and for the trace panel's timings. */
    at: number;
}

/**
 * Default number of hits each search lane returns.
 *
 * Core spec §4: "pgvector top-8 (`<=>` cosine) → tsvector top-8 →
 * reciprocal-rank-fusion merge → top-4 to Sonnet". The 8 is the adapter's
 * business; the 4 is not -- fusion happens in the doc lane, above this seam,
 * so no constant for it belongs in this file.
 */
export const RETRIEVAL_TOP_K = 8;

/**
 * How long session state survives without a turn. Core spec §6: a 2-hour TTL,
 * and "a restart clearing sessions is acceptable locally".
 */
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * How many trailing turns are replayed into a prompt. Core spec §6: "last 6
 * turns replayed".
 */
export const SESSION_TURN_WINDOW = 6;
