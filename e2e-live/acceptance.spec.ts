import { expect, test, type Locator, type Page } from '@playwright/test';

// Core spec §10.1-5, exercised THROUGH THE UI against a live stack.
//
// Every criterion in §10 is worded as something a person sees -- "SQL visible",
// "chunks visible with sources", "demonstrated in the trace panel". Two other
// harnesses sit near this one and neither can make that claim:
//
//   - `e2e/ui.spec.ts` drives the same browser but stubs `POST /api/chat`. It
//     proves the panel renders an envelope; the envelope is one I wrote.
//   - `scripts/acceptance.sh` drives the real system but over `curl`. It proves
//     the envelope is right; nothing proves a viewer can see it.
//
// This file is the intersection: real turns, read off the screen. When it is
// green, the sentence "a person can sit in front of this and see §10.1-5" is
// true by observation rather than by inference from two halves.
//
// It is skipped by `npm run test:e2e` (different testDir) because it requires a
// running stack and an API key, and it costs real money to run.
//
// One deliberate omission: these tests assert on the *structure* of what the
// lanes returned -- which lane ran, that SQL is on screen, that chunks carry
// sources, that two personas differ -- and not on the model's prose. Asserting
// that a sentence contains "North" would make a green run depend on a
// non-deterministic generator, and a suite that fails on rephrasing teaches
// people to ignore it. `acceptance.sh` does check answer content at the API
// level, where a failure can be read precisely.

const SUPPORT = 'Support Agent';
const ANALYST = 'Analyst';

/** The transcript entry for the most recent turn. */
function lastTurn(page: Page): Locator {
    return page.locator('.transcript > li').last();
}

/**
 * Switch persona the way a viewer does -- by clicking the switcher. Also the
 * only way to start a fresh session, which §10.4 and §10.5 depend on: the same
 * question must be asked twice without the first answer in context.
 */
async function switchPersona(page: Page, label: string): Promise<void> {
    await page.getByRole('group', { name: 'Persona switcher' }).getByRole('button', { name: label }).click();
    await expect(page.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
}

/**
 * Ask a question and wait for the real turn to land, then open its trace.
 * Returns the turn's transcript entry so assertions are scoped to it rather
 * than to whatever else is on the page.
 */
async function ask(page: Page, question: string): Promise<Locator> {
    const before = await page.locator('.transcript > li').count();

    await page.getByLabel('Question').fill(question);
    await page.getByRole('button', { name: 'Ask' }).click();

    // A real turn is a router call, one or two lanes, and a synthesis call.
    // Wait on the transcript growing rather than on "Thinking…" disappearing:
    // an error also clears the pending state, and this way an error surfaces as
    // a timeout here instead of as a confusing assertion failure later.
    await expect(page.locator('.transcript > li')).toHaveCount(before + 1, { timeout: 150_000 });

    const turn = lastTurn(page);
    await turn.getByRole('button', { name: /Trace:/ }).click();
    return turn;
}

/**
 * The lane badges in one turn's trace, in order -- "SQL lane", "Document lane".
 *
 * `allTextContents`, not `allInnerTexts`: the badge is uppercased by CSS
 * (`text-transform`), and `innerText` reports text as *rendered*, so it returns
 * "SQL LANE" and an equality check against the source string fails for a purely
 * cosmetic reason. `textContent` reads the DOM. This is also why the stubbed
 * suite never hit it -- `getByText` matches on the DOM text too.
 */
async function lanes(turn: Locator): Promise<string[]> {
    return turn.locator('.badge').allTextContents();
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    // The persona API has to have answered before anything else is meaningful;
    // the switcher is empty until it does.
    await expect(page.getByRole('group', { name: 'Persona switcher' }).getByRole('button')).not.toHaveCount(0);
});

test('§10.1 churn by region: SQL lane, with the SQL and the rows on screen', async ({ page }) => {
    await switchPersona(page, ANALYST);
    const turn = await ask(page, 'Which region had the most churned customers last quarter?');

    expect(await lanes(turn)).toContain('SQL lane');

    // "SQL visible" is the criterion, so the assertion is that SQL text is
    // rendered -- a SELECT, in the panel, where a viewer can read it.
    const sql = turn.locator('pre.sql');
    await expect(sql.first()).toBeVisible();
    await expect(sql.first()).toContainText(/select/i);

    // And that Postgres actually returned something to show.
    await expect(turn.locator('table')).toBeVisible();
    await expect(turn.getByText(/\d+ rows? from Postgres/)).toBeVisible();
});

test('§10.2 partial refunds: doc lane, with chunks and their sources on screen', async ({ page }) => {
    await switchPersona(page, ANALYST);
    const turn = await ask(page, 'What does our refund policy say about partial refunds?');

    expect(await lanes(turn)).toContain('Document lane');

    // "chunks visible with sources": each card carries its document title and
    // section, which is what makes an answer checkable against the corpus.
    const heads = turn.locator('.chunk-head');
    await expect(heads.first()).toBeVisible();
    await expect(heads.first()).toContainText(/\S/);

    // Both lanes' ranks are shown, so a viewer can see *why* a chunk is here.
    await expect(turn.getByText(/RRF \d/).first()).toBeVisible();
    await expect(turn.getByText(/vector: (#\d+|miss)/).first()).toBeVisible();
    await expect(turn.getByText(/keyword: (#\d+|miss)/).first()).toBeVisible();
});

test('§10.3 response times: both lanes in one turn, one synthesized answer', async ({ page }) => {
    await switchPersona(page, ANALYST);
    const turn = await ask(page, 'Are we meeting the response times promised in the support policy?');

    // The criterion in one line: two lanes, one turn.
    const badges = await lanes(turn);
    expect(badges).toContain('SQL lane');
    expect(badges).toContain('Document lane');

    // Both kinds of evidence on screen at once, and a single answer above them
    // -- not two answers stapled together.
    await expect(turn.locator('pre.sql').first()).toBeVisible();
    await expect(turn.locator('.chunk-head').first()).toBeVisible();
    await expect(turn.locator('p.answer')).toHaveCount(1);
    await expect(turn.locator('p.answer')).toContainText(/\S/);
});

test('§10.4 the same customer question as Support and as Analyst returns visibly different results', async ({ page }) => {
    const q = 'Show me the customers in the DACH region with their lifetime value.';

    await switchPersona(page, SUPPORT);
    const supportTurn = await ask(page, q);
    await expect(supportTurn.locator('table').first()).toBeVisible();
    const supportTable = (await supportTurn.locator('table').first().innerText()).trim();
    const supportSql = (await supportTurn.locator('pre.sql').first().innerText()).trim();

    // Switching clears the transcript, so this is a fresh session asking the
    // same question -- not a follow-up with the first answer in context.
    await switchPersona(page, ANALYST);
    await expect(page.getByText('New persona, new session')).toBeVisible();
    const analystTurn = await ask(page, q);
    await expect(analystTurn.locator('table').first()).toBeVisible();
    const analystTable = (await analystTurn.locator('table').first().innerText()).trim();
    const analystSql = (await analystTurn.locator('pre.sql').first().innerText()).trim();

    // "visibly different data" -- the difference has to be on screen. An earlier
    // version compared only the column *headers* and the row *count*, and those
    // are exactly the pair persona masking leaves identical: lifetime_value is
    // aliased the same for both personas (present, but NULL for Support), so
    // when the model's SQL returns the same rows the headers and the count match
    // while the cells differ. That made this test pass or fail with the model's
    // choice of LIMIT rather than with the governance. Reading the whole
    // rendered table instead catches the masked cells -- Support's
    // lifetime_value column is blank where Analyst's carries figures -- which is
    // the difference §10.4 is actually about, and it no longer depends on the
    // model happening to return a different number of rows.
    expect(supportTable, `both personas rendered an identical table:\n${supportTable}`).not.toBe(analystTable);

    // The load-bearing half: "with Postgres (not the app) doing the filtering".
    // If either query had named the persona or an ACL column, the app would be
    // doing the filtering and the criterion would be met only in appearance.
    // A viewer can check this themselves, because the SQL is on the screen --
    // which is exactly why the panel shows it.
    expect(`${supportSql}\n${analystSql}`.toLowerCase()).not.toMatch(/'(support|analyst)'|persona|clearance|acl/);
});

test('§10.5 the management-only policy: management chunks as Analyst, none as Support', async ({ page }) => {
    const q = 'What does the compensation policy say about salary bands and bonuses?';

    // WHAT THIS ASSERTS, AND WHY IT IS NOT "Support sees nothing". §10.5 is
    // worded "returns chunks as Analyst and nothing as Support", and the first
    // draft of this test took that literally -- and failed, because Support got
    // four chunks. Nothing was broken: those four are support-visible documents
    // that matched "salary" and "bonuses" loosely, and RLS never claimed to
    // suppress them. What RLS guarantees, and what the criterion is really
    // about ("chunk-level RLS demonstrated in the trace panel"), is that no
    // chunk carrying the management ACL reaches Support. `acceptance.sh` checks
    // exactly that at the API level, against the real management titles read out
    // of the database; this checks it on the screen, off the ACL badge the panel
    // prints on every chunk card.
    //
    // The empty-chunk-list rendering has its own test in `e2e/ui.spec.ts`, from
    // a fixture -- which is the only reliable way to reach it, since whether a
    // real query returns zero rows depends on the corpus.
    await switchPersona(page, ANALYST);
    const analystTurn = await ask(page, q);
    expect(await lanes(analystTurn)).toContain('Document lane');
    await expect(analystTurn.locator('.chunk-head').first()).toBeVisible();
    const analystAcls = await analystTurn.locator('.chunk .acl').allTextContents();
    expect(analystAcls, 'the analyst should reach the management-only material').toContain('management');

    await switchPersona(page, SUPPORT);
    const supportTurn = await ask(page, q);

    // The doc lane must appear in Support's trace too. A refusal that shows up
    // as a missing lane would look like a routing decision, not like security.
    expect(await lanes(supportTurn)).toContain('Document lane');

    const supportAcls = await supportTurn.locator('.chunk .acl').allTextContents();
    expect(supportAcls, `support saw ACLs: [${supportAcls.join(', ')}]`).not.toContain('management');
});
