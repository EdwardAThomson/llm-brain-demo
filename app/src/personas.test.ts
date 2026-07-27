// Personas: parsing, the Postgres mapping, and the cookie round trip.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { app } from './index.js';
import { DEFAULT_PERSONA, PERSONA_SETTING, PERSONAS, parsePersona, personaSql } from './personas.js';

// Pinned so the signatures below are reproducible and the module's
// random-per-process fallback is not what is under test here.
const SECRET = 'test-secret-not-used-outside-this-file';
let priorSecret: string | undefined;

before(() => {
    priorSecret = process.env['SESSION_SECRET'];
    process.env['SESSION_SECRET'] = SECRET;
});

after(() => {
    if (priorSecret === undefined) delete process.env['SESSION_SECRET'];
    else process.env['SESSION_SECRET'] = priorSecret;
});

describe('parsePersona', () => {
    it('accepts exactly the two spec personas', () => {
        assert.deepEqual([...PERSONAS], ['support', 'analyst']);
        for (const persona of PERSONAS) assert.equal(parsePersona(persona), persona);
    });

    it('rejects everything else', () => {
        // 'admin' and 'Analyst' matter specifically: roles.sql lowercases and
        // whitelists, so a caller who guesses a plausible name or the right
        // name in the wrong case must not slip through here either.
        for (const bad of ['admin', 'Analyst', 'ANALYST', '', 'support ', null, undefined, 7, { id: 'support' }]) {
            assert.equal(parsePersona(bad), undefined, `expected ${JSON.stringify(bad)} to be rejected`);
        }
    });
});

describe('personaSql', () => {
    it('passes the persona as a bind parameter, never as SQL text', () => {
        const { text, values } = personaSql('analyst');
        assert.deepEqual(values, ['analyst']);
        assert.ok(!text.includes('analyst'), 'persona value must not be interpolated into the statement');
        assert.match(text, /\$1/);
    });

    it('sets the variable roles.sql reads, transaction-scoped', () => {
        const { text } = personaSql('support');
        assert.ok(text.includes(`'${PERSONA_SETTING}'`), `expected the statement to set ${PERSONA_SETTING}`);
        // The third set_config argument is is_local: true confines the setting
        // to the transaction, which is what makes the hat die with it.
        assert.match(text, /set_config\([^)]*,\s*true\s*\)/);
    });
});

/** The Set-Cookie header values from a response, by cookie name. */
function cookiesFrom(res: Response): Map<string, string> {
    const jar = new Map<string, string>();
    for (const header of res.headers.getSetCookie()) {
        const pair = header.split(';')[0] ?? '';
        const eq = pair.indexOf('=');
        if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return jar;
}

function cookieHeader(jar: Map<string, string>): string {
    return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

describe('GET /api/persona', () => {
    it('defaults to the narrower persona and issues signed cookies', async () => {
        const res = await app.request('/api/persona');
        assert.equal(res.status, 200);

        const body = (await res.json()) as { persona: { id: string; explainer: string }; available: unknown[] };
        assert.equal(body.persona.id, DEFAULT_PERSONA);
        assert.equal(body.persona.id, 'support');
        assert.equal(body.available.length, 2);
        assert.ok(body.persona.explainer.length > 0, 'the banner explainer is required by §6');

        const jar = cookiesFrom(res);
        assert.ok(jar.has('persona'), 'persona cookie must be set');
        assert.ok(jar.has('sid'), 'session cookie must be set');
        // Signed, not bare: the raw value alone would be trivially forgeable.
        assert.notEqual(jar.get('persona'), 'support');
        assert.match(jar.get('persona') ?? '', /^support\./);
    });

    it('marks its cookies HttpOnly and not Secure (plain-HTTP localhost)', async () => {
        const res = await app.request('/api/persona');
        const headers = res.headers.getSetCookie();
        assert.ok(headers.length >= 2);
        for (const header of headers) {
            assert.match(header, /HttpOnly/i);
            assert.doesNotMatch(header, /Secure/i);
        }
    });
});

describe('POST /api/persona', () => {
    async function post(body: unknown, cookie?: string): Promise<Response> {
        return app.request('/api/persona', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                ...(cookie === undefined ? {} : { cookie }),
            },
            body: JSON.stringify(body),
        });
    }

    it('switches to a known persona and reports the reset', async () => {
        const res = await post({ persona: 'analyst' });
        assert.equal(res.status, 200);
        const body = (await res.json()) as { persona: { id: string }; session_reset: boolean };
        assert.equal(body.persona.id, 'analyst');
        assert.equal(body.session_reset, true);
        assert.match(cookiesFrom(res).get('persona') ?? '', /^analyst\./);
    });

    it('rejects an unknown persona rather than defaulting', async () => {
        for (const bad of [{ persona: 'admin' }, { persona: '' }, {}, 'analyst', null]) {
            const res = await post(bad);
            assert.equal(res.status, 400, `expected ${JSON.stringify(bad)} to be refused`);
        }
    });

    it('rejects a malformed body without throwing', async () => {
        const res = await app.request('/api/persona', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: 'not json at all',
        });
        assert.equal(res.status, 400);
    });

    it('emits exactly one Set-Cookie per name', async () => {
        // Asserted on the raw headers, not on a parsed jar: a Map-based helper
        // silently keeps the last duplicate, which is precisely how a response
        // carrying both persona=support and persona=analyst can look correct
        // while relying on the browser's last-wins tie-break.
        const identified = cookiesFrom(await app.request('/api/persona'));
        const res = await post({ persona: 'analyst' }, cookieHeader(identified));

        const names = res.headers.getSetCookie().map((h) => h.split('=')[0]);
        assert.deepEqual(
            [...names].sort(),
            ['persona', 'sid'],
            `expected one cookie per name, got ${JSON.stringify(names)}`,
        );
    });

    it('starts a new session on switch, so no turns cross personas', async () => {
        const first = await post({ persona: 'analyst' });
        const firstSid = cookiesFrom(first).get('sid');

        const second = await post({ persona: 'support' }, cookieHeader(cookiesFrom(first)));
        const secondSid = cookiesFrom(second).get('sid');

        assert.ok(firstSid !== undefined && secondSid !== undefined);
        assert.notEqual(firstSid, secondSid, 'switching persona must not retain the session id');
    });
});

describe('cookie tampering', () => {
    it('falls back to the default persona when the signature does not verify', async () => {
        // The unsigned value an attacker would reach for first.
        const res = await app.request('/api/persona', { headers: { cookie: 'persona=analyst' } });
        const body = (await res.json()) as { persona: { id: string } };
        assert.equal(body.persona.id, DEFAULT_PERSONA);
    });

    it('does not accept a valid signature transplanted onto a different value', async () => {
        const issued = cookiesFrom(await app.request('/api/persona'));
        const signature = (issued.get('persona') ?? '').split('.').slice(1).join('.');

        const res = await app.request('/api/persona', {
            headers: { cookie: `persona=analyst.${signature}` },
        });
        const body = (await res.json()) as { persona: { id: string } };
        assert.equal(body.persona.id, DEFAULT_PERSONA, 'a support signature must not authenticate analyst');
    });

    it('refuses a session id whose signature does not verify', async () => {
        const res = await app.request('/api/persona', { headers: { cookie: 'sid=someone-elses-session' } });
        assert.notEqual(cookiesFrom(res).get('sid'), 'someone-elses-session');
    });
});
