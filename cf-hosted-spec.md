# Two-Lane "LLM Brain" Reference Demo — Technical Specification (Cloudflare-hosted profile)

**Status:** Draft v0.1 · **Target:** buildable in ~2 weekends, near-zero hosting cost

> **Profile note:** this document describes the **Cloudflare-hosted profile**,
> an alternative deployment pattern for the public, zero-cost hosted demo. It
> is not the main pattern. The main pattern is the portable core (local-first:
> Docker, Postgres with RLS + pgvector + full-text search, Hono on Node): see
> `core-spec.md` and `core-plan.md`.

## 1. Purpose and thesis

A public, hosted demonstration of the argument that a company "LLM brain" is a **router with governed tools**, not a single vector database. One chat interface over a synthetic SME, with two visibly separate lanes:

- **Structured lane** — customer/transactional data queried via text-to-SQL against a read-only database role, with row-level security per user role.
- **Document lane** — internal policies, handbook, and meeting notes retrieved via hybrid search (vector + keyword).

The demo's differentiator is transparency: every answer shows which tool fired, the generated SQL or retrieved chunks, and how the viewer's role changed what was accessible. The governance mechanics *are* the exhibit.

Non-goals: multi-tenancy, real connectors, memory, multi-agent orchestration, any real data. Scope is one synthetic company, two lanes, two personas.

## 2. Architecture overview

```
Browser (React/Vite, Cloudflare Pages)
        │  HTTPS + Turnstile
        ▼
Cloudflare Worker (Hono) ── API layer, session, rate limits, budget guard
        │
        ├── Anthropic API
        │     ├─ Haiku: route + generate SQL / search query
        │     └─ Sonnet: synthesize final answer with citations
        │
        ├── SQL lane: Neon serverless Postgres (free tier)
        │     · read-only role per persona, RLS policies
        │     · @neondatabase/serverless HTTP driver
        │
        ├── Doc lane: Cloudflare Vectorize (embeddings index)
        │     · Workers AI @cf/baai/bge-base-en-v1.5 for query embedding
        │     · D1 FTS5 table for keyword leg of hybrid search
        │
        ├── KV: sessions, per-IP rate counters, daily budget counter
        └── Cron Trigger: nightly reset (reseed Neon, clear KV)
```

Everything runs on Cloudflare free/cheap tiers plus Neon's free tier. The only meaningful variable cost is Anthropic API usage, which is capped (see §8).

## 3. The SQL lane

### 3.1 Why Neon rather than D1

The demo's core claim is that permissions belong in the data layer. D1 (SQLite) has no roles or RLS, so read-only enforcement would live in application code — precisely the pattern the demo argues against. Neon provides genuine Postgres semantics at zero cost for this workload:

- A `demo_readonly` role with `SELECT` only, no DDL, `statement_timeout = 3s`, `default_transaction_read_only = on`.
- **Row-level security** policies keyed on a session variable (`SET app.persona = 'support' | 'analyst'`), so the same query returns different rows for different personas — enforced by Postgres, not by the Worker.
- Column-level restriction via `GRANT SELECT (col, …)` or persona-specific views (e.g. support sees customer contact details but not `lifetime_value`; analyst sees revenue columns but masked emails).

Fallback if a single-vendor story is ever required: D1 with a SQL AST validator (single statement, `SELECT` only, denylist `PRAGMA`/`ATTACH`), clearly documented in the README as an application-layer compromise. Keeping this fallback documented is itself useful consulting material.

### 3.2 Schema (synthetic SME: ~30 staff, ~500 customers)

`customers` (id, name, email, segment, region, signup_date, status, lifetime_value) · `orders` (id, customer_id, date, amount, product, status) · `tickets` (id, customer_id, opened, closed, category, satisfaction) · `staff` (id, name, team, role). Seed data generated **offline** with Faker, committed as `seed.sql` for determinism — no generation logic in the Worker.

### 3.3 Query flow

1. Haiku receives the user question plus the schema (DDL + column comments) and the persona, and emits SQL via a constrained tool call.
2. Worker sets the persona session variable, executes against the read-only role.
3. On Postgres error (including RLS returning nothing), one bounded retry with the error message; then fail gracefully.
4. Sonnet synthesizes the answer from the result set. UI displays: routed lane, generated SQL, row count, and a "run as other persona" toggle for the same question.

## 4. The document lane

Corpus: 15–25 hand-written fake documents (employee handbook, refund policy, security policy, product FAQ, meeting notes, incident postmortem). Hand-written beats generated here — the documents need internal consistency with the SQL data (same product names, same policies the SQL lane's tickets reference) so cross-lane questions feel coherent.

Ingestion is a **deploy-time script**, not runtime: chunk (~400–600 tokens, heading-aware), embed via Workers AI REST API, upsert to Vectorize with metadata `{doc_id, title, section, acl}`; mirror chunk text into a D1 FTS5 table for the keyword leg.

Retrieval: embed query → Vectorize top-8 → FTS5 top-8 → reciprocal-rank-fusion merge → top-4 to Sonnet. A small `acl` tag on a couple of documents (e.g. a management-only compensation policy) lets the persona toggle demonstrate document-level permissions in this lane too, filtered by metadata at query time.

UI displays retrieved chunks with scores and source document, mirroring the SQL lane's transparency.

## 5. Routing

Single Anthropic tool-use call (Haiku) with three tools: `query_database(sql)`, `search_documents(query)`, `answer_directly(reason)`. Multi-tool turns are allowed (max 3 tool calls per user message) so questions like "are our ticket SLAs consistent with what the support policy promises?" can hit both lanes — this is the money demo, make it a suggested prompt. Sonnet performs final synthesis with inline attributions ("from the database…", "per the refund policy §2…").

## 6. Personas and sessions

No accounts. A persona switcher (Support Agent / Analyst) sets a signed cookie; the Worker maps persona → Postgres session variable and document ACL filter. A visible banner states the active persona and links to a short "what changed and why" explainer. Session state (message history, counters) lives in KV with a 2-hour TTL. History is replayed into each API call (stateless Workers), truncated to the last 6 turns.

## 7. Frontend

React + Vite + TypeScript on Cloudflare Pages (matches existing house stack; the public repo stays deliberately unpolished per the open/closed split — functional Tailwind, no design system). Core components: chat pane, tool-trace panel (collapsible per message: lane, SQL/chunks, timings), persona switcher, suggested-prompts strip covering the four demo beats: SQL question, doc question, cross-lane question, permission-difference question.

## 8. Abuse, cost, and safety controls

- **Turnstile** on session start; no session cookie, no API access.
- **Rate limits:** 10 messages/session, 3 sessions/IP/day (KV counters); Cloudflare WAF rate rule as backstop.
- **Budget guard:** KV daily token counter incremented per API call; hard daily ceiling (~£2/day ≈ £60/month worst case) after which the demo returns a polite "budget exhausted, come back tomorrow" — which is itself an honest cost-governance talking point.
- **Token caps:** max_tokens 1,024 on synthesis, 512 on routing; input truncation.
- **Prompt injection posture:** SQL lane is read-only + RLS + statement timeout at the database, so injected instructions cannot escalate; document chunks are wrapped as untrusted data in the synthesis prompt; output passes a light filter (no URLs, length cap). Accepted residual risk: a visitor coaxing an off-brand sentence — mitigated by tight system prompt scope and nightly reset.
- **Nightly reset (Cron Trigger):** reseed Neon from `seed.sql`, truncate KV sessions, rotate the session-signing key.
- **Secrets:** Anthropic key and Neon connection string as Worker secrets; never exposed to the client; no user-supplied keys.

## 9. Repository layout (public skeleton)

```
llm-brain-reference/
├── README.md            ← the argument, diagram, "production differences" section
├── worker/              ← Hono app: routes, tools, guards
│   └── src/{index,router,sql_lane,doc_lane,guards,personas}.ts
├── web/                 ← minimal Vite/React UI
├── seed/                ← seed.sql, corpus/*.md, ingest.ts (deploy-time)
├── infra/               ← wrangler.toml, neon setup SQL (roles, RLS policies)
└── LICENSE              ← Apache-2.0 (or AGPL if imitation-averse)
```

The RLS policy file (`infra/roles.sql`) is deliberately prominent — it is the single most quotable artifact for the governance argument. Private overlay repo (if/when): polished UI, analytics, lead capture, anything converging with Policy Scanner/Attestable.

## 10. Build plan

**Weekend 1 — lanes without UI.** Neon setup (schema, roles, RLS, seed); corpus written + ingested to Vectorize/FTS; Worker with routing + both lanes; verify end-to-end via curl for all four demo beats.

**Weekend 2 — UI + guards.** Chat UI, tool-trace panel, persona switcher; Turnstile, rate limits, budget guard; nightly reset cron; suggested prompts; deploy to Pages.

**Weekend 3 (optional polish).** README as essay, architecture diagram, cross-lane prompt tuning, "what production adds" documentation section, blog post announcing it.

## 11. Acceptance criteria

1. "Which region had the most churned customers last quarter?" → SQL lane, correct answer, SQL visible.
2. "What does our refund policy say about partial refunds?" → doc lane, chunks visible with sources.
3. "Are we meeting the response times promised in the support policy?" → both lanes in one turn, synthesized comparison.
4. Same customer-detail question as Support vs Analyst returns visibly different columns/rows, with Postgres (not the Worker) doing the filtering.
5. Message 11 in a session is refused politely; daily budget breach degrades gracefully.
6. Fresh clone + documented setup reaches a working local deployment in under an hour.
