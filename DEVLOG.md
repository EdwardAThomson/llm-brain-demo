# Dev Log

## 2026-07-28

Tidied up the licensing boilerplate. The Apache-2.0 file shipped with its appendix placeholder still intact (`Copyright [yyyy] [name of copyright owner]`), so that line was filled in to name the copyright holder and year. The licence terms themselves were left untouched: only the template text at the foot of the file changed. The README's licence section was corrected to match, since it had claimed the file was shipped verbatim, which stops being accurate once the placeholder is completed.

**Decisions & notes:** NOTICE already carried the same copyright and was deliberately left unchanged.

## 2026-07-27

The whole demo landed on main as a single squashed commit: the working proof that a company "LLM brain" is a router with governed tools, not a single vector database. The build spans the full stack described in the core spec: a Hono server on Node routing questions to a SQL lane (text-to-SQL against read-only, RLS-governed Postgres roles) and a document lane (pgvector + tsvector hybrid search over a synthetic corpus, with chunk-level RLS), a React/Vite trace-panel UI that exhibits the governance mechanics on every answer, local ONNX embeddings so nothing but the Anthropic API leaves the machine, and Docker Compose infrastructure with seed data, roles, and schema. Testing came with it: unit tests across the router and both lanes, Playwright e2e suites (smoke, UI, and live acceptance), and shell-script checks for RLS and each lane. A wiki documents the contracts (router, RLS, doc retrieval, UI trace, adapter seam, demo data).

**Decisions & notes:** The application never filters results it was not allowed to fetch; Postgres refuses to hand them over, so governance lives one layer below anything a prompt can reach. Model IDs are pinned solely in `config/models.json`; code and prose refer only to the *router* and *synthesis* roles. The adapter seam (`VectorSearch`, `KeywordSearch`, `SessionStore`, `RateLimiter`) is the one abstraction allowed, kept for the Cloudflare-hosted profile. Pre-merge history was squashed, so main carries this work as one commit.

## 2026-07-25

Founded the project with the spec and build plan for the two-lane "LLM brain" reference demo. The day started with an initial spec and plan, then the plan was restructured into a loop-ready checklist (discrete checkbox items, per-phase verification criteria, and [HUMAN] tags marking steps that need the operator) so an agent can execute it autonomously. In the evening the architecture split in two: the original Cloudflare stack was renamed to a "CF-hosted profile" for the public demo, and a new portable core profile took over as the main pattern, local-first with Docker, one Postgres holding both lanes under row-level security, Hono on Node, and local embeddings.

**Decisions & notes:** The unprefixed spec/plan namespace is reserved for the portable core; Cloudflare is an alternative deployment profile layered over the core via the adapter seam. Key thesis sharpened in the core profile: Postgres enforces all permissions, even vector search results pass through RLS. Explicit non-goals: multi-tenancy, real connectors, memory, multi-agent orchestration.
