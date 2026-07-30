# Two-Lane "LLM Brain" Reference Demo — Core Specification

**Status:** Draft v0.1 · **Profile:** portable core (local-first)

This is the **main pattern**: a self-contained, infrastructure-agnostic build
that a client can run on their own machine with Docker and one API key. The
Cloudflare-hosted public demo (`cf-hosted-spec.md`) is an alternative
deployment profile layered over this core via adapters.

## 1. Purpose and thesis

A demonstration of the argument that a company "LLM brain" is a **router with
governed tools**, not a single vector database. One chat interface over a
synthetic SME, with two visibly separate lanes:

- **Structured lane** — customer/transactional data queried via text-to-SQL
  against a read-only database role, with row-level security per user role.
- **Document lane** — internal policies, handbook, and meeting notes retrieved
  via hybrid search (vector + keyword), **also governed by the database**:
  chunk-level RLS filters what each persona can retrieve.

The differentiator is transparency: every answer shows which tool fired, the
generated SQL or retrieved chunks, and how the viewer's role changed what was
accessible. The governance mechanics *are* the exhibit. The core profile
sharpens the thesis beyond the hosted one: **both lanes live in one Postgres,
and Postgres enforces every permission** — even vector search results pass
through RLS.

The client-experience claim is part of the product: `git clone`,
`docker compose up`, add an Anthropic API key, working demo on a laptop in
under an hour, no cloud accounts.

Non-goals: multi-tenancy, real connectors, memory, multi-agent orchestration,
real data. One synthetic company, two lanes, two personas.

## 2. Architecture overview

```
Browser (React/Vite, served statically)
        │  HTTP (localhost)
        ▼
Node server (Hono) ── API layer, sessions, trace assembly
        │
        ├── Anthropic API (client's key, env var)
        │     ├─ Haiku: route + generate SQL / search query
        │     └─ Sonnet: synthesize final answer with citations
        │
        └── Postgres 16 (Docker, single container)
              ├─ SQL lane: read-only role per persona, RLS policies
              ├─ Doc lane: pgvector (embeddings) + tsvector (keyword FTS),
              │            chunk table under persona RLS
              └─ seed.sql + corpus ingested at container init

Embeddings: local ONNX model (bge-small/base via fastembed) — no network call.
```

Everything except the Anthropic API runs locally. `docker compose up` starts
Postgres (with init scripts) and the app; the web build is served by the same
Node process.

**Adapter seam (the one abstraction this project is allowed):** the router,
lanes, envelopes, and trace logic are pure TypeScript with no runtime-specific
imports. Infrastructure sits behind four narrow interfaces — `VectorSearch`,
`KeywordSearch`, `SessionStore`, `RateLimiter` — each with exactly two
implementations: core (pgvector, tsvector, in-memory, no-op) and Cloudflare
(Vectorize, D1 FTS5, KV, KV counters). Hono runs on both Node and Workers, so
the HTTP layer is shared. No third target is planned; no speculative
generality.

## 3. The SQL lane

Identical to the hosted profile — this is the portable centrepiece:

- `demo_readonly` role: `SELECT` only, no DDL, `statement_timeout = 3s`,
  `default_transaction_read_only = on`.
- **Row-level security** keyed on a session variable
  (`SET app.persona = 'support' | 'analyst'`) — the same query returns
  different rows per persona, enforced by Postgres, not the app.
- Column restriction via persona-specific views or `GRANT SELECT (col, …)`
  (support sees contact details but not `lifetime_value`; analyst sees revenue
  but masked emails).

Schema (synthetic SME, ~30 staff, ~500 customers): `customers`, `orders`,
`tickets`, `staff` per the hosted spec §3.2. Seed data generated **offline**
with Faker, committed as `seed.sql` for determinism.

Query flow: Haiku gets question + schema DDL (with column comments) + persona,
emits SQL via constrained tool call; server sets the persona variable and
executes as `demo_readonly`; one bounded retry on Postgres error; Sonnet
synthesizes. UI shows routed lane, generated SQL, row count, and a
"run as other persona" toggle.

## 4. The document lane

Corpus: 15–25 hand-written fake documents (handbook, refund policy, security
policy, product FAQ, meeting notes, incident postmortem), internally
consistent with the SQL data (same product names, SLAs, policies).

Ingestion (init-time script, not runtime): chunk ~400–600 tokens
heading-aware; embed locally via ONNX (bge family); insert into a `chunks`
table with `embedding vector`, `tsv tsvector`, and metadata
`{doc_id, title, section, acl}`.

**Chunk-level RLS** — the core profile's upgrade over the hosted one: the
`chunks` table carries persona policies (e.g. a management-only compensation
policy is invisible to the support persona *at the database layer*). Retrieval
cannot leak what the role cannot see, because the row never leaves Postgres.

Retrieval: embed query → pgvector top-8 (`<=>` cosine) → tsvector top-8 →
reciprocal-rank-fusion merge → top-4 to Sonnet. UI displays chunks with
scores and source documents, mirroring the SQL lane's transparency.

## 5. Routing

Single Anthropic tool-use call (Haiku) with three tools: `query_database(sql)`,
`search_documents(query)`, `answer_directly(reason)`. Max 3 tool calls per
user message, so cross-lane questions ("are our ticket SLAs consistent with
what the support policy promises?") hit both lanes — the money demo, and a
suggested prompt. Sonnet synthesizes with inline attributions. Model IDs live
in `config/models.json`, never in code.

## 6. Personas and sessions

No real accounts. Two employees stand in for two database roles: John Carter
(Support Agent) and Bob Ellis (Revenue Analyst), each mapping to a Postgres role
via `app.persona`. The server sets a signed cookie and the session variable that
governs both lanes. Identity is presented as an **account switcher**, framed
explicitly as a demo-mode "view as" control in a top banner, not a user-facing
permission picker: in production a person signs in once via SSO and is only ever
themselves, and the switcher exists so one evaluator can sit in both seats and
watch the same question return different data. The active persona's "what
changed and why" explainer is surfaced in the switcher. Switching starts a fresh
session, which keeps §4's cross-persona leak out of the replayed prompt too.
Session state is in-memory behind `SessionStore` (2-hour TTL, last 6 turns
replayed); a restart clearing sessions is acceptable locally.

## 7. Frontend

React + Vite + TypeScript, built statically and served by the Node process. A
deliberate, clean enterprise-assistant UI ("Beacon", in a fictional "Northwind"
workspace), theme-aware for light and dark, because the demo is a client-facing
artifact. The shell: a sidebar (Ask, Sources, How it works; Activity and
Settings stubbed), a calm Ask page whose starter prompts cover the four demo
beats (SQL, document, cross-lane, permission-difference), and a collapsible
"Why this answer" trace (lane badges, SQL and chunks with sources and per-lane
scores, spend). The governance mechanics are still the exhibit; the trace
carries them, presented as an explainability reveal rather than a debug dump.

Two treatments keep the product surface honest about permissions without
breaking immersion:

- A role-restricted result (for example a 0-row SQL turn for Support) is shown
  as a calm, product-authentic "limited by your role" state, not a bare empty
  result. The wording comes from the synthesis answer; the proof (which lane
  ran, "0 rows returned to role support_ro") stays in the trace.
- Guidance on seeing the same question as another role lives in a **demo
  coachmark** that points at the switcher, never in the product's own refusal
  message: a real product does not coach a user on how to bypass a security
  boundary.

Styling is a hand-written CSS design system (no UI framework, no CDN fonts).
This supersedes the earlier "functional Tailwind, no design system" note.

## 8. Cost and safety posture

The local profile faces no public internet, so hosted-demo armor (Turnstile,
IP rate limits, daily budget guard, nightly reset) is **omitted by design** —
the README notes each as "what exposing this publicly adds" (see the hosted
profile), which is itself consulting material. Retained:

- **Token caps:** max_tokens 1,024 synthesis / 512 routing; input truncation.
- **Prompt injection posture:** read-only role + RLS + statement timeout at
  the database; document chunks wrapped as untrusted data in the synthesis
  prompt.
- **Secrets:** `ANTHROPIC_API_KEY` via env var / `.env` (gitignored); never
  reaches the browser. A `MAX_SESSION_SPEND` env var (default ~$1) halts the
  session politely as a courtesy cap on the client's key.

## 9. Repository layout

```
llm-brain-demo/
├── README.md            ← the argument, diagram, profiles, production notes
├── core-spec.md / core-plan.md / cf-hosted-spec.md / cf-hosted-plan.md
├── app/                 ← Hono app: routes, router, lanes, guards, personas
│   └── src/{index,router,sql_lane,doc_lane,personas,adapters/}.ts
├── web/                 ← Beacon UI (React/Vite): shell, account switcher, trace
├── infra/               ← docker-compose.yml, postgres init: roles.sql,
│                          schema.sql, seed.sql, chunks RLS
├── corpus/              ← the hand-written documents
├── scripts/             ← seed.py (offline Faker), ingest.ts, acceptance.sh
├── config/models.json   ← pinned model IDs
└── LICENSE              ← Apache-2.0
```

`infra/roles.sql` stays deliberately prominent — the single most quotable
artifact for the governance argument, now covering both lanes.

## 10. Acceptance criteria

1. "Which region had the most churned customers last quarter?" → SQL lane,
   correct answer, SQL visible.
2. "What does our refund policy say about partial refunds?" → doc lane,
   chunks visible with sources.
3. "Are we meeting the response times promised in the support policy?" → both
   lanes in one turn, synthesized comparison.
4. The same customer-detail question as Support vs Analyst returns visibly
   different columns/rows, with Postgres (not the app) doing the filtering.
5. A doc-lane query for the management-only policy returns chunks as Analyst
   and nothing as Support — chunk-level RLS demonstrated in the trace panel.
6. Fresh clone + `docker compose up` + API key reaches a working local demo
   in under an hour, verified by `scripts/acceptance.sh` covering 1–5.
