// Personas and session identity: who is asking, and how Postgres is told.
//
// Core spec §6: "No accounts. A persona switcher (Support Agent / Analyst) sets
// a signed cookie; the server maps persona → Postgres session variable (which
// governs both lanes)."
//
// This module owns the whole path from an HTTP request to the value that
// `infra/roles.sql` reads. It deliberately owns nothing else: the two lanes,
// the router, and the pg connection arrive later and consume what is here.

import { randomUUID } from 'node:crypto';

import type { Context, MiddlewareHandler } from 'hono';
import { getSignedCookie, setSignedCookie } from 'hono/cookie';

/**
 * The closed set of personas, in switcher order.
 *
 * Closed on purpose. `infra/roles.sql` whitelists exactly these two and fails
 * closed on anything else, so a third persona is a database change first and a
 * TypeScript change second -- never the reverse.
 */
export const PERSONAS = ['support', 'analyst'] as const;

export type Persona = (typeof PERSONAS)[number];

/**
 * The persona a caller gets before choosing one.
 *
 * Support is the least-privileged of the two, which is the only defensible
 * default: an unauthenticated request must never arrive already holding the
 * wider view.
 */
export const DEFAULT_PERSONA: Persona = 'support';

/** The Postgres session variable both lanes are governed by (§6). */
export const PERSONA_SETTING = 'app.persona';

const PERSONA_COOKIE = 'persona';
const SESSION_COOKIE = 'sid';

/**
 * What the UI's persona banner says. Core spec §6 asks for a visible banner
 * stating the active persona "with a 'what changed and why' explainer", so the
 * explainer is data here rather than prose stranded in a React component --
 * the API can then answer for its own behaviour.
 */
export interface PersonaProfile {
    id: Persona;
    /** Switcher and banner label. */
    label: string;
    /** The person this role belongs to, for the "view as" account UI. */
    name: string;
    /** Job title shown beside the name. */
    role: string;
    /** Team or department, for the account menu. */
    team: string;
    /** The "what changed and why" line. */
    explainer: string;
}

export const PERSONA_PROFILES: Readonly<Record<Persona, PersonaProfile>> = {
    support: {
        id: 'support',
        label: 'Support Agent',
        name: 'John Carter',
        role: 'Support Agent',
        team: 'Customer Support',
        explainer:
            'You see the customers and orders needed to answer a support question, and only support-facing documents. Compensation and other management-only material is invisible to this persona — not hidden by the interface, but withheld by Postgres row-level security, which is why the same question returns less here than it does for an Analyst.',
    },
    analyst: {
        id: 'analyst',
        label: 'Analyst',
        name: 'Bob Ellis',
        role: 'Revenue Analyst',
        team: 'Revenue Ops',
        explainer:
            'You see the full customer and order history plus management-classified documents. Nothing about the question changed — the database is applying a different row-level security policy to the identical query, which is the point the demo is making.',
    },
};

/**
 * Narrow an untrusted value to a `Persona`, or `undefined`.
 *
 * Everything crossing the wire goes through here: cookie values, request
 * bodies, query strings. There is no "coerce and hope" path.
 */
export function parsePersona(value: unknown): Persona | undefined {
    return typeof value === 'string' && (PERSONAS as readonly string[]).includes(value)
        ? (value as Persona)
        : undefined;
}

/**
 * A parameterized statement setting the persona for the current transaction.
 *
 * `SET LOCAL app.persona = $1` is not available: `SET` takes no bind
 * parameters, so the only parameterizable spelling of a transaction-scoped
 * setting is `set_config(name, value, is_local => true)`. The values are drawn
 * from a closed whitelist and could not carry an injection anyway; this is
 * defence in depth, and it means a future persona added carelessly still
 * cannot become SQL.
 *
 * The rest of the hat -- `SET LOCAL ROLE demo_readonly`, the statement timeout
 * -- is not persona-dependent and belongs to the SQL lane that opens the
 * transaction. See the commentary in `infra/roles.sql` for the full sequence.
 */
export function personaSql(persona: Persona): { text: string; values: [Persona] } {
    return {
        text: `select set_config('${PERSONA_SETTING}', $1, true)`,
        values: [persona],
    };
}

/**
 * The cookie-signing secret.
 *
 * `SESSION_SECRET` when set; otherwise a random secret minted once per
 * process. There is deliberately **no** hardcoded fallback: a default signing
 * key that ships in a public repository is a forgeable persona cookie, and the
 * whole demo rests on the persona being trustworthy. The cost of the random
 * secret is that a restart invalidates outstanding cookies, which §6 already
 * accepts for session state ("a restart clearing sessions is acceptable
 * locally").
 */
let cachedSecret: string | undefined;

export function cookieSecret(): string {
    const configured = process.env['SESSION_SECRET'];
    if (configured !== undefined && configured !== '') return configured;
    cachedSecret ??= randomUUID();
    return cachedSecret;
}

/** Hono context additions this module puts in place for everything downstream. */
export interface PersonaEnv {
    Variables: {
        persona: Persona;
        sessionId: string;
    };
}

/**
 * Resolve persona and session id from cookies, minting and re-issuing as
 * needed.
 *
 * A tampered cookie is treated as absent, not as an error: `getSignedCookie`
 * returns `false` on a signature mismatch, and the caller simply lands on the
 * default persona. Failing closed silently is right here -- a forged cookie
 * gets the *narrower* view, so there is nothing to gain by trying, and no
 * error message worth handing an attacker.
 *
 * A session id is only trusted when its signature verifies, so a forged
 * persona cookie also costs the caller their session. That pairing is
 * intentional: it prevents a caller from pinning someone else's session id.
 */
export const personaMiddleware: MiddlewareHandler<PersonaEnv> = async (c, next) => {
    const secret = cookieSecret();

    const signedPersona = await getSignedCookie(c, secret, PERSONA_COOKIE);
    const persona = parsePersona(signedPersona);

    const signedSession = await getSignedCookie(c, secret, SESSION_COOKIE);
    const sessionId = typeof signedSession === 'string' && signedSession !== '' ? signedSession : undefined;

    c.set('persona', persona ?? DEFAULT_PERSONA);
    c.set('sessionId', sessionId ?? randomUUID());

    // Issued only when something had to be minted -- not on every request.
    // Re-issuing unconditionally would put a second Set-Cookie for the same
    // name on any response whose handler also writes identity (the persona
    // switch does), leaving correctness to depend on the browser applying
    // last-wins among duplicates. These are session cookies with no Max-Age,
    // so there is no expiry to refresh and nothing is lost by staying quiet.
    if (persona === undefined || sessionId === undefined) {
        await writeIdentity(c, c.get('persona'), c.get('sessionId'));
    }

    await next();
};

async function writeIdentity(c: Context, persona: Persona, sessionId: string): Promise<void> {
    const secret = cookieSecret();
    // Not `secure`: the demo is served over plain HTTP on localhost, where a
    // Secure cookie is dropped without comment and the persona would silently
    // never stick. `httpOnly` still holds -- no client script needs to read
    // either value, and the API reports the active persona on request.
    const options = { httpOnly: true, sameSite: 'Lax', path: '/' } as const;
    await setSignedCookie(c, PERSONA_COOKIE, persona, secret, options);
    await setSignedCookie(c, SESSION_COOKIE, sessionId, secret, options);
}

/**
 * Switch persona, returning the session id to use from now on.
 *
 * Switching **always** starts a fresh session. This is the one non-obvious
 * decision in this module, and it is a data-governance one rather than a
 * convenience: §6 replays the last six turns into the next prompt, so carrying
 * a conversation across a switch would replay Analyst-visible answers into a
 * prompt issued as Support. That reintroduces at the prompt layer precisely
 * the leak §4 pushes into Postgres to prevent. Losing the thread on a switch
 * is the cheaper of the two costs, and the UI can say so.
 */
export async function switchPersona(c: Context, persona: Persona): Promise<string> {
    const sessionId = randomUUID();
    await writeIdentity(c, persona, sessionId);
    return sessionId;
}
