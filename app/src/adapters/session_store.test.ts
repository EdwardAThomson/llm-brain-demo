// InMemorySessionStore: the TTL and replay window core spec §6 fixes.
//
// The store was written with the adapter seam and had never been executed
// until this file existed.

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { InMemorySessionStore } from './session_store.js';
import { SESSION_TTL_MS, SESSION_TURN_WINDOW } from './types.js';

function turn(content: string): { role: 'user'; content: string; at: number } {
    return { role: 'user', content, at: Date.now() };
}

describe('InMemorySessionStore', () => {
    it('returns nothing for an unknown session', async () => {
        const store = new InMemorySessionStore();
        assert.deepEqual(await store.read('never-seen'), []);
    });

    it('replays turns oldest first', async () => {
        const store = new InMemorySessionStore();
        await store.append('s', turn('first'));
        await store.append('s', turn('second'));

        assert.deepEqual(
            (await store.read('s')).map((t) => t.content),
            ['first', 'second'],
        );
    });

    it('keeps sessions apart', async () => {
        const store = new InMemorySessionStore();
        await store.append('a', turn('for a'));
        await store.append('b', turn('for b'));

        assert.equal((await store.read('a')).length, 1);
        assert.equal((await store.read('a'))[0]?.content, 'for a');
    });

    it(`keeps only the last ${SESSION_TURN_WINDOW} turns`, async () => {
        const store = new InMemorySessionStore();
        for (let i = 0; i < SESSION_TURN_WINDOW + 4; i++) await store.append('s', turn(`turn-${i}`));

        const turns = await store.read('s');
        assert.equal(turns.length, SESSION_TURN_WINDOW);
        // The window is trailing: the oldest are the ones dropped.
        assert.equal(turns[0]?.content, 'turn-4');
        assert.equal(turns.at(-1)?.content, `turn-${SESSION_TURN_WINDOW + 3}`);
    });

    it('hands back a copy, so a caller cannot mutate stored state', async () => {
        const store = new InMemorySessionStore();
        await store.append('s', turn('original'));

        (await store.read('s')).push(turn('injected'));

        assert.equal((await store.read('s')).length, 1);
    });

    it('expires a session after the TTL', async () => {
        mock.timers.enable({ apis: ['Date'] });
        try {
            const store = new InMemorySessionStore();
            await store.append('s', turn('hello'));

            mock.timers.tick(SESSION_TTL_MS - 1);
            assert.equal((await store.read('s')).length, 1, 'must survive right up to the TTL');

            mock.timers.tick(2);
            assert.deepEqual(await store.read('s'), [], 'must be gone once the TTL passes');
        } finally {
            mock.timers.reset();
        }
    });

    it('slides the TTL on each turn, so an active conversation does not expire', async () => {
        mock.timers.enable({ apis: ['Date'] });
        try {
            const store = new InMemorySessionStore();
            await store.append('s', turn('one'));

            // Three quarters of the way to expiry, twice over: a fixed TTL
            // would have dropped this session by the second read.
            mock.timers.tick(SESSION_TTL_MS * 0.75);
            await store.append('s', turn('two'));
            mock.timers.tick(SESSION_TTL_MS * 0.75);

            assert.equal((await store.read('s')).length, 2);
        } finally {
            mock.timers.reset();
        }
    });

    it('sweeps expired sessions on write rather than holding them', async () => {
        mock.timers.enable({ apis: ['Date'] });
        try {
            const store = new InMemorySessionStore();
            await store.append('abandoned', turn('stale'));

            mock.timers.tick(SESSION_TTL_MS + 1);
            await store.append('active', turn('fresh'));

            assert.deepEqual(await store.read('abandoned'), []);
            assert.equal((await store.read('active')).length, 1);
        } finally {
            mock.timers.reset();
        }
    });
});
