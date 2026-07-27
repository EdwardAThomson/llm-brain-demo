// The adapter seam: core spec §2's "one abstraction this project is allowed".
//
// Four narrow interfaces -- VectorSearch, KeywordSearch, SessionStore,
// RateLimiter -- each with exactly two implementations, core and Cloudflare.
// This barrel re-exports the core ones so the router and lanes import a single
// path and never reach into an implementation file directly.
//
// What is deliberately NOT here: any factory, registry, or environment-driven
// selection of an implementation. §2 forbids speculative generality, and with
// two known profiles the choice is made once, at composition, by the entry
// point that knows which runtime it is -- not by a layer that pretends not to.

export type { Chunk, ScoredChunk, SessionTurn } from './types.js';
export { RETRIEVAL_TOP_K, SESSION_TTL_MS, SESSION_TURN_WINDOW } from './types.js';

export type { VectorSearch } from './vector_search.js';
export { PgVectorSearch } from './vector_search.js';

export type { KeywordSearch } from './keyword_search.js';
export { TsvectorKeywordSearch } from './keyword_search.js';

export type { SessionStore } from './session_store.js';
export { InMemorySessionStore } from './session_store.js';

export type { RateLimiter, RateLimitDecision } from './rate_limiter.js';
export { NoopRateLimiter } from './rate_limiter.js';
