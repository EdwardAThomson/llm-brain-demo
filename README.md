# llm-brain-demo

**A company "LLM brain" is a router with governed tools, not a single vector
database.**

That is the whole argument, and this repository is its working proof. One chat
interface over a synthetic company, with two visibly separate lanes —
structured data via text-to-SQL, internal documents via hybrid search — and a
database that decides what each persona may see. The application does not
filter results it was not allowed to fetch; Postgres refuses to hand them over.

The usual pitch says: put every document in a vector store, ask it questions.
That answers document questions badly and structured questions not at all, and
it has no story for permissions beyond hoping the retrieval layer remembers to
apply them. The alternative is a router that picks a governed tool per
question, where the governance lives one layer below anything a prompt can
reach.

Everything runs locally in Docker except calls to the Anthropic API:
`git clone` → `docker compose up` → add an API key → a working demo on a
laptop, no cloud accounts.

## What you see when you run it

![The Beacon demo UI. The Analyst persona asks which region had the most churned customers last quarter; the answer opens a "Why this answer" trace showing the generated SQL, the single row Postgres returned (DACH, 18), and the token spend.](docs/beacon-ask.png)

Four question shapes, which are also the suggested prompts in the UI:

1. **"Which region had the most churned customers last quarter?"** — routes to
   the SQL lane. The generated SQL and the row count are on screen.
2. **"What does our refund policy say about partial refunds?"** — routes to the
   document lane. The retrieved chunks, their scores and their source documents
   are on screen.
3. **"Are we meeting the response times promised in the support policy?"** —
   routes to **both** lanes in one turn and synthesizes the comparison. This is
   the question a single vector store cannot answer: half the answer is a
   number in a table, the other half is a sentence in a policy.
4. **The same question asked as Support, then as Analyst** — returns visibly
   different data, and the trace panel shows that the difference was made in
   the database.

The trace panel is not a debug view bolted on afterwards. The governance
mechanics *are* the exhibit, so every answer shows which tool fired, what it
sent, and what came back.

## Architecture

```
Browser (React/Vite, served statically)
        │  HTTP (localhost)
        ▼
Node server (Hono) ── API layer, sessions, trace assembly
        │
        ├── Anthropic API (your key, env var)
        │     ├─ router model:    route + generate SQL / search query
        │     └─ synthesis model: final answer with citations
        │
        └── Postgres 16 (Docker, single container)
              ├─ SQL lane: read-only role per persona, RLS policies
              ├─ Doc lane: pgvector (embeddings) + tsvector (keyword FTS),
              │            chunk table under persona RLS
              └─ seed.sql + corpus ingested at container init

Embeddings: local ONNX model (bge family via fastembed) — no network call.
```

Model IDs are pinned in `config/models.json` and appear nowhere else, in code
or in prose — the two roles are called *router* and *synthesis* throughout.

**Both lanes live in one Postgres, and Postgres enforces every permission** —
even vector search results pass through row-level security. That is the sharp
version of the thesis, and it is what the core profile exists to demonstrate.

**The adapter seam** is the one abstraction the project allows itself. Router,
lanes, envelopes and trace logic are pure TypeScript with no runtime-specific
imports; infrastructure sits behind four narrow interfaces — `VectorSearch`,
`KeywordSearch`, `SessionStore`, `RateLimiter`. Hono runs on both Node and
Workers, so the HTTP layer is shared. No third target is planned.

## The governance, which is the point

`infra/roles.sql` is the most quotable file here. Read it before anything else.

- Base tables live in schema `core`. The query role has **no privilege on
  `core` at all** and reads persona views in `public`, which execute as their
  owner — so a masked column has no back door, not merely an inconvenient one.
- The persona is a **session variable**, set per request inside a
  `BEGIN READ ONLY` transaction with `SET LOCAL`, so it dies with the
  transaction rather than leaking across a pooled connection.
- Generated SQL runs as **one statement over the extended protocol**. This is
  load-bearing: `SET LOCAL ROLE` can be undone by `RESET ROLE`, so without
  single-statement enforcement a semicolon bypasses every other guarantee.
- Everything **fails closed**. An unset or unrecognised persona matches no
  policy and sees nothing.

What the persona difference actually looks like, stated precisely — because the
loose version is a claim the demo does not make. Ask both personas about
management-only material and the Analyst gets chunks carrying the `management`
ACL. Support does **not** get zero chunks: it gets whatever support-visible
documents match the query, because retrieval is still retrieval and RLS is not
a relevance filter. The guarantee is narrower and stronger than "nothing comes
back" — **no row whose ACL the persona does not hold is ever visible to that
persona's session**, and the filtering happens inside Postgres, so excluded
rows never reach the application at all.

Prompt injection is handled at the same layer: read-only role, RLS, and a
statement timeout in the database, with retrieved chunks wrapped as untrusted
data in the synthesis prompt. A successful injection still cannot read what the
role cannot read.

## Running it

`docker compose -f infra/docker-compose.yml up`, with an `ANTHROPIC_API_KEY` in
a `.env` file at the repo root, serves the demo on <http://localhost:8080>
(`APP_PORT=9090 docker compose …` to move it). The compose stack is three parts:
Postgres, the Node app that also serves the built web UI, and a one-shot
`ingest` job that chunks `corpus/`, embeds locally and exits.

`SETUP.md` is the step-by-step version — prerequisites, what a good first run
looks like, and a troubleshooting section built from the failures this build
actually hit.

`scripts/acceptance.sh` walks the criteria above against a running stack.
`npm run test` covers the units, `npm run test:e2e` the UI against stubbed
lanes, and `npm run test:e2e:live` the same flows against real models — that
last one spends real money on your key.

## The two profiles

Both build the same product and differ only in where the infrastructure lives.
They meet at the adapter seam.

| | **core** | **cf-hosted** |
| --- | --- | --- |
| Role | The main pattern | The public demo |
| Status | **Built — this repository** | Specified, not built |
| Specs | `core-spec.md` / `core-plan.md` | `cf-hosted-spec.md` / `cf-hosted-plan.md` |
| Runtime | Docker on your machine | Cloudflare Workers + Pages |
| SQL lane | Postgres 16 in a container | Neon serverless Postgres |
| Doc lane | pgvector + tsvector, one database | Vectorize + D1 FTS5 |
| Chunk RLS | Yes — in the database | No — SQL lane only; the doc lane leaves Postgres |
| Needs accounts | None beyond an Anthropic key | Cloudflare, Neon |

The core profile is the main pattern because it is the one a client can run
unsupervised, and because putting both lanes in one Postgres is what makes the
governance claim demonstrable rather than asserted.

## What production adds

This is a demo, and the gap between it and a deployment is itself the
consulting conversation. What a real system needs that this deliberately does
not have:

- **A real identity provider.** The persona switcher is a signed cookie with
  two hardcoded values. Production maps SSO groups to database roles — the
  enforcement mechanism below it does not change, which is the argument for
  building it this way.
- **Audit logging.** Who asked what, which lane fired, which rows were
  returned, retained and queryable. The trace panel already assembles the data;
  production persists it.
- **Egress controls.** Here the only outbound call is to the Anthropic API.
  A regulated deployment pins that egress, and may want the synthesis model
  inside its own perimeter.
- **Monitoring and cost accounting.** `MAX_SESSION_SPEND` is a courtesy cap on
  one key, not a budget system.
- **Abuse armor, if it faces the public internet.** The local profile omits
  Turnstile, IP rate limits, a daily budget guard and a nightly reset **by
  design**, because nothing is exposed. The hosted profile specifies all four;
  that is most of what the cf-hosted profile is for.

What the demo does keep: token caps per role, the injection posture above,
secrets via environment variable only — the key never reaches the browser — and
a spend cap that halts a session politely.

Explicit non-goals, so the scope is legible: multi-tenancy, real connectors,
conversational memory, multi-agent orchestration, real data. One synthetic
company, two lanes, two personas.

## Public/private boundary

**The public repository is the skeleton UI only.** Anything beyond that
skeleton — client-specific material, the substantive prompt engineering, and
any commercial work built on this pattern — lives in a **private overlay
repository** layered on top. Contributions and forks should assume the public
repo is a starting point, not the whole system.

## Authorship and contact

Built by Edward Thomson as a reference implementation and a consulting
artifact. Questions, corrections and engagement enquiries via the issue tracker
at <https://github.com/EdwardAThomson/llm-brain-demo>.

## License

Apache-2.0 — the full text is in `LICENSE`, with the copyright line in its
appendix filled in. Copyright and attribution are also in `NOTICE`.
