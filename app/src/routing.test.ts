// How the one process divides its single port between the API and the built
// UI. The interesting case is the boundary between them: the SPA fallback is a
// catch-all by construction, and the question is what it is allowed to catch.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { app } from './index.js';

describe('API and UI share one port', () => {
    it('answers an unknown /api path as API, not as UI', async () => {
        const res = await app.request('/api/nonesuch');

        // The failure this guards against is not a missing 404 -- it is a 200
        // carrying index.html, which reaches client code as HTML and shows up
        // there as a JSON parse error naming the wrong culprit entirely.
        assert.equal(res.status, 404);
        assert.match(res.headers.get('content-type') ?? '', /application\/json/);
        assert.deepEqual(await res.json(), { error: 'not found' });
    });

    it('applies that rule to non-GET verbs too', async () => {
        // A POST to a retired endpoint is the likelier real-world mistake, and
        // the SPA fallback is GET-only -- so this asserts the /api rule itself
        // is carrying the weight, not an accident of method matching.
        const res = await app.request('/api/nonesuch', { method: 'POST' });

        assert.equal(res.status, 404);
        assert.deepEqual(await res.json(), { error: 'not found' });
    });

    it('does not shadow the real API routes', async () => {
        // Registration order is what keeps the catch-all harmless. If it ever
        // moves above the routes it is meant to follow, this goes red rather
        // than the whole API quietly turning into 404s.
        const res = await app.request('/api/health');

        assert.equal(res.status, 200);
        assert.equal(((await res.json()) as { status: string }).status, 'ok');
    });
});
