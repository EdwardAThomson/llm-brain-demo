// VectorSearch: dense retrieval over corpus chunks.
//
// Core spec §2 names two implementations and no more -- core (pgvector) and
// Cloudflare (Vectorize). Only the core one lives here; the Cloudflare profile
// is a separate spec and a later phase.

import type { PersonaSession } from '../db.js';

import type { ScoredChunk } from './types.js';
import { rowToScoredChunk } from './types.js';

/**
 * Dense retrieval over the `chunks` table.
 *
 * The interface takes an already-computed query embedding rather than the
 * query string. Embedding is a separate concern from search: core spec §2
 * puts it in a local ONNX model on the core profile, while Vectorize is fed a
 * vector directly on the hosted one. Taking a `number[]` is the shape both
 * implementations actually want, and it keeps the ONNX model -- the heaviest
 * dependency in the project -- out of the search seam entirely.
 *
 * Note what is absent: no persona, role, or ACL parameter. Core spec §4 puts
 * chunk-level RLS in the database, so the persona reaches the query through
 * the Postgres session variable set for the connection, never through an
 * argument here. An adapter that could be asked to filter by ACL would be an
 * adapter that could be asked *not* to.
 */
export interface VectorSearch {
    /**
     * Return the `limit` nearest chunks to `embedding`, closest first.
     *
     * Scores are cosine distance from pgvector's `<=>` operator on the core
     * profile: lower is nearer. The doc lane consumes rank, not score, so the
     * two lanes' incomparable units never meet.
     */
    search(embedding: number[], limit: number): Promise<ScoredChunk[]>;
}

/**
 * The dense-retrieval query.
 *
 * Exported as text so a check can parse it with the real PostgreSQL grammar,
 * the same way `scripts/ingest.ts` exports its INSERT.
 *
 * Three things here are load-bearing:
 *
 * - `<=>` is pgvector's cosine distance, named by core spec §4. Lower is
 *   nearer, which is the opposite of the keyword lane's rank -- and exactly why
 *   fusion upstream uses rank rather than score.
 * - The embedding is bound as `$1` and cast, not interpolated. Binding puts
 *   node-pg on the extended query protocol, which Postgres refuses to run more
 *   than one statement over -- the same property the SQL lane depends on.
 * - `public.chunks`, NOT `core.chunks`. `demo_readonly` has no USAGE on schema
 *   `core` at all -- querying the base table fails with "permission denied for
 *   schema core" (42501), observed. The persona views in `public` are the only
 *   way in, exactly as for the SQL lane's four tables, and `infra/roles.sql`
 *   sets the role's search_path to `public` for that reason.
 * - There is no `WHERE acl = ...` clause, and there must never be one. Core
 *   spec §4 puts chunk visibility in row-level security, so a management chunk
 *   is not filtered out of this result, it is never in it. An app-side filter
 *   here would look identical in every passing test while moving the
 *   governance to the layer the demo exists to argue against.
 */
export const VECTOR_SEARCH_SQL =
    'SELECT id, doc_id, title, section, acl, content, embedding <=> $1::vector AS score ' +
    'FROM public.chunks ORDER BY embedding <=> $1::vector LIMIT $2';

/** pgvector's text input format. A JS array is not a `vector`. */
export const toVectorLiteral = (v: number[]): string => `[${v.join(',')}]`;

/**
 * pgvector-backed `VectorSearch` (core profile).
 *
 * Constructed with a {@link PersonaSession} -- a transaction already wearing
 * the privilege hat from `app/src/db.ts`. That is the whole chunk-level RLS
 * claim in one constructor argument: this class cannot open a connection,
 * cannot choose a role, and cannot see a row the persona may not. Note that the
 * session is still not a persona *parameter* on `search`, which is what the
 * interface comment above forbids: the caller cannot vary visibility per call.
 */
export class PgVectorSearch implements VectorSearch {
    constructor(private readonly session: PersonaSession) {}

    async search(embedding: number[], limit: number): Promise<ScoredChunk[]> {
        const result = await this.session.query(VECTOR_SEARCH_SQL, [toVectorLiteral(embedding), limit]);
        return result.rows.map((row, i) => rowToScoredChunk(row, i + 1));
    }
}
