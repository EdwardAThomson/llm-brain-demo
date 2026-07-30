import { expect, test } from '@playwright/test';

// The harness proving itself, end to end: a real browser loads the real built
// UI from the real Node process, and that process answers its own API.
//
// Deliberately thin: it establishes that every link in the chain works, so a
// failure in `ui.spec.ts` is a failure of the feature rather than of the
// harness. The demo's own criteria (core spec §10.1-5) are tested there and in
// `e2e-live/`, whose live-model half waits on an API key.

test('the API answers its health route', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);

    const body: unknown = await response.json();
    expect(body).toMatchObject({ status: 'ok' });
});

test('the built UI is served by the Node process and reaches the API', async ({ page }) => {
    await page.goto('/');

    // Served by Node, not by Vite: the webServer command builds web/dist and
    // starts app/dist/index.js, which mounts the static root only if that
    // directory exists. A missing build shows as a 404 here, not a blank page.
    await expect(page.locator('.wordmark')).toContainText('Beacon');

    // The page fetches /api/persona itself on mount and renders the active
    // employee in the switcher. Asserting the resolved name -- not just that the
    // element exists -- is what makes this a browser-to-API test: the name
    // cannot appear unless the fetch succeeded. Default persona is Support, i.e.
    // John Carter.
    await expect(page.locator('.viewas-btn')).toContainText('John Carter');
});
