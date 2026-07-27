// KeywordSearch: lexical retrieval over the same corpus chunks.
//
// Core spec §2 names two implementations -- core (tsvector) and Cloudflare
// (D1 FTS5). Only the core one lives here.

import type { PersonaSession } from '../db.js';

import type { ScoredChunk } from './types.js';
import { rowToScoredChunk } from './types.js';

/**
 * Lexical retrieval over the `chunks` table's `tsv tsvector` column (§4).
 *
 * This lane exists because dense retrieval alone misses exact tokens -- an
 * order number, an SLA figure, a product name -- which is precisely what the
 * demo's cross-lane questions turn on. Fusing it with `VectorSearch` is the
 * doc lane's job, not this interface's.
 *
 * Takes the raw query string: unlike the vector lane there is no preprocessing
 * step to hoist out, and each implementation's own text-search syntax
 * (`plainto_tsquery` here, FTS5 MATCH there) differs enough that normalising
 * it above the seam would be the speculative generality §2 forbids.
 *
 * As with `VectorSearch`, no ACL parameter: the database filters, not the app.
 */
export interface KeywordSearch {
    /**
     * Return the `limit` best lexical matches for `query`, best first.
     *
     * Scores are the implementation's own text-rank and are not comparable to
     * the vector lane's distances.
     */
    search(query: string, limit: number): Promise<ScoredChunk[]>;
}

/**
 * The lexical-retrieval query.
 *
 * Exported as text for the same reason as `VECTOR_SEARCH_SQL`: a check can
 * parse it with the real grammar.
 *
 * `plainto_tsquery` rather than `to_tsquery`, and the choice is not stylistic.
 * `to_tsquery` demands hand-built operator syntax and raises a syntax error on
 * ordinary prose -- a user asking "what is our refund policy?" would get an
 * exception, not results. `plainto_tsquery` takes the raw string and ANDs its
 * lexemes, which is what a search box means.
 *
 * `ts_rank` scores against the generated `tsv` column, which `infra/schema.sql`
 * weights A/B/C over title, section and content -- so a heading match outranks
 * a body mention. As with the vector lane: no `acl` predicate, ever. The
 * database decides.
 */
export const KEYWORD_SEARCH_SQL =
    "SELECT id, doc_id, title, section, acl, content, ts_rank(tsv, plainto_tsquery('english', $1)) AS score " +
    "FROM public.chunks WHERE tsv @@ plainto_tsquery('english', $1) " +
    'ORDER BY score DESC LIMIT $2';

/**
 * tsvector-backed `KeywordSearch` (core profile).
 *
 * Takes a {@link PersonaSession} for the same reason `PgVectorSearch` does --
 * see the note there. Both lanes of a single retrieval should be handed the
 * *same* session, so the two halves of one answer cannot be assembled from two
 * different privilege states.
 */
export class TsvectorKeywordSearch implements KeywordSearch {
    constructor(private readonly session: PersonaSession) {}

    async search(query: string, limit: number): Promise<ScoredChunk[]> {
        const result = await this.session.query(KEYWORD_SEARCH_SQL, [query, limit]);
        return result.rows.map((row, i) => rowToScoredChunk(row, i + 1));
    }
}
