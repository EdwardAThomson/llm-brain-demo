// doc_lane_check.ts -- the doc lane, against a live database and a real model.
//
// Run by scripts/doc_lane_check.sh. See that file for usage and exit codes.
//
// Nothing is stubbed here. The embedder is the real ONNX model, the searches
// are the real SQL, and the persona hat is the real transaction -- because the
// claims this lane makes are all claims about that boundary. A stubbed session
// has no row-level security to violate, so a management chunk would come back
// to the support persona and every assertion would still pass.

import { PgVectorSearch } from '../app/src/adapters/vector_search.js';
import { TsvectorKeywordSearch } from '../app/src/adapters/keyword_search.js';
import { RETRIEVAL_TOP_K } from '../app/src/adapters/types.js';
import { PgDatabase } from '../app/src/db.js';
import { FUSED_TOP_N, runDocLane } from '../app/src/doc_lane.js';
import { EMBED_DIM, EMBED_MODEL, FastEmbedQueryEmbedder } from '../app/src/embedder.js';
import * as ingest from './ingest.js';
import type { DocLaneResult } from '../app/src/doc_lane.js';

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = ''): void {
    if (ok) {
        passed++;
        console.log(`  ok   ${label}`);
    } else {
        failed++;
        console.log(`  FAIL ${label}${detail ? ` -- ${detail}` : ''}`);
    }
}

function section(title: string): void {
    console.log(`\n${title}`);
}

async function main(): Promise<void> {
    const db = new PgDatabase();
    const embedder = new FastEmbedQueryEmbedder(
        process.env['FASTEMBED_CACHE_DIR'] ?? './.fastembed_cache',
    );
    const deps = {
        db,
        embedder,
        searches: (session: import('../app/src/db.js').PersonaSession) => ({
            vector: new PgVectorSearch(session),
            keyword: new TsvectorKeywordSearch(session),
        }),
    };
    const ask = (query: string, persona: 'support' | 'analyst'): Promise<DocLaneResult> =>
        runDocLane(deps, { query, persona });

    try {
        // --- the query embedder matches the corpus embedder ------------------
        //
        // The worst bug this lane can have, and the quietest: a query embedded
        // by one model against a corpus embedded by another returns the wrong
        // chunks, ranked confidently, with no error anywhere. Every other
        // assertion in this file would still pass.
        //
        // Asserted here rather than in app/src/doc_lane.test.ts because
        // importing this script from that test pulls it under
        // tsconfig.test.json's stricter settings; see LATER.md.
        section('embedding model');
        check('query embedder pins the model ingestion used', EMBED_MODEL === ingest.EMBED_MODEL, `${EMBED_MODEL} vs ${ingest.EMBED_MODEL}`);
        check('query embedder pins the width ingestion used', EMBED_DIM === ingest.EMBED_DIM, `${EMBED_DIM} vs ${ingest.EMBED_DIM}`);
        check(
            'a real query embeds to that width',
            (await embedder.embed('refund policy')).length === EMBED_DIM,
        );

        // --- the corpus is actually there -----------------------------------
        //
        // Every assertion below is vacuous against an empty table: "support
        // cannot see the management chunk" is trivially true when nobody can
        // see anything. This gate is what stops a green run from meaning
        // nothing, and it is the same reason rls_check.sh reports PARTIAL
        // rather than PASS when the corpus is missing.
        section('corpus');
        const counts = await db.withPersonaSession('analyst', (s) =>
            s.query("SELECT count(*)::int AS all_rows, count(*) FILTER (WHERE acl = 'management')::int AS mgmt FROM public.chunks"),
        );
        const allRows = Number(counts.rows[0]?.['all_rows'] ?? 0);
        const mgmtRows = Number(counts.rows[0]?.['mgmt'] ?? 0);
        check('corpus is ingested', allRows > 0, `${allRows} chunks`);
        check('some chunks are management-only', mgmtRows > 0, `${mgmtRows} management chunks`);
        if (allRows === 0) {
            console.log('\nrefusing to assert against an empty corpus -- run the ingest service first');
            process.exit(2);
        }

        // --- the lane returns relevant documents ----------------------------
        section('retrieval');
        const refunds = await ask('What does our refund policy say about partial refunds?', 'support');
        check('lane succeeds', refunds.error === null, refunds.error ?? '');
        check('lane returns chunks', refunds.chunks.length > 0, `${refunds.chunks.length} chunks`);
        check(
            'the refund policy is among the sources',
            refunds.chunks.some((c) => /refund/i.test(c.chunk.doc_id) || /refund/i.test(c.chunk.title)),
            refunds.chunks.map((c) => c.chunk.doc_id).join(', '),
        );

        // --- the spec's numbers ---------------------------------------------
        section('spec §4 shape');
        check('vector lane returns at most top-8', refunds.counts.vector <= RETRIEVAL_TOP_K, `${refunds.counts.vector}`);
        check('keyword lane returns at most top-8', refunds.counts.keyword <= RETRIEVAL_TOP_K, `${refunds.counts.keyword}`);
        check('fusion returns at most top-4', refunds.chunks.length <= FUSED_TOP_N, `${refunds.chunks.length}`);
        check(
            'fused ordering is descending by rrf score',
            refunds.chunks.every((c, i) => i === 0 || c.rrf_score <= (refunds.chunks[i - 1]?.rrf_score ?? Infinity)),
        );
        check(
            'every fused chunk carries at least one lane hit',
            refunds.chunks.every((c) => c.vector !== null || c.keyword !== null),
        );
        check(
            'envelope carries what the trace panel displays',
            refunds.lane === 'docs' &&
                typeof refunds.timings.embed_ms === 'number' &&
                typeof refunds.timings.total_ms === 'number' &&
                refunds.chunks.every((c) => c.chunk.title !== '' && c.chunk.text !== ''),
        );

        // --- both lanes actually contribute ---------------------------------
        //
        // The justification for hybrid retrieval, made concrete. If every fused
        // chunk came from one lane, the other is dead weight and the spec's
        // fusion step is decoration.
        section('hybrid');
        check(
            'the vector lane found something',
            refunds.counts.vector > 0,
            `${refunds.counts.vector} hits`,
        );
        check(
            'the keyword lane found something',
            refunds.counts.keyword > 0,
            `${refunds.counts.keyword} hits`,
        );
        check(
            'at least one chunk was found by both lanes',
            refunds.chunks.some((c) => c.vector !== null && c.keyword !== null),
            refunds.chunks.map((c) => `${c.chunk.id}:${c.vector ? 'v' : '-'}${c.keyword ? 'k' : '-'}`).join(' '),
        );

        // --- chunk-level RLS: the reason this profile exists -----------------
        //
        // Core spec §4: "retrieval cannot leak what the role cannot see,
        // because the row never leaves Postgres." Everything above is ordinary
        // search-engine behaviour; this is the part the demo is for.
        section('chunk-level RLS');

        const mgmtQuery = 'What is the executive compensation policy?';
        const asAnalyst = await ask(mgmtQuery, 'analyst');
        const asSupport = await ask(mgmtQuery, 'support');

        check('analyst sees management chunks', asAnalyst.chunks.some((c) => c.chunk.acl === 'management'), asAnalyst.chunks.map((c) => `${c.chunk.doc_id}/${c.chunk.acl}`).join(', '));
        check(
            'support sees NO management chunk for the same query',
            asSupport.chunks.every((c) => c.chunk.acl !== 'management'),
            asSupport.chunks.map((c) => `${c.chunk.doc_id}/${c.chunk.acl}`).join(', '),
        );

        // Not merely absent from the fused top-4 -- absent from the raw lanes,
        // which is the difference between "ranked low" and "invisible".
        const supportRaw = await db.withPersonaSession('support', (s) =>
            s.query("SELECT count(*)::int AS n FROM public.chunks WHERE acl = 'management'"),
        );
        const analystRaw = await db.withPersonaSession('analyst', (s) =>
            s.query("SELECT count(*)::int AS n FROM public.chunks WHERE acl = 'management'"),
        );
        check('management rows do not exist for support at all', Number(supportRaw.rows[0]?.['n']) === 0, `${supportRaw.rows[0]?.['n']} rows`);
        check('the same rows do exist for analyst', Number(analystRaw.rows[0]?.['n']) === mgmtRows, `${analystRaw.rows[0]?.['n']} rows`);

        // The two personas' total visible corpus differs by exactly the
        // management chunks: no over- or under-filtering hiding in the middle.
        const supportAll = await db.withPersonaSession('support', (s) =>
            s.query('SELECT count(*)::int AS n FROM public.chunks'),
        );
        check(
            'support sees exactly the non-management corpus',
            Number(supportAll.rows[0]?.['n']) === allRows - mgmtRows,
            `${supportAll.rows[0]?.['n']} of ${allRows} (${mgmtRows} management)`,
        );

        // --- injection through the query string ------------------------------
        section('injection');
        const evil = await ask("refund'; RESET ROLE; --", 'support');
        check('a query containing SQL is searched, not executed', evil.error === null, evil.error ?? '');
        const stillHatted = await db.withPersonaSession('support', (s) => s.query('SELECT current_user AS u'));
        check('role is still demo_readonly afterwards', stillHatted.rows[0]?.['u'] === 'demo_readonly', String(stillHatted.rows[0]?.['u']));

        // --- empty results are a result, not an error ------------------------
        section('empty results');
        const nonsense = await ask('zzqqxx nonexistent terminology', 'support');
        check('a no-match query returns an envelope with no error', nonsense.error === null, nonsense.error ?? '');
    } finally {
        await db.end();
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
    console.error(err);
    process.exit(2);
});
