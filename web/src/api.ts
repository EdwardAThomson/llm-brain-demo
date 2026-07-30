// The server's wire contract, as the browser sees it (core spec §5, §6, §7).
//
// These types are *mirrored* from `app/src` rather than imported from it. The
// two workspaces build separately, and an import across that boundary would
// pull `pg` -- a Node-only module that opens a connection pool -- into the
// browser bundle. The cost of mirroring is that the copy can drift from the
// original; what catches that drift is `e2e/ui.spec.ts`, whose fixtures are
// written against these types and whose persona test drives the real server.
//
// Where a field's meaning is non-obvious, the comment says why the *server*
// sends it, not what the UI does with it. The UI's job is to not lose it.

/** `app/src/personas.ts`. The explainer is the "what changed and why" text. */
export interface PersonaProfile {
    id: string;
    label: string;
    /** The person this role belongs to, for the "view as" account UI. */
    name: string;
    /** Job title shown beside the name. */
    role: string;
    /** Team or department, for the account menu. */
    team: string;
    explainer: string;
}

export interface PersonaResponse {
    persona: PersonaProfile;
    available: PersonaProfile[];
    /** Present on a switch: the transcript is gone because the session is new. */
    session_reset?: boolean;
}

/** `app/src/adapters/types.ts`. */
export interface Chunk {
    id: string;
    doc_id: string;
    title: string;
    section: string;
    /** Display only. The filtering happened in Postgres; see §4. */
    acl: string;
    text: string;
}

/** One lane's rank and native score for a chunk, or absent if it missed. */
export interface LaneHit {
    rank: number;
    score: number;
}

export interface FusedChunk {
    chunk: Chunk;
    rrf_score: number;
    vector: LaneHit | null;
    keyword: LaneHit | null;
}

export interface SqlLaneResult {
    lane: 'sql';
    sql: string | null;
    /** The first, failed attempt -- present only when the retry fired. */
    first_sql?: string;
    columns: string[];
    rows: Record<string, unknown>[];
    /** What Postgres returned, before the lane's display truncation. */
    row_count: number;
    truncated: boolean;
    retried: boolean;
    error: string | null;
    timings: { generate_ms: number; execute_ms: number; total_ms: number };
}

export interface DocLaneResult {
    lane: 'docs';
    query: string;
    chunks: FusedChunk[];
    counts: { vector: number; keyword: number; fused: number };
    error: string | null;
    timings: { embed_ms: number; vector_ms: number; keyword_ms: number; total_ms: number };
}

export type LaneResult = SqlLaneResult | DocLaneResult;

export interface TraceStep {
    step: number;
    tool: string;
    /** The lane envelope, or null for `answer_directly`. */
    result: LaneResult | null;
    /** `answer_directly` only. */
    reason?: string;
    /** The model named a tool that does not exist. */
    error?: string;
    elapsed_ms: number;
}

export interface ModelSpend {
    role: string;
    usage: { input_tokens: number; output_tokens: number };
    usd: number;
}

export interface ChatResponse {
    answer: string;
    persona: string;
    trace: TraceStep[];
    /** The turn hit the tool-call ceiling with the model still asking. */
    truncated: boolean;
    spend: ModelSpend[];
    session_usd: number;
    /** Refused up front: the session is over `MAX_SESSION_SPEND` (§8). */
    capped: boolean;
    timings: { total_ms: number };
}

/**
 * A request that failed in a way the server described.
 *
 * Carried as a type rather than thrown as a bare `Error` because the status
 * matters to what the UI should say: a 503 from `/api/chat` means the server
 * booted without an `ANTHROPIC_API_KEY`, which is a setup step the reader can
 * act on, not a crash. Flattening every failure into "something went wrong"
 * would send someone hunting a bug that is really a missing `.env`.
 */
export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = 'ApiError';
    }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    // `headers` is spread in only when there is a body: under
    // `exactOptionalPropertyTypes` an explicit `undefined` is not the same as
    // an absent key, and `RequestInit` will not take the former.
    const res = await fetch(path, {
        ...init,
        ...(init?.body === undefined ? {} : { headers: { 'content-type': 'application/json' } }),
    });

    if (!res.ok) {
        // The server's own words where it gave any: its `{ error }` bodies are
        // written for a person ("chat is not configured on this server").
        const body: unknown = await res.json().catch(() => undefined);
        const detail =
            typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
                ? (body as { error: string }).error
                : `${path} returned ${res.status}`;
        throw new ApiError(res.status, detail);
    }

    return (await res.json()) as T;
}

export const getPersona = (): Promise<PersonaResponse> => request<PersonaResponse>('/api/persona');

export const setPersona = (persona: string): Promise<PersonaResponse> =>
    request<PersonaResponse>('/api/persona', { method: 'POST', body: JSON.stringify({ persona }) });

export const postChat = (message: string): Promise<ChatResponse> =>
    request<ChatResponse>('/api/chat', { method: 'POST', body: JSON.stringify({ message }) });
