import { expect, test } from '@playwright/test';

import type { ChatResponse, DocLaneResult, SqlLaneResult } from '../web/src/api.js';

// The UI of core spec §7, driven in a real browser against the real Node
// process serving the real built bundle.
//
// WHAT THIS PROVES, AND WHAT IT DOES NOT. The persona tests below are true end
// to end: they drive the actual `/api/persona` routes, which need no model.
// The trace tests stub `POST /api/chat` with canned `ChatResponse` envelopes.
//
// That stub is deliberate and bounded, and it is not a stand-in for a live run.
// What is under test here is the *rendering* -- whether a viewer can see the
// SQL, the chunks, their sources and scores, and the states a live run cannot
// be asked to produce on demand: an empty chunk list, a spend-capped session, a
// tool-call ceiling, a truncated row display, a server with no key configured.
// Reaching those for real would mean provoking failure modes; reaching them
// from a typed fixture costs nothing and asserts the same rendering.
//
// What nobody should read into a green run here is that a real turn was
// exercised. Two harnesses make that claim and this is neither of them:
// `e2e-live/acceptance.spec.ts` (same browser, live stack, no fixtures) and
// `scripts/acceptance.sh` (the same criteria over HTTP). This file keeps
// running on a machine with no key or no stack, which is why it stays separate.
//
// The fixtures are typed as `ChatResponse` on purpose. `web/src/api.ts`
// mirrors the server's types by hand rather than importing across the
// workspace boundary, and a typed fixture is what makes that mirror falsifiable
// -- if the server's shape moves and the mirror does not, these stop compiling.

const sqlResult: SqlLaneResult = {
    lane: 'sql',
    sql: 'SELECT region, count(*) AS churned\n  FROM customers\n WHERE churned_at >= date_trunc(\'quarter\', now()) - interval \'3 months\'\n GROUP BY region\n ORDER BY churned DESC;',
    columns: ['region', 'churned'],
    rows: [
        { region: 'North', churned: 34 },
        { region: 'South', churned: 21 },
    ],
    row_count: 2,
    truncated: false,
    retried: false,
    error: null,
    timings: { generate_ms: 810, execute_ms: 12, total_ms: 822 },
};

const sqlTurn: ChatResponse = {
    answer: 'The North region had the most churned customers last quarter, with 34.',
    persona: 'analyst',
    trace: [{ step: 1, tool: 'query_database', result: sqlResult, elapsed_ms: 822 }],
    truncated: false,
    spend: [{ role: 'router', usage: { input_tokens: 900, output_tokens: 60 }, usd: 0.0042 }],
    session_usd: 0.0042,
    capped: false,
    timings: { total_ms: 1900 },
};

const docsResult: DocLaneResult = {
    lane: 'docs',
    query: 'partial refunds policy',
    chunks: [
        {
            chunk: {
                id: 'c1',
                doc_id: 'refund-policy',
                title: 'Refund Policy',
                section: 'Partial refunds',
                acl: 'support',
                text: 'Partial refunds are available within 30 days of renewal, prorated by the unused term.',
            },
            rrf_score: 0.0328,
            vector: { rank: 1, score: 0.881 },
            keyword: { rank: 2, score: 0.412 },
        },
    ],
    counts: { vector: 8, keyword: 8, fused: 1 },
    error: null,
    timings: { embed_ms: 41, vector_ms: 9, keyword_ms: 6, total_ms: 56 },
};

const docsTurn: ChatResponse = {
    answer: 'Partial refunds are allowed within 30 days, prorated by unused term.',
    persona: 'support',
    trace: [{ step: 1, tool: 'search_documents', result: docsResult, elapsed_ms: 56 }],
    truncated: false,
    spend: [],
    session_usd: 0.0031,
    capped: false,
    timings: { total_ms: 1400 },
};

/** Criterion §10.5 as Support sees it: RLS filtered every chunk in Postgres. */
const emptyDocsTurn: ChatResponse = {
    ...docsTurn,
    answer: 'I could not find anything in the documents available to this persona.',
    trace: [
        {
            step: 1,
            tool: 'search_documents',
            result: {
                lane: 'docs',
                query: 'executive compensation policy',
                chunks: [],
                counts: { vector: 0, keyword: 0, fused: 0 },
                error: null,
                timings: { embed_ms: 38, vector_ms: 7, keyword_ms: 5, total_ms: 50 },
            },
            elapsed_ms: 50,
        },
    ],
};

/**
 * Criterion §10.3: both lanes in one turn. The live harness exercises this for
 * real; here it pins the *panel's* behaviour when a trace has two steps, which
 * is the case a one-step fixture can never reach -- two badges, two kinds of
 * evidence, one answer above them.
 */
const crossLaneTurn: ChatResponse = {
    answer: 'Median first response is 3.4 hours against the 4-hour target in the support policy, so the promise is being met.',
    persona: 'analyst',
    trace: [
        { step: 1, tool: 'search_documents', result: docsResult, elapsed_ms: 56 },
        { step: 2, tool: 'query_database', result: sqlResult, elapsed_ms: 822 },
    ],
    truncated: false,
    spend: [{ role: 'router', usage: { input_tokens: 1200, output_tokens: 90 }, usd: 0.0061 }],
    session_usd: 0.0061,
    capped: false,
    timings: { total_ms: 3100 },
};

/**
 * Two different `truncated` flags mean two different things, and mixing them up
 * would let a real regression pass. This one is `SqlLaneResult.truncated`: the
 * lane capped how many rows it *displays*, while `row_count` still reports what
 * Postgres returned. That distinction is load-bearing for §10.4, where the
 * comparison between personas is about the real row count.
 */
const truncatedRowsTurn: ChatResponse = {
    ...sqlTurn,
    trace: [
        {
            step: 1,
            tool: 'query_database',
            result: { ...sqlResult, row_count: 500, truncated: true },
            elapsed_ms: 822,
        },
    ],
};

/** And this one is `ChatResponse.truncated`: the turn hit its tool-call ceiling. */
const ceilingTurn: ChatResponse = {
    ...sqlTurn,
    answer: 'Partial: I found the churn figures but ran out of steps before checking the policy.',
    truncated: true,
};

const cappedTurn: ChatResponse = {
    ...sqlTurn,
    answer: 'This session has reached its spend cap.',
    trace: [],
    spend: [],
    capped: true,
};

/** Stub `/api/chat` with one envelope, so the panel is the only thing on test. */
async function stubChat(page: import('@playwright/test').Page, body: ChatResponse): Promise<void> {
    await page.route('**/api/chat', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
}

test('the persona switcher shows the server\'s own "what changed and why" text', async ({ page }) => {
    // Fully end to end: /api/persona needs no model. The banner is asserted
    // against the text the API returns, not against a copy in the test, which
    // is what makes this a check that the two cannot drift apart.
    const api = await page.request.get('/api/persona');
    const { available } = (await api.json()) as { available: { id: string; label: string; explainer: string }[] };
    const analyst = available.find((p) => p.id === 'analyst');
    expect(analyst, 'the server should offer an analyst persona').toBeDefined();

    await page.goto('/');

    await page.getByRole('button', { name: analyst!.label }).click();

    await expect(page.getByText(analyst!.explainer)).toBeVisible();
    await expect(page.getByRole('button', { name: analyst!.label })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('New persona, new session')).toBeVisible();
});

test('a suggested prompt fills the composer with the criterion verbatim', async ({ page }) => {
    await stubChat(page, sqlTurn);
    await page.goto('/');

    await page.getByRole('button', { name: 'SQL question' }).click();

    // Verbatim from core spec §10.1 -- the strip exists so the acceptance
    // criteria can be clicked rather than retyped.
    await expect(page.getByLabel('Question')).toHaveValue('Which region had the most churned customers last quarter?');
});

test('the trace panel shows the SQL, the rows and the timings', async ({ page }) => {
    await stubChat(page, sqlTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('Which region had the most churned customers last quarter?');
    await page.getByRole('button', { name: 'Ask' }).click();

    await expect(page.getByText(sqlTurn.answer)).toBeVisible();

    // Collapsed by default: the answer comes first.
    await expect(page.getByText('GROUP BY region')).toHaveCount(0);

    await page.getByRole('button', { name: /Trace:/ }).click();

    // The badge, not the thesis paragraph above -- which also says "SQL lane".
    await expect(page.locator('.badge').getByText('SQL lane')).toBeVisible();
    await expect(page.getByText('GROUP BY region')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'North' })).toBeVisible();
    await expect(page.getByText('2 rows from Postgres')).toBeVisible();
});

test('the trace panel shows chunks with their sources and per-lane scores', async ({ page }) => {
    await stubChat(page, docsTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('What does our refund policy say about partial refunds?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await page.getByRole('button', { name: /Trace:/ }).click();

    await expect(page.locator('.badge').getByText('Document lane')).toBeVisible();
    await expect(page.locator('.chunk-head')).toContainText('Refund Policy');
    await expect(page.locator('.chunk-head')).toContainText('Partial refunds');
    await expect(page.getByText('prorated by the unused term')).toBeVisible();

    // Both lanes' ranks, not just the fused number: "why is this chunk here?"
    await expect(page.getByText('RRF 0.0328')).toBeVisible();
    await expect(page.getByText('vector: #1')).toBeVisible();
    await expect(page.getByText('keyword: #2')).toBeVisible();
});

test('an empty chunk list reads as row-level security, not as a blank panel', async ({ page }) => {
    await stubChat(page, emptyDocsTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('What is the executive compensation policy?');
    await page.getByRole('button', { name: 'Ask' }).click();
    await page.getByRole('button', { name: /Trace:/ }).click();

    // Criterion §10.5 is this sentence. A blank space would technically be
    // "no chunks" and would demonstrate nothing.
    await expect(page.getByText('No chunks visible to this persona')).toBeVisible();
    await expect(page.getByText('the rows never reached this process')).toBeVisible();
});

test('a two-lane turn shows both lanes, both kinds of evidence, and one answer', async ({ page }) => {
    // Criterion §10.3 as the panel has to render it. Everything else in this
    // file is a single-step trace, so without this the two-step path -- ordered
    // steps, two badges, SQL and chunks side by side -- was never rendered in a
    // test at all.
    await stubChat(page, crossLaneTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('Are we meeting the response times promised in the support policy?');
    await page.getByRole('button', { name: 'Ask' }).click();

    // The toggle counts the steps before anyone opens it.
    await expect(page.getByRole('button', { name: /Trace: 2 steps/ })).toBeVisible();
    await page.getByRole('button', { name: /Trace:/ }).click();

    await expect(page.locator('.badge')).toHaveText(['Document lane', 'SQL lane']);
    await expect(page.getByText('prorated by the unused term')).toBeVisible();
    await expect(page.getByText('GROUP BY region')).toBeVisible();

    // One synthesized answer above the two lanes, not one answer per lane.
    await expect(page.locator('p.answer')).toHaveCount(1);
});

test('a display-truncated row set still reports what Postgres returned', async ({ page }) => {
    // `SqlLaneResult.truncated` -- the lane showed fewer rows than it got. The
    // count has to stay the real one: §10.4 compares personas by row count, and
    // a panel that reported the display cap instead would flatten exactly the
    // difference the criterion is about.
    await stubChat(page, truncatedRowsTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('Show me every customer.');
    await page.getByRole('button', { name: 'Ask' }).click();
    await page.getByRole('button', { name: /Trace:/ }).click();

    await expect(page.getByText('500 rows from Postgres')).toBeVisible();
    await expect(page.getByText('(display truncated)')).toBeVisible();
});

test('a turn that hit its tool-call ceiling says the answer is partial', async ({ page }) => {
    // `ChatResponse.truncated` -- a different flag from the one above and from
    // `capped`, with a different meaning and its own banner. All three are
    // states a reader can hit, and none of them should read as a normal answer.
    await stubChat(page, ceilingTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('Compare everything to everything.');
    await page.getByRole('button', { name: 'Ask' }).click();

    await expect(page.getByText('Partial answer: the turn hit its tool-call ceiling')).toBeVisible();
});

test('a capped session says so in the transcript', async ({ page }) => {
    await stubChat(page, cappedTurn);
    await page.goto('/');

    await page.getByLabel('Question').fill('anything at all');
    await page.getByRole('button', { name: 'Ask' }).click();

    await expect(page.getByText('Refused: this session reached its spend cap')).toBeVisible();
    await expect(page.getByText('No model call was made')).toBeVisible();
});

test('a server with no API key explains itself instead of looking broken', async ({ page }) => {
    // The real 503 body from app/src/index.ts when chat deps are unconfigured.
    // This is the exact state of a fresh clone with no key, so it is the first
    // thing many readers will see -- it has to name the fix.
    await page.route('**/api/chat', async (route) => {
        await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'chat is not configured on this server' }),
        });
    });
    await page.goto('/');

    await page.getByLabel('Question').fill('Which region had the most churned customers last quarter?');
    await page.getByRole('button', { name: 'Ask' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toContainText('chat is not configured on this server');
    await expect(alert).toContainText('ANTHROPIC_API_KEY');
});
