// The Node process for the whole demo: HTTP API plus the built web UI.
//
// Core spec §2 puts one Hono server in front of everything -- "API layer,
// sessions, trace assembly" -- and serves the web build from this same
// process, so `docker compose up` yields one port to open and nothing else.
//
// This file is deliberately thin. The router, the two lanes, personas, and the
// adapter seam all arrive in later phases as their own modules; what lives
// here is the server itself and the routes that belong to no lane.

import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

import { PgVectorSearch } from './adapters/vector_search.js';
import { TsvectorKeywordSearch } from './adapters/keyword_search.js';
import { InMemorySessionStore } from './adapters/session_store.js';
import { PgDatabase } from './db.js';
import { FastEmbedQueryEmbedder } from './embedder.js';
import { AnthropicModelClient } from './model_client.js';
import type { PersonaEnv } from './personas.js';
import type { RouterDeps } from './router.js';
import { SessionSpend, runRouter } from './router.js';
import { PERSONA_PROFILES, PERSONAS, parsePersona, personaMiddleware, switchPersona } from './personas.js';

const SERVICE = 'llm-brain-demo';

/**
 * Conversation state for the whole process (core spec §6: in-memory, and a
 * restart clearing it is acceptable locally). Exported so the lanes and their
 * tests share one store rather than each constructing its own.
 */
export const sessions = new InMemorySessionStore();

// Where the Vite build lands. Resolved from this module's own location rather
// than from process.cwd(), because the two differ: `npm start` runs from the
// workspace root, the container runs from /app, and a dev shell runs from
// wherever the developer happens to be standing.
const here = dirname(fileURLToPath(import.meta.url));
const webDist = resolve(here, '..', '..', 'web', 'dist');

export const app = new Hono<PersonaEnv>();

// Persona and session identity, resolved for every API request. Scoped to
// /api/* deliberately: the static UI below must not have Set-Cookie attached to
// every asset it serves.
app.use('/api/*', personaMiddleware);

// Liveness, and the one route Phase 1 is graded on. It reports only what this
// process can answer for by itself -- no database round-trip. Postgres has its
// own healthcheck in infra/docker-compose.yml, and conflating the two would
// mean the app looked unhealthy whenever the database was merely slow.
app.get('/api/health', (c) =>
    c.json({
        status: 'ok',
        service: SERVICE,
        uptime_s: Math.round(process.uptime()),
    }),
);

// The active persona and the switcher's options (§6). The explainer travels
// with the persona so the banner's "what changed and why" text and the server's
// actual behaviour cannot drift apart.
app.get('/api/persona', (c) =>
    c.json({
        persona: PERSONA_PROFILES[c.get('persona')],
        available: PERSONAS.map((id) => PERSONA_PROFILES[id]),
    }),
);

// Switch persona. Rejects anything outside the closed set rather than
// defaulting: a caller naming a persona that does not exist has made an error
// worth reporting, unlike an absent or forged cookie, which is simply anonymous.
app.post('/api/persona', async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const requested = parsePersona(
        typeof body === 'object' && body !== null ? (body as { persona?: unknown }).persona : undefined,
    );

    if (requested === undefined) {
        return c.json({ error: 'unknown persona', available: PERSONAS }, 400);
    }

    await switchPersona(c, requested);

    return c.json({
        persona: PERSONA_PROFILES[requested],
        available: PERSONAS.map((id) => PERSONA_PROFILES[id]),
        // Surfaced so the UI can tell the user why the transcript emptied,
        // rather than appearing to have lost it.
        session_reset: true,
    });
});

/**
 * The chat turn (§5): route, run lanes, synthesize, return the trace.
 *
 * `chatDeps` is a getter rather than a module constant so that importing this
 * file costs nothing -- building the real deps opens a database pool and reads
 * `ANTHROPIC_API_KEY`, neither of which a test that only wants `/api/health`
 * should have to provide. Tests call `setChatDeps` with a scripted model and
 * drive this same route rather than a copy of it.
 */
let chatDeps: RouterDeps | undefined;

export function setChatDeps(deps: RouterDeps | undefined): void {
    chatDeps = deps;
}

/**
 * Assemble the real dependency graph: Postgres, the local embedder, and
 * Anthropic.
 *
 * Called only from the startup path below, never at import. Both of its
 * environment reads throw when unset -- `requireDatabaseUrl()` inside
 * `PgDatabase`, `requireApiKey()` inside `AnthropicModelClient` -- which is
 * the desired behaviour for a *deployment*: a server with no key should say so
 * at boot rather than at some user's first question. The caller decides what
 * to do with the throw; see the startup block.
 */
export function buildChatDeps(): RouterDeps {
    const db = new PgDatabase();

    return {
        model: new AnthropicModelClient(),
        // The SQL lane takes the database only; the router supplies the model,
        // which is why `RouterDeps['sql']` is `Omit<SqlLaneDeps, 'model'>`.
        sql: { db },
        docs: {
            db,
            embedder: new FastEmbedQueryEmbedder(),
            // A factory over the *already-hatted* session, not two prebuilt
            // adapters. See the contract at the `searches` field in
            // doc_lane.ts: binding these to any other session is precisely the
            // leak the doc lane exists to prevent.
            searches: (session) => ({
                vector: new PgVectorSearch(session),
                keyword: new TsvectorKeywordSearch(session),
            }),
        },
        sessions,
        spend: new SessionSpend(),
    };
}

app.post('/api/chat', async (c) => {
    if (chatDeps === undefined) {
        return c.json({ error: 'chat is not configured on this server' }, 503);
    }

    const body: unknown = await c.req.json().catch(() => undefined);
    const message = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;

    if (typeof message !== 'string' || message.trim() === '') {
        return c.json({ error: 'message is required' }, 400);
    }

    const result = await runRouter(chatDeps, {
        sessionId: c.get('sessionId'),
        persona: c.get('persona'),
        message,
    });

    return c.json(result);
});

// An unknown /api path answers as API, not as UI. Without this line the SPA
// fallback below catches it and hands back index.html with a 200, so a mistyped
// or retired endpoint reaches client code as HTML and surfaces there as a JSON
// parse error pointing at entirely the wrong thing. Registered after the real
// routes (Hono matches in registration order, so they still win) and before the
// static mount, so it holds whether or not web/dist exists.
app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

// The built UI. serveStatic resolves `root` against process.cwd(), so the
// absolute path above is converted back to a cwd-relative one here -- that is
// the supported shape, and it keeps the absolute resolution above intact.
//
// A missing web/dist is normal, not an error: the API is expected to run on
// its own during development (`npm run dev --workspace=app`), with Vite
// serving the UI separately on its own port and proxying /api here.
if (existsSync(webDist)) {
    const root = relative(process.cwd(), webDist);
    app.use('/*', serveStatic({ root }));
    // SPA fallback. Anything that is not /api and not a real file is a client
    // route, so hand back index.html and let the browser router decide.
    app.get('*', serveStatic({ root, path: 'index.html' }));
}

// Started only when run as a program, so importing this module (a test, a
// script) does not bind a port as a side effect.
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
    // Chat is wired here, and a failure to wire it is reported rather than
    // fatal. The reasoning is about which failure a demo operator can act on:
    // exiting non-zero because `ANTHROPIC_API_KEY` is missing takes down
    // /api/health and the UI too, so `docker compose up` looks broken in a way
    // that hides the one-line cause. Staying up means the health check passes,
    // the UI loads, and /api/chat answers 503 with this message beside it in
    // the log -- which is the difference between "the demo is broken" and "the
    // demo needs your key".
    try {
        setChatDeps(buildChatDeps());
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // eslint-disable-next-line no-console -- startup diagnostic; see above
        console.error(`${SERVICE}: chat disabled -- ${why}\n  /api/chat will answer 503 until this is fixed.`);
    }

    const port = Number(process.env['PORT'] ?? 8080);
    serve({ fetch: app.fetch, port }, (info) => {
        // eslint-disable-next-line no-console -- startup banner; this is a demo you run by hand
        console.log(`${SERVICE} listening on http://localhost:${info.port}`);
    });
}
