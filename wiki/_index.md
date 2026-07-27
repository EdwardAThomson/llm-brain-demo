---
name: llm_brain_demo
desc: Shared record for the two-lane LLM brain demo; points at the canonical specs.
tags: []
sources: []
created: 2026-07-26T00:25:39Z
updated: 2026-07-26T22:44:56Z
---

# llm_brain_demo

[[adapter_seam|adapter_seam]]: The four adapter interfaces, what each implementation must guarantee, and the rules that keep the seam narrow.

[[build_and_run|build_and_run]]: How this repo is built and run — workspace layout, the commands, and what each one actually proves.

[[demo_data_contract|demo_data_contract]]: The figures the seeded database embodies, which the document corpus must quote verbatim for the cross-lane questions to work.

[[doc_retrieval_contract|doc_retrieval_contract]]: What the doc lane guarantees — the embedding model/width pairing, the two top-8 searches, RRF fusion with k=60, and the top-4 envelope any second profile must reproduce.

[[rls_contract|rls_contract]]: How persona permissions are enforced in Postgres — the schema split, the view ownership trick, and the per-request protocol the app must follow.

[[router_contract|router_contract]]: What the two-lane router guarantees about tool calls, the trace, injection posture and the spend cap — the parts any second profile must reproduce.

[[ui_trace_contract|ui_trace_contract]]: What the UI must render for the acceptance criteria to be demonstrable — the trace panel's evidence, the persona banner's single source, and the browser/server type boundary.

***

A reference demo of the argument that a company "LLM brain" is a router with
governed tools, not a single vector database: one chat interface over a
synthetic company, with a structured lane (text-to-SQL against a read-only
role) and a document lane (hybrid vector + keyword search), where Postgres —
not the application — enforces what each persona may see, including at the
chunk level.

## Where the canonical knowledge lives

This wiki deliberately holds no copy of the specification or the build state.
Those are tracked files in the repository root, and duplicating them here
would create a second version to drift:

- `core-spec.md` — what is being built. The portable core profile: everything
  local in Docker except calls to the Anthropic API. This is the main pattern.
- `core-plan.md` — the phase checklist and how far along the build is.
- `cf-hosted-spec.md` / `cf-hosted-plan.md` — the Cloudflare-hosted public
  demo profile, layered over the core's adapter seam. Not built by
  `core-plan.md`.
- `DEVLOG.md` — dated per-iteration narrative of what was done and why.
- `README.md` — currently a stub of the Phase 0 decisions; Phase 5 replaces it
  with the full argument.

## What belongs here

Findings that outlive the build and that a reader could not recover from the
specs: behaviour discovered by doing rather than by design. The expected first
source is the Phase 2 data layer — how pgvector retrieval and row-level
security actually interact, since chunk-level RLS over vector search is the
core profile's distinguishing claim and the part least settled by the spec.
