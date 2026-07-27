import { defineConfig } from '@playwright/test';

// End-to-end harness. These tests drive a real browser against the real Node
// process serving the real built UI -- the only way to verify core spec §10.1-5,
// every one of which is a claim about what a person *sees* ("SQL visible",
// "chunks visible with sources", "demonstrated in the trace panel"). An
// API-level test cannot make those claims; it can only assert the data exists
// somewhere behind them.
//
// Deliberately separate from `npm test` (node:test unit suites, no browser, no
// build). Run with `npm run test:e2e`.

const PORT = Number(process.env['E2E_PORT'] ?? 8081);
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
    testDir: './e2e',

    // A failing e2e test usually means the app or the stack is wrong, not that
    // the test is flaky -- so no retries by default. Add them if real flake
    // appears, rather than pre-emptively hiding it.
    retries: 0,
    reporter: [['list']],

    use: {
        baseURL,
        // Kept on failure only: a trace is ~1MB and this repo is a demo people
        // clone, not a CI artifact store.
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },

    projects: [
        {
            name: 'chromium',
            // `browserName` explicitly rather than devices['Desktop Chrome'],
            // which pins `channel: 'chrome'` and would demand a real Google
            // Chrome install instead of Playwright's bundled build.
            use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } },
        },
    ],

    webServer: {
        // `app start` is `node dist/index.js`, so both workspaces must be built
        // first. Run from the repo root: index.ts resolves the static root with
        // `relative(process.cwd(), webDist)`, so cwd has to be the root for the
        // built UI to be served at all.
        command: 'npm run build && node app/dist/index.js',
        url: `${baseURL}/api/health`,
        env: { PORT: String(PORT) },
        // Reuse a server you already have running while iterating; always start
        // a clean one in CI so a stale build cannot pass the suite.
        reuseExistingServer: process.env['CI'] === undefined,
        // A cold `npm run build` across two workspaces is not fast.
        timeout: 180_000,
        stdout: 'pipe',
        stderr: 'pipe',
    },
});
