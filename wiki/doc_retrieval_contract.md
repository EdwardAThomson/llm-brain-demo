---
name: doc_retrieval_contract
desc: What the doc lane guarantees — the embedding model/width pairing, the two top-8 searches, RRF fusion with k=60, and the top-4 envelope any second profile must reproduce.
created: 2026-07-26T20:45:00Z
updated: 2026-07-26T20:45:00Z
---

# doc_retrieval_contract

The doc lane turns a question into two searches and hands synthesis exactly four
chunks. Everything below is a fixed property of the lane, not an implementation
detail: a second hosting profile (a Cloudflare-backed one, say) that changes any
of it produces different answers from the same corpus, which is the failure this
page exists to prevent. Implementation: `app/src/doc_lane.ts`,
`app/src/embedder.ts`, `app/src/adapters/`.

## The flow

    embed query -> pgvector top-8 (cosine `<=>`) -> tsvector top-8 (`ts_rank`)
                -> reciprocal rank fusion -> top-4 -> synthesis

The lane stops at the envelope. Synthesis and citation belong to the router, not
here — see `router_contract`. The seam the two searches arrive through is
`adapter_seam` (`VectorSearch`, `KeywordSearch`); lanes import the barrel and
never reach into an implementation directly.

## Constants and where each one lives

| Constant | Value | Home | Why there |
| --- | --- | --- | --- |
| `RETRIEVAL_TOP_K` | 8 | adapter seam | each adapter's own business |
| `FUSED_TOP_N` | 4 | doc lane | a property of the fusion, above the seam |
| `RRF_K` | 60 | doc lane | damping, from Cormack et al. (2009) |
| `EMBED_MODEL` | `bge-small-en-v1.5` | embedder | must match ingestion |

## Fusion uses ranks, never scores

Fused score is `Σ 1/(k + rank)` over the lanes a chunk appeared in. With `k = 60`
the gap between rank 1 and rank 2 (1/61 vs 1/62) is small next to the gain from
appearing in *both* lanes at all — a chunk both lanes rank modestly outranks a
chunk one lane loves and the other has never heard of. That is the point of
fusing rather than concatenating. Lowering `k` sharpens within-lane ordering and,
at the limit, degenerates to "whatever the better lane said first".

The native scores are deliberately unused. Cosine distance (lower is nearer) and
`ts_rank` (higher is better) are incomparable units pointing in opposite
directions; any formula touching both invents a conversion nobody can defend.
Ranks are ordinal and safe. Each `FusedChunk` still carries its per-lane rank and
native score for display, so the UI can show *why* a chunk placed where it did
without the fusion depending on those numbers.

## The embedding model is a schema commitment

The same local ONNX model embeds the corpus offline and the query at request
time. A query embedded by a different model does **not** error — it silently
returns plausible nonsense, which is the worst available failure mode. So the
model and the column width move together or not at all: `EMBED_MODEL` and
`EMBED_DIM` are paired in `app/src/embedder.ts`, the embedder throws when a
produced vector's width disagrees with `core.chunks.embedding vector(N)`, and
changing the model is a schema migration. bge models are trained with an
asymmetric query prefix, so queries go through the query-side call, not the
document-side one.

Keyword rank is not raw `ts_rank` over the body alone: `core.chunks.tsv` is a
stored generated column weighting title `A`, section `B` and content `C`, so a
term in a heading outranks the same term buried in prose. Changing those weights
changes retrieval without touching a line of lane code — treat them as part of
this contract, not as schema trivia.

## What the persona does and does not do

The lane never filters chunks itself. Row visibility is the database's decision
under RLS for the session's persona — see `rls_contract`. Two personas asking the
same question can therefore get different top-4 sets from identical code, and
that is the intended demonstration.

Both adapters read the `public.chunks` **view**, never `core.chunks` directly.
That is what puts the RLS predicate in the path, so a new query written against
the base table would silently bypass the persona boundary. Any added retrieval
path goes through the view.
