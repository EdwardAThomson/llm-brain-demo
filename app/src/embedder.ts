// Query embedding: the runtime half of the model that ingestion used offline.
//
// Core spec §4 puts a local ONNX model (bge family) on both ends of dense
// retrieval -- `scripts/ingest.ts` embeds the corpus at init time, and this
// module embeds the user's query at request time. They must be the SAME model.
// A query embedded by a different model than the corpus does not error, does
// not warn, and does not return nothing: it returns the wrong eight chunks,
// ranked confidently. That failure is invisible to every test that only checks
// shapes, which is why the constants below are pinned and a unit test asserts
// they still match the ingest script's.
//
// This deliberately does NOT live in `app/src/adapters/`. The seam's own
// commentary explains why `VectorSearch.search` takes a `number[]` rather than
// a query string: embedding is a separate concern from search, and the ONNX
// runtime -- the heaviest dependency in the project -- stays out of the seam.

/**
 * The embedding model and its width.
 *
 * Both are pinned to `scripts/ingest.ts`'s values, and the width is pinned in
 * turn to `core.chunks.embedding vector(384)` in `infra/schema.sql`. The three
 * move together or not at all: a model change is a schema migration and a
 * re-ingest, never an edit to one of these lines.
 */
export const EMBED_MODEL = 'bge-small-en-v1.5';
export const EMBED_DIM = 384;

/**
 * Turns a query string into a vector the `VectorSearch` seam can consume.
 *
 * An interface rather than a bare function so the doc lane can be exercised
 * without loading the ONNX runtime. Note what that buys and what it does not:
 * a stubbed embedder proves the lane's plumbing and nothing about retrieval
 * quality, so the live check uses the real one.
 */
export interface QueryEmbedder {
    embed(query: string): Promise<number[]>;
}

/**
 * fastembed-backed `QueryEmbedder`, running bge-small-en-v1.5 locally via ONNX.
 *
 * The model is loaded once on first use and reused. Initialisation reads ~130MB
 * of weights from disk (downloading them if the cache is cold), so doing it per
 * request would put a multi-second stall on the first query of every turn --
 * and doing it eagerly in a constructor would put that stall on server startup,
 * where a health check is waiting.
 */
export class FastEmbedQueryEmbedder implements QueryEmbedder {
    // The in-flight promise, not the resolved model: two concurrent first
    // requests must await one initialisation, not race two of them. Storing
    // the promise makes that automatic.
    private embedder: Promise<FlagEmbedderLike> | null = null;

    constructor(private readonly cacheDir: string = process.env['FASTEMBED_CACHE_DIR'] ?? './.fastembed_cache') {}

    async embed(query: string): Promise<number[]> {
        const embedder = await (this.embedder ??= this.init());

        // `queryEmbed` rather than `embed`: bge models are trained with an
        // asymmetric objective, where queries get a retrieval instruction
        // prefix that passages do not. fastembed applies it here and omitted it
        // during ingestion, which is correct for both -- using the passage path
        // for a query silently costs recall.
        const vector = Array.from(await embedder.queryEmbed(query));

        if (vector.length !== EMBED_DIM) {
            throw new Error(
                `embedding width ${vector.length}, but core.chunks.embedding is vector(${EMBED_DIM}) -- model and schema have drifted`,
            );
        }
        return vector;
    }

    private async init(): Promise<FlagEmbedderLike> {
        // Imported lazily so importing this module -- which the router and the
        // doc lane both do -- does not drag the ONNX runtime into a process
        // that may never embed anything.
        const { FlagEmbedding, EmbeddingModel } = await import('fastembed');
        return (await FlagEmbedding.init({
            model: EmbeddingModel.BGESmallENV15,
            cacheDir: this.cacheDir,
        })) as unknown as FlagEmbedderLike;
    }
}

/**
 * The one method this module uses from fastembed's model object.
 *
 * Declared locally so the lazy `import()` above does not force a type-level
 * dependency on the package at every call site.
 */
interface FlagEmbedderLike {
    queryEmbed(query: string): Promise<number[] | Float32Array>;
}
