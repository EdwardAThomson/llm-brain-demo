// RateLimiter: the request-rate guard, present on both profiles but only
// enforcing on one.
//
// Core spec §2 names two implementations -- core (no-op) and Cloudflare (KV
// counters). Only the core one lives here.

/**
 * Outcome of a rate-limit check.
 */
export interface RateLimitDecision {
    /** Whether the caller may proceed. */
    allowed: boolean;
    /**
     * Requests left in the current window, or `null` where no limit is
     * enforced at all.
     *
     * `null` is not the same as `0`, and the distinction is the point: the
     * core profile is unlimited by design, and a `0` there would read as
     * "exhausted" to a UI or a `RateLimit-Remaining` header.
     */
    remaining: number | null;
}

/**
 * Request-rate guard.
 *
 * Core spec §8 omits IP rate limiting from the local profile **by design** --
 * "the local profile faces no public internet", so Turnstile, IP rate limits,
 * the daily budget guard and the nightly reset are all listed as "what
 * exposing this publicly adds". The interface exists because §2 names it and
 * the Cloudflare profile enforces it.
 *
 * This is not the same thing as the `MAX_SESSION_SPEND` courtesy cap, which
 * §8 does retain locally. That guards spend on the client's API key, not
 * request rate, and belongs with the router in Phase 3.
 */
export interface RateLimiter {
    /**
     * Decide whether the caller behind `key` (an IP, or a session id) may
     * proceed, counting this call against their allowance.
     */
    check(key: string): Promise<RateLimitDecision>;
}

/**
 * No-op `RateLimiter` (core profile).
 *
 * Implemented rather than stubbed, and the implementation is the whole point:
 * §8 says the local profile does not rate-limit, so "always allow, no limit"
 * is the correct and complete behaviour. Throwing here would be wrong -- this
 * adapter is finished.
 */
export class NoopRateLimiter implements RateLimiter {
    check(_key: string): Promise<RateLimitDecision> {
        return Promise.resolve({ allowed: true, remaining: null });
    }
}
