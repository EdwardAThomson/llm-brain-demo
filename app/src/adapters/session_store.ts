// SessionStore: conversation state between turns.
//
// Core spec §2 names two implementations -- core (in-memory) and Cloudflare
// (KV). Only the core one lives here.

import type { SessionTurn } from './types.js';
import { SESSION_TTL_MS, SESSION_TURN_WINDOW } from './types.js';

/**
 * Conversation state, keyed by session id.
 *
 * Core spec §6: no accounts, in-memory, 2-hour TTL, last 6 turns replayed,
 * "a restart clearing sessions is acceptable locally".
 *
 * Persona is deliberately not stored here. It rides a signed cookie and is
 * mapped to a Postgres session variable per request (§6); duplicating it into
 * mutable server state would create a second source of truth that could
 * disagree with the cookie about who the caller is.
 *
 * The methods are async despite the core implementation needing no I/O,
 * because the Cloudflare implementation is KV and genuinely does. A sync
 * interface here would force the hosted profile to lie or the seam to be
 * rewritten later.
 */
export interface SessionStore {
    /**
     * The turns to replay for `sessionId`, oldest first.
     *
     * Returns at most the last {@link SESSION_TURN_WINDOW}, and an empty array
     * for a session that is unknown or past its TTL -- callers cannot tell the
     * two apart, and per §6 they have no reason to.
     */
    read(sessionId: string): Promise<SessionTurn[]>;

    /** Record a turn and refresh the session's TTL. */
    append(sessionId: string, turn: SessionTurn): Promise<void>;
}

interface Entry {
    turns: SessionTurn[];
    expiresAt: number;
}

/**
 * In-memory `SessionStore` (core profile).
 *
 * Implemented rather than stubbed: it needs no schema and no network, so a
 * stub here would be a placeholder standing in for code that is shorter than
 * the placeholder.
 *
 * Expiry is lazy plus a sweep on write. There is no timer, which matters for
 * two reasons: an interval would keep the Node process alive at shutdown, and
 * a local demo's session count is small enough that scanning on write costs
 * nothing worth measuring.
 */
export class InMemorySessionStore implements SessionStore {
    readonly #sessions = new Map<string, Entry>();

    read(sessionId: string): Promise<SessionTurn[]> {
        const entry = this.#sessions.get(sessionId);
        if (entry === undefined) return Promise.resolve([]);
        if (entry.expiresAt <= Date.now()) {
            this.#sessions.delete(sessionId);
            return Promise.resolve([]);
        }
        return Promise.resolve([...entry.turns]);
    }

    append(sessionId: string, turn: SessionTurn): Promise<void> {
        const now = Date.now();
        this.#sweep(now);

        // The sweep above has already dropped every expired entry, so anything
        // still present is live and an absent one starts fresh. Re-checking
        // this entry's own expiry here would be a branch no test could reach.
        const turns = this.#sessions.get(sessionId)?.turns ?? [];

        turns.push(turn);
        // Trimmed on write, not on read: the replay window is the only reason
        // these are kept, so holding older turns would grow memory for data
        // nothing is allowed to use.
        if (turns.length > SESSION_TURN_WINDOW) {
            turns.splice(0, turns.length - SESSION_TURN_WINDOW);
        }

        // A sliding TTL, not a fixed one: §6's two hours is about abandonment,
        // and an active conversation is not abandoned.
        this.#sessions.set(sessionId, { turns, expiresAt: now + SESSION_TTL_MS });
        return Promise.resolve();
    }

    #sweep(now: number): void {
        for (const [id, entry] of this.#sessions) {
            if (entry.expiresAt <= now) this.#sessions.delete(id);
        }
    }
}
