import { expect, test } from '@playwright/test';

// The harness proving itself, end to end: a real browser loads the real built
// UI from the real Node process, and that process answers its own API.
//
// This is deliberately thin: it establishes that every link in the chain
// works, so that a failure in `ui.spec.ts` is a failure of the feature rather
// than of the harness. The demo's own criteria (core spec §10.1-5) are tested
// there, and their live-model half waits on an API key.
//
// The browser-reaches-the-API assertion used to read the `/api/health` probe
// that the placeholder shell rendered. The shell is now the real UI, which
// does not probe health -- it fetches `/api/persona` on mount instead. So the
// assertion moved to that, which tests the same link in the same chain.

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
    await expect(page.getByRole('heading', { name: 'Two-lane LLM brain demo' })).toBeVisible();

    // The page fetches /api/persona itself on mount and renders one switcher
    // button per persona the server offers. Asserting the resolved state --
    // rather than just that the element exists -- is what makes this a
    // browser-to-API test instead of a static-markup test: these buttons
    // cannot appear unless the fetch succeeded.
    const switcher = page.getByRole('group', { name: 'Persona switcher' });
    await expect(switcher.getByRole('button').first()).toBeVisible();
});
