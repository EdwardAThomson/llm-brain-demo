# Two-Lane Demo — Execution Plan (Cloudflare-hosted profile)

**Companion to:** `cf-hosted-spec.md` · **Status:** v0.2 (loop-ready)

> **Profile note:** this spec/plan pair describes the **Cloudflare-hosted
> profile**, an alternative deployment pattern for the public, zero-cost
> hosted demo. It is not the main pattern. The main pattern is the portable
> core (local-first: Docker, Postgres with RLS + pgvector + full-text search,
> Hono on Node): see `core-spec.md` and `core-plan.md`. Build the core first;
> this profile layers on via the adapter seam (core spec §2).

This plan is the working checklist for an autonomous build loop. The spec covers
*what*; this covers *in what order*, with the aim of never having more than one
half-finished thing at a time.

## How to work this plan (loop rules)

- Work items **top to bottom** within a phase; do not start a phase before the
  previous phase's **Done when** check passes.
- One item per iteration. Complete it, tick its box, and commit the work and the
  tick together. Never tick an item whose verification you did not run.
- Items tagged **[HUMAN]** need a person (account creation, secrets, spend limits,
  domain). Do not attempt them, do not fake them: if the next unchecked item is
  [HUMAN], record what is needed in `BLOCKED.md`, commit, and stop cleanly.
- Anything tempting but not traceable to a spec section goes in `LATER.md`,
  never into the build. Third data source, memory, agents: all `LATER.md`.
- Keep `DEVLOG.md` updated: one dated paragraph per iteration on what was done
  and why.

## Phase 0 — decisions on record

Defaults below are adopted; override by editing this file before launch.

- [ ] Write `README.md` stub recording: license **Apache-2.0** (business-card
  effect; protectable value lives in the private overlay), working name
  **llm-brain-demo**, and the public/private boundary (public repo is skeleton
  UI only: no lead capture, no Policy Scanner integration; anything beyond
  lives in a private overlay repo).
- [ ] Add `LICENSE` (Apache-2.0) and empty `LATER.md`.
- [ ] **[HUMAN]** Choose domain: `demo.` subdomain of the consultancy site
  (recommended) vs standalone. Record in README.
- [ ] Add `config/models.json` pinning exact model strings for router (Haiku)
  and synthesis (Sonnet) — model choice lives in config, not code (spec §2).

**Done when:** README states license, name, and boundary; `config/models.json`
exists and is the only place model IDs appear.

## Phase 1 — prerequisites

- [ ] **[HUMAN]** Neon project created (main + scratch branch); connection
  strings available as secrets.
- [ ] **[HUMAN]** Cloudflare: Pages project, Worker, KV namespace, Vectorize
  index, Turnstile site key.
- [ ] **[HUMAN]** Anthropic API key with a low account-level spend limit (belt
  and braces alongside the in-app budget guard).
- [ ] Scaffold repo layout per spec: `worker/` (Hono + wrangler config with
  placeholder bindings), `web/` (React/Vite), `infra/`, `corpus/`, `scripts/`.
  Must build/lint clean with no secrets present.

**Done when:** `wrangler deploy --dry-run` and the web build both pass locally
with placeholder bindings.

## Phase 2 — Milestone A: data foundations

Order matters: the corpus must be written against the seeded data, not before.

- [ ] `infra/roles.sql`: RLS policies **first** — `demo_readonly` role
  (SELECT-only, `statement_timeout=3s`, read-only transactions), persona
  session variable, per-persona row/column policies (spec §3.1). Policies shape
  the schema, and they are the demo's centrepiece.
- [ ] `infra/schema.sql`: customers, orders, tickets, staff DDL with column
  comments (spec §3.2), shaped to satisfy the RLS policies above.
- [ ] `scripts/seed.py`: Faker generator run **offline**, output committed as
  `infra/seed.sql` for determinism. Sanity-target the data: one region's churn
  genuinely spikes last quarter; ticket response times *almost* meet the policy
  SLA, so the cross-lane question gets a nuanced answer.
- [ ] Verification item: script or documented psql session proving the same
  query returns visibly different rows as each persona, enforced by Postgres.
- [ ] Write `corpus/` (15–25 documents: policies, handbook, meeting notes)
  referencing the same product names, SLAs, and figures the seed data
  embodies. This internal consistency is what makes the cross-lane demo land.
- [ ] `scripts/ingest.ts`: chunk, embed via Workers AI, upsert Vectorize +
  D1 FTS5 mirror.

**Done when:** psql as `demo_readonly` with each persona variable returns
visibly different rows for the same query, and a Vectorize query for "refund"
returns the right chunks.

## Phase 3 — Milestone B: lanes and routing

- [ ] Hono Worker skeleton: session issue/verify, persona cookie, health route.
- [ ] SQL lane: schema-in-prompt → Haiku constrained tool call → Neon
  execution → error-retry-once → result envelope (spec §3.3).
- [ ] Doc lane: query embed → hybrid retrieve (vector + FTS5) → RRF merge →
  chunk envelope.
- [ ] Router: three tools, max 3 calls per turn; Sonnet synthesis with
  citations/attributions in the response envelope.
- [ ] Verification item: all four acceptance questions (spec §11.1–4) answer
  correctly via curl, and the response JSON includes the full tool trace.
  Script this as `scripts/acceptance.sh` so it is rerunnable.

**Done when:** `scripts/acceptance.sh` passes against a local/dev Worker.
No UI yet — resist starting it.

## Phase 4 — Milestone C: UI and guards

- [ ] Chat pane, tool-trace panel, persona switcher, suggested-prompts strip.
  Ugly is fine; the trace panel is the only component worth extra care.
- [ ] Turnstile gate, KV per-IP rate limits, daily budget guard with a graceful
  exhaustion message.
- [ ] Nightly reset cron: reseed Neon, clear KV counters.
- [ ] **[HUMAN]** Deploy to Pages on the chosen domain; production secrets set.
- [ ] Verification item: full acceptance list (spec criteria 1–5) run against
  production; a deliberately abusive session (rapid-fire messages, injection
  attempts in both lanes) degrades politely without spend spikes.

**Done when:** acceptance criteria 1–5 pass on the live URL and the abuse run
is documented in `DEVLOG.md`.

## Phase 5 — Milestone D: the argument layer (optional, high-value)

- [ ] README as a short essay: the two-lane thesis, architecture diagram, a
  "what production adds" section (real IdP, audit logging, egress controls,
  monitoring — the bridge to a consulting conversation), authorship/contact.
- [ ] **[HUMAN]** Fresh-clone test on the mini PC to validate the
  under-an-hour setup criterion.
- [ ] **[HUMAN]** Announcement post; add live URL and repo to proposal
  boilerplate.

## Risks and mitigations

- **Scope creep** is the only risk likely to kill this. Tripwire: any task not
  traceable to a spec section or acceptance criterion goes to `LATER.md`.
- **Neon cold starts (~500ms idle wake):** accept for demo; one README line so
  it reads as a known tradeoff rather than sloppiness.
- **Routing quality:** if Haiku misroutes edge cases, first lever is few-shot
  examples in the router prompt, second is upgrading the router model via
  config, never code changes.
- **Cross-lane question flops:** most likely failure of the money demo.
  Mitigate at the data layer (Phase 2 seeding) before touching prompts.
- **Calendar:** FRIL deadline is 31 July. Phases 2–3 can slip to August
  without loss; nothing here is date-bound.
