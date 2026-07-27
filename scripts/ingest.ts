/**
 * Corpus ingestion -- core spec §6 ("chunk ~400-600 tokens heading-aware; embed
 * locally via ONNX (bge family); insert into a `chunks` table").
 *
 * Init-time, not runtime: this runs once when the stack comes up (core spec
 * line 52, "seed.sql + corpus ingested at container init") and never inside a
 * request. It reads every `*.md` in `corpus/` except the README, splits on `##`
 * headings, PACKS consecutive sections up to a token ceiling, embeds each chunk
 * with bge-small-en-v1.5 running locally, and writes `core.chunks`.
 *
 * Three things about this file are load-bearing and easy to undo by accident.
 *
 * 1. THE EMBEDDER'S LIMIT BINDS TIGHTER THAN THE PLAN'S WINDOW. bge-small has a
 *    512-token maximum sequence and truncates anything past it *silently* -- no
 *    error, no warning. A chunk packed to the top of a "~400-600" window would
 *    keep its full text in `content` while its tail contributed nothing to the
 *    vector, so retrieval could not find the chunk's own last paragraph and
 *    nothing anywhere would say so. The ceiling below is therefore set under
 *    512, not at 600.
 *
 * 2. `tsv` IS NEVER NAMED IN THE INSERT. It is a GENERATED ALWAYS column in
 *    infra/schema.sql; naming it is an error. "Insert with tsvector" means the
 *    tsvector gets populated, which it does, by the database.
 *
 * 3. IDS ARE DETERMINISTIC. `core.chunks.id` has no identity clause precisely
 *    so that whatever inserts owns the numbering: files in sorted order,
 *    sections in document order, ids from 1. Re-running must reproduce the same
 *    ids, or a citation in a screenshot stops meaning anything.
 */

import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CORPUS_DIR = resolve(HERE, '..', 'corpus');

/**
 * The embedding model, and the width it produces. The width is not a free
 * choice: `core.chunks.embedding` is `vector(384)`, so the model and the DDL
 * move together or inserts fail.
 */
export const EMBED_MODEL = 'bge-small-en-v1.5';
export const EMBED_DIM = 384;

/**
 * Token accounting.
 *
 * `estimateTokens` is a word-count heuristic, not a tokenizer. It is used for
 * *packing decisions* only, which is why the ceiling carries a margin: the real
 * bge tokenizer produces more tokens than this estimate on text dense in
 * punctuation, code, or long words, and the cost of underestimating is silent
 * truncation (see the header). 460 estimated tokens leaves ~10% of headroom
 * below the model's 512 before anything is lost.
 *
 * MAX_TOKENS is the hard ceiling a chunk may not exceed. TARGET_TOKENS is where
 * packing stops adding sections when it can -- inside the spec's 400-600 window
 * and below the ceiling.
 */
export const MAX_TOKENS = 460;
export const TARGET_TOKENS = 420;

export const estimateTokens = (s: string): number =>
    Math.round(s.split(/\s+/).filter(Boolean).length * 1.35);

export interface DocumentFrontMatter {
    doc_id: string;
    title: string;
    acl: 'public' | 'management';
}

export interface Chunk extends DocumentFrontMatter {
    id: number;
    /** The heading this chunk starts at; NULL for a document preamble. */
    section: string | null;
    content: string;
}

interface Section {
    heading: string | null;
    text: string;
}

/**
 * Parse the three-key front matter contract stated in `corpus/README.md`.
 *
 * Deliberately not a YAML library: the contract is exactly three scalar keys,
 * and a parser that accepts more would let a document carry fields nothing
 * reads. `acl`'s allowed values are the CHECK constraint on `core.chunks.acl` --
 * a fourth value must fail here rather than at insert time, and either way it
 * must never become a silently invisible chunk.
 */
export function parseFrontMatter(raw: string, file: string): { front: DocumentFrontMatter; body: string } {
    const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
    if (!m) throw new Error(`${file}: no YAML front matter`);
    const fields = new Map<string, string>();
    for (const line of m[1].split('\n')) {
        const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
        if (!kv) throw new Error(`${file}: unparseable front-matter line: ${line}`);
        fields.set(kv[1], kv[2].replace(/^["']|["']$/g, '').trim());
    }
    const keys = [...fields.keys()].sort().join(',');
    if (keys !== 'acl,doc_id,title') {
        throw new Error(`${file}: front matter must carry exactly doc_id, title, acl -- got ${keys}`);
    }
    const acl = fields.get('acl')!;
    if (acl !== 'public' && acl !== 'management') {
        throw new Error(`${file}: acl must be public or management, got "${acl}"`);
    }
    const doc_id = fields.get('doc_id')!;
    const stem = file.replace(/\.md$/, '');
    if (doc_id !== stem) {
        throw new Error(`${file}: doc_id "${doc_id}" must equal the filename stem "${stem}"`);
    }
    return { front: { doc_id, title: fields.get('title')!, acl }, body: raw.slice(m[0].length) };
}

/**
 * Split a document body on `##` headings. Text before the first heading is the
 * preamble and carries a null heading, which becomes a NULL `section`.
 */
export function splitSections(body: string): Section[] {
    const out: Section[] = [];
    const lines = body.split('\n');
    let heading: string | null = null;
    let buf: string[] = [];
    const flush = () => {
        const text = buf.join('\n').trim();
        if (text) out.push({ heading, text });
        buf = [];
    };
    for (const line of lines) {
        const h = /^## +(.*)$/.exec(line);
        if (h) {
            flush();
            heading = h[1].trim();
        } else {
            buf.push(line);
        }
    }
    flush();
    return out;
}

/**
 * Split a single oversized section on paragraph boundaries.
 *
 * Only reached when one section exceeds the ceiling on its own, which the
 * corpus as it stands never does (measured max ~397 estimated tokens). It
 * exists so that a future document cannot silently produce a truncated
 * embedding -- the failure this whole file is arranged to prevent.
 */
function splitOversized(text: string): string[] {
    const paras = text.split(/\n{2,}/).filter((p) => p.trim());
    const out: string[] = [];
    let buf: string[] = [];
    for (const p of paras) {
        const next = buf.length ? [...buf, p] : [p];
        if (estimateTokens(next.join('\n\n')) > MAX_TOKENS && buf.length) {
            out.push(buf.join('\n\n'));
            buf = [p];
        } else {
            buf = next;
        }
    }
    if (buf.length) out.push(buf.join('\n\n'));
    return out;
}

/**
 * Pack sections into chunks.
 *
 * Heading-aware means chunk boundaries fall on headings -- NOT that every
 * heading becomes a chunk. The corpus's sections run ~140 estimated tokens at
 * the median, so one-chunk-per-heading would produce 76 uniformly undersized
 * chunks and waste most of the window. Consecutive sections accumulate until
 * the next one would breach the ceiling.
 */
export function chunkDocument(front: DocumentFrontMatter, body: string, nextId: () => number): Chunk[] {
    const chunks: Chunk[] = [];
    let section: string | null = null;
    let buf: string[] = [];
    const emit = () => {
        const content = buf.join('\n\n').trim();
        if (content) chunks.push({ id: nextId(), ...front, section, content });
        buf = [];
    };
    for (const s of splitSections(body)) {
        const piece = s.heading ? `## ${s.heading}\n\n${s.text}` : s.text;
        if (estimateTokens(piece) > MAX_TOKENS) {
            emit();
            for (const part of splitOversized(piece)) {
                section = s.heading;
                buf = [part];
                emit();
            }
            section = null;
            continue;
        }
        const combined = buf.length ? estimateTokens([...buf, piece].join('\n\n')) : estimateTokens(piece);
        if (buf.length && combined > TARGET_TOKENS) {
            emit();
            section = s.heading;
        } else if (!buf.length) {
            section = s.heading;
        }
        buf.push(piece);
    }
    emit();
    return chunks;
}

/** Read and chunk the whole corpus, deterministically. */
export async function buildChunks(dir: string = CORPUS_DIR): Promise<Chunk[]> {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
    let id = 0;
    const nextId = () => ++id;
    const out: Chunk[] = [];
    for (const file of files) {
        const raw = await readFile(join(dir, file), 'utf8');
        const { front, body } = parseFrontMatter(raw, file);
        out.push(...chunkDocument(front, body, nextId));
    }
    return out;
}

/**
 * The INSERT this script issues, as text, so a check can parse it with the real
 * PostgreSQL grammar without a server. `tsv` is absent on purpose (see header).
 */
export const INSERT_SQL =
    'INSERT INTO core.chunks (id, doc_id, title, section, acl, content, embedding) ' +
    'VALUES ($1, $2, $3, $4, $5, $6, $7)';

/** pgvector's text input format. A JS array is not a `vector`. */
export const toVectorLiteral = (v: number[]): string => `[${v.join(',')}]`;

async function main(): Promise<void> {
    const chunks = await buildChunks();
    console.log(`corpus: ${chunks.length} chunks`);

    // Imported lazily so the pure chunking functions above stay importable
    // without pulling in the ONNX runtime or a database driver -- which is what
    // makes them checkable on a machine with neither.
    const { FlagEmbedding, EmbeddingModel } = await import('fastembed');
    const { Client } = await import('pg');

    const embedder = await FlagEmbedding.init({
        model: EmbeddingModel.BGESmallENV15,
        cacheDir: process.env.FASTEMBED_CACHE_DIR ?? './.fastembed_cache',
    });

    const vectors: number[][] = [];
    for await (const batch of embedder.embed(chunks.map((c) => c.content), 16)) {
        for (const v of batch) vectors.push(Array.from(v));
    }
    if (vectors.length !== chunks.length) {
        throw new Error(`embedded ${vectors.length} vectors for ${chunks.length} chunks`);
    }
    for (const v of vectors) {
        if (v.length !== EMBED_DIM) {
            throw new Error(`embedding width ${v.length}, but core.chunks.embedding is vector(${EMBED_DIM})`);
        }
    }

    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
        // One transaction, delete-then-insert: a re-run replaces the corpus
        // rather than duplicating it, and a failure rolls back to the previous
        // good state instead of leaving half a corpus behind.
        await client.query('BEGIN');
        await client.query('DELETE FROM core.chunks');
        for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            await client.query(INSERT_SQL, [
                c.id, c.doc_id, c.title, c.section, c.acl, c.content, toVectorLiteral(vectors[i]),
            ]);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        await client.end();
    }
    console.log(`ingested ${chunks.length} chunks into core.chunks`);
}

// Only run when invoked directly, so the functions above can be imported by a
// checker without ingesting anything.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err: unknown) => {
        console.error(err);
        process.exit(1);
    });
}
