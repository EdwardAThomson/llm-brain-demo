---
name: adapter_seam
desc: The four adapter interfaces, what each implementation must guarantee, and the rules that keep the seam narrow.
created: 2026-07-26T13:06:48Z
updated: 2026-07-26T13:06:48Z
---

# adapter_seam

`app/src/adapters/` holds the only abstraction core spec §2 permits: four
narrow interfaces, each with exactly **two** implementations — core (pgvector,
tsvector, in-memory, no-op) and Cloudflare (Vectorize, D1 FTS5, KV, KV
counters). Above the seam, the router, lanes, envelopes and trace logic are
pure TypeScript with no runtime-specific imports. Hono runs on both targets, so
the HTTP layer is shared.

Anyone writing the second set of implementations should read this page first;
the source files carry the same reasoning in comments.

## The rule that is easy to break

**Neither search interface takes a persona, role, or ACL argument, and neither
one ever may.**

Core spec §4 puts chunk-level RLS in Postgres so that "retrieval cannot leak
what the role cannot see, because the row never leaves Postgres". The persona
reaches the query through the database session variable, never through a
parameter. An adapter that *can* be asked to filter by ACL is an adapter that
can be asked not to — and the moment filtering becomes an argument, the
governance has moved from the database into application code that a bug can
skip. This is the demo's central claim, so the type signature enforces it
rather than a convention.

The `acl` field still travels on each returned chunk. It is for display and
trace only. If a caller ever compares it against a persona to decide what to
show, something has already gone wrong upstream.

A Cloudflare implementation has to solve this differently — Vectorize has no
RLS — and that gap is a real finding for the hosted profile, not a licence to
widen this interface.

## What each interface guarantees

- **`VectorSearch.search(embedding, limit)`** — dense retrieval, nearest
  first. Takes an already-computed embedding rather than a query string:
  embedding is a separate concern (a local ONNX model on the core profile),
  both implementations want a vector anyway, and this keeps the heaviest
  dependency in the project out of the search seam.
- **`KeywordSearch.search(query, limit)`** — lexical retrieval, best first.
  Takes the raw string, because each implementation's text-search syntax
  (`plainto_tsquery` vs FTS5 `MATCH`) differs enough that normalising above
  the seam would be the speculative generality §2 forbids.
- **`SessionStore`** — `read` returns at most the last `SESSION_TURN_WINDOW`
  turns, oldest first, and an empty array for a session that is unknown *or*
  expired; callers cannot distinguish the two and have no reason to. `append`
  records a turn and refreshes the TTL. Persona is deliberately **not** stored
  here — it rides a signed cookie, and a second mutable copy could disagree
  with the cookie about who the caller is.
- **`RateLimiter.check(key)`** — returns `{allowed, remaining}`. `remaining:
  null` means no limit is enforced at all and is **not** the same as `0`,
  which would read as "exhausted" to a UI or a `RateLimit-Remaining` header.

Scores are lane-relative and **not comparable across lanes** — cosine distance
and text rank are different units. Reciprocal-rank fusion consumes `rank`,
which is why it is an explicit field rather than recovered from array position
by a caller that may have re-sorted. Fusion itself lives in the doc lane, above
the seam, so the top-4 constant does not belong in the adapter layer; the
per-lane top-8 does.

All methods are async, including the ones whose core implementation needs no
I/O. The Cloudflare side is KV and genuinely does, and a sync interface would
force the hosted profile to lie.

## Conventions worth copying

- The shared types module imports **nothing at all**. That is the mechanical
  floor under "no runtime-specific imports": no database client and no Workers
  binding can leak upward through a shared type.
- Chunk metadata keeps the spec's snake_case (`doc_id`, `title`, `section`,
  `acl`) so a database row maps across without a translation layer.
- There is no factory, registry, or environment-driven implementation picker.
  With two known profiles the choice is made once at composition, by the entry
  point that already knows which runtime it is.
- An adapter whose correct behaviour is "do nothing" is implemented, not
  stubbed. The no-op rate limiter is finished code, because §8 omits local
  rate limiting by design; making it throw would misreport a decision as a
  gap.
- Stubs for genuinely unbuilt infrastructure throw **synchronously** rather
  than returning a rejected promise, so a caller that wires them up early
  cannot quietly degrade to "no results" via a `.catch()`. Real
  implementations must reject rather than throw.

## What implementing the two search adapters settled

Both retrieval adapters take a `PersonaSession` as a **constructor argument**.
That is the chunk-level RLS guarantee expressed as a type: an adapter built this
way cannot open a connection, cannot choose a role, and cannot see a row the
persona may not. It is deliberately not a parameter on `search` — a per-call
persona would be a per-call decision about visibility, made in the application,
which is the arrangement this profile exists to argue against. Both lanes of one
retrieval get the *same* session, so the two halves of an answer cannot be
assembled from two different privilege states.

Neither query carries a `WHERE acl` clause, and neither ever should. A unit test
asserts their SQL text stays free of one, because such a filter would pass every
behavioural test in the suite while silently relocating the governance.

Fusion consumes `ScoredChunk.rank` and never `score`. Cosine distance from
pgvector's `<=>` (lower is nearer) and `ts_rank` (higher is better) are
incomparable units pointing in opposite directions, so any formula touching both
would invent a conversion nobody can justify. Ranks are ordinal and safe — which
is why `rank` is a field on the type rather than something a caller recovers
from array position, since a caller that re-sorts would destroy it. Reciprocal
rank fusion (`Σ 1/(k + rank)`, k = 60) then has the property that motivates
hybrid retrieval at all: a chunk both lanes rank modestly beats a chunk one lane
loves and the other has never heard of.

Both lanes' native scores survive into the fused result rather than being
normalised away, because core spec §4 requires the UI to show them, and because
the question a trace panel is actually asked — "why is this chunk here?" —
is answered by "both lanes found it" or "only keyword search did, and it has the
exact figure you typed".

Embedding stays **outside** this seam. `VectorSearch.search` takes a `number[]`,
so the ONNX runtime never becomes a dependency of the search interface; the
query embedder lives in `app/src/embedder.ts`. The pin that matters there is
that its model and width match the ones ingestion used — a query embedded by a
different model than the corpus returns the wrong chunks, ranked confidently,
with no error anywhere. `scripts/doc_lane_check.ts` asserts the two agree.
