import { defineConfig } from '@playwright/test';

// The LIVE end-to-end harness: a real browser, driving the real UI, against a
// real `docker compose up` stack -- real Postgres under RLS, real embeddings,
// real Anthropic calls. No fixtures anywhere in this config's test directory.
//
// WHY THIS IS A SECOND CONFIG. `playwright.config.ts` stubs `POST /api/chat`
// and builds its own server. That is the right harness for asserting that the
// panel *renders* an envelope correctly, and it must keep running on a machine
// with no API key. But core spec §10.1-5 are claims about what a person sees
// when the system actually runs, and a stub can only ever prove that the UI
// would render an envelope I wrote myself. Plan item "acceptance criteria 1-5
// exercised through the UI" is discharged here or it is not discharged.
//
// The two differences from the stubbed config are both deliberate:
//
//   - NO `webServer`. This harness must not build or start anything. The whole
//     point is to drive the artifact `docker compose up` produced, in the
//     arrangement a reader following the setup guide would get. A `webServer`
//     block here would quietly test a locally-built process instead, which is
//     a different claim.
//   - A separate `testDir`. `npm run test:e2e` must stay runnable with no key,
//     so these specs have to be somewhere it will not find them.
//
// Run the stack first, then:  npm run test:e2e:live
const baseURL = process.env['E2E_LIVE_URL'] ?? 'http://127.0.0.1:8080';

export default defineConfig({
    testDir: './e2e-live',

    // Real model turns, not fixtures: a lane can take tens of seconds, and a
    // §10.4/§10.5 test spends two of them plus a persona switch.
    timeout: 180_000,
    expect: { timeout: 15_000 },

    // Serial, single worker. Sessions are per-persona and the server holds
    // session state; parallel workers switching personas would race each other
    // through the same server and produce failures that say nothing about the
    // system under test.
    workers: 1,
    fullyParallel: false,

    // No retries, for the same reason as the stubbed config, and one more: a
    // retry here re-spends real money on the model. A flake should be seen.
    retries: 0,
    reporter: [['list']],

    use: {
        baseURL,
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },

    projects: [
        {
            name: 'chromium',
            use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } },
        },
    ],
});
