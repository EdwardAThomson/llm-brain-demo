# Later

Deferred ideas. **Nothing enters the build unless it is traceable to a section
of `core-spec.md`** — anything else is recorded here instead, with the section
it would have needed. Scope creep is this project's named failure mode;
`core-plan.md` makes this file the designated place for it.

Adding an entry is not a commitment to build it.

## Entries

### Align `tsconfig.scripts.json` strictness with the app and test configs

`tsconfig.scripts.json` omits `noUncheckedIndexedAccess`, which both
`app/tsconfig.json` and `tsconfig.test.json` set. So `scripts/` is typechecked,
but under weaker rules than the code it drives — and the gap is invisible until
something imports across the boundary. It surfaced when a unit test imported
`scripts/ingest.ts` to pin the embedding model against the one ingestion uses:
the import dragged that file under the stricter config and produced 11 errors
that had nothing to do with the test.

The pin now lives in `scripts/doc_lane_check.ts` instead, where both sides are
typechecked under the same config, so the coupling is still guarded. What is
deferred is only making the configs agree.

Not done now because it is 11 unrelated fixes in a file the current checklist
item does not touch, and loosening the test config to paper over it would have
been strictly worse. The section it would need: `core-spec.md` has no build or
tooling section, same gap the entry below names.

### Promote the SQL parse-tree checkers into committed `scripts/`

Every SQL file in `infra/` has been verified by a `libpg-query` harness that
parses it with the real PostgreSQL grammar and asserts over the parse tree —
column sets, CHECK values, foreign keys, cross-file references between
`roles.sql` and `schema.sql`, and the seed's sanity targets. Those checkers
currently live in this node's throwaway scratch directory, so they run once and
vanish; a contributor who edits `schema.sql` gets no signal at all.

Making them a committed, runnable part of the repo would be genuinely useful,
and it is **not in the plan**. `core-plan.md` names exactly one verification
artifact for phase 2, `scripts/rls_check.sh`, and that one is psql-based —
it proves persona filtering against a live server, which is a different and
stronger claim than a parse can make. Building a second, static verification
suite would be inventing a deliverable the spec never asked for, on a project
whose named failure mode is scope creep.

The section it would need: `core-spec.md` has no testing or CI section at all.
If one is ever added, this belongs to it. Worth reconsidering only if the
project acquires CI, since a static checker with nothing running it is
decoration.

## Degrade the doc lane to keyword-only when the embedder fails

The acceptance run caught the app container unable to write its fastembed cache
(fixed). What the failure exposed as a *design* question is separate and stays
out of the build: when the query embedder throws, the doc lane returns nothing
at all — the error aborts the lane before the tsvector search, which needs no
embedding and would have found the refund policy perfectly well. Vector 0,
keyword 0, fused 0, from a database holding 42 healthy chunks with a populated
`tsv` column.

A lane that fell back to keyword-only, flagged the degradation in the trace,
and kept answering with real sources would be strictly more robust. It is
tempting and it is **not in the plan**. `core-spec.md` §4 specifies the doc
lane as vector top-8 plus keyword top-8 fused by RRF into top-4 — one shape,
not a graceful-degradation ladder — and the demo's honesty property is better
served by a lane that visibly returns nothing than by one that silently returns
less than it promises. The failure was loud in the trace, which is what let it
be found and fixed in a single iteration.

Worth reconsidering only if §4 ever grows a resilience clause, or if the demo
is expected to run somewhere the local model may genuinely be unavailable —
the Cloudflare-hosted profile is the obvious candidate, since its embedding
step would be a network call rather than a local ONNX model.
