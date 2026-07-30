import { useState } from 'react';

import type { ChatResponse, DocLaneResult, FusedChunk, SqlLaneResult, TraceStep } from './api';

// The tool-trace panel (core spec §7), now an opt-in "Why this answer" reveal.
//
// The design register changed with the Beacon UI, but the contract did not: this
// still shows the evidence the server actually returned -- which lane ran, the
// SQL, the chunks with their sources and per-lane scores, the row count Postgres
// reported, and the spend. The polish is presentation; the governance argument
// is still the content, and nothing that makes it is summarised away.

const ms = (n: number): string => `${Math.round(n)}ms`;

/** The lane chips shown in the summary, one per step that ran a lane. */
function laneBadge(step: TraceStep): { cls: string; text: string } | null {
    if (step.result?.lane === 'sql') {
        const blocked = step.result.error === null && step.result.row_count === 0;
        return { cls: blocked ? 'blocked' : 'sql', text: blocked ? 'SQL lane · 0 rows' : 'SQL lane' };
    }
    if (step.result?.lane === 'docs') {
        return { cls: 'docs', text: 'Document lane' };
    }
    return null;
}

function SqlStep({ result, step }: { result: SqlLaneResult; step: number }): React.JSX.Element {
    return (
        <div className="step">
            <div className="step-head">
                <span className="num">{step}</span>
                <span>Data lane</span>
                <span className="t">execute {ms(result.timings.execute_ms)}</span>
            </div>

            {result.first_sql !== undefined && (
                <>
                    <p className="substep">First attempt (failed, retried)</p>
                    <pre className="sql failed">{result.first_sql}</pre>
                </>
            )}

            {result.sql === null ? (
                <p className="muted">The model produced no SQL for this step.</p>
            ) : (
                <pre className="sql">{result.sql}</pre>
            )}

            {result.error !== null && <p className="error">Postgres: {result.error}</p>}

            {result.rows.length > 0 && (
                <div className="rows">
                    <table className="data">
                        <thead>
                            <tr>
                                {result.columns.map((col) => (
                                    <th key={col}>{col}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {result.rows.map((row, i) => (
                                <tr key={i}>
                                    {result.columns.map((col) => {
                                        const value = row[col];
                                        return <td key={col}>{value === null || value === undefined ? '' : String(value)}</td>;
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <div className="meta">
                <span>
                    {result.row_count} row{result.row_count === 1 ? '' : 's'} from Postgres
                    {result.truncated ? ' (display truncated)' : ''}
                    {result.retried ? ' · retried once' : ''}
                </span>
                <span>
                    generate {ms(result.timings.generate_ms)} · execute {ms(result.timings.execute_ms)}
                </span>
            </div>
        </div>
    );
}

function ChunkCard({ hit }: { hit: FusedChunk }): React.JSX.Element {
    return (
        <div className="chunk">
            <div className="chunk-head">
                <strong>{hit.chunk.title}</strong> <span className="sec">· {hit.chunk.section}</span>
                <span className={`acl ${hit.chunk.acl === 'management' ? 'management' : 'public'}`}>{hit.chunk.acl}</span>
            </div>
            <div className="scores">
                <span>
                    <b>RRF</b> {hit.rrf_score.toFixed(4)}
                </span>
                <span>{hit.vector === null ? 'vector: miss' : `vector: #${hit.vector.rank} (${hit.vector.score.toFixed(3)})`}</span>
                <span>{hit.keyword === null ? 'keyword: miss' : `keyword: #${hit.keyword.rank} (${hit.keyword.score.toFixed(3)})`}</span>
            </div>
            <p className="chunk-text">{hit.chunk.text}</p>
        </div>
    );
}

function DocsStep({ result, step }: { result: DocLaneResult; step: number }): React.JSX.Element {
    return (
        <div className="step">
            <div className="step-head">
                <span className="num">{step}</span>
                <span>Document lane · hybrid retrieval</span>
                <span className="t">
                    embed {ms(result.timings.embed_ms)} · search {ms(result.timings.vector_ms + result.timings.keyword_ms)}
                </span>
            </div>

            <p className="query">
                <code>{result.query}</code>
            </p>

            {result.error !== null && <p className="error">Retrieval: {result.error}</p>}

            {result.chunks.length === 0 ? (
                <p className="lane-empty">
                    No documents visible to this role matched. Row-level security filtered them inside Postgres, so the rows
                    never reached this process.
                </p>
            ) : (
                result.chunks.map((hit) => <ChunkCard key={hit.chunk.id} hit={hit} />)
            )}

            <div className="meta">
                <span>
                    vector {result.counts.vector} · keyword {result.counts.keyword} · fused {result.counts.fused}
                </span>
            </div>
        </div>
    );
}

function Step({ step }: { step: TraceStep }): React.JSX.Element {
    if (step.result?.lane === 'sql') {
        return <SqlStep result={step.result} step={step.step} />;
    }
    if (step.result?.lane === 'docs') {
        return <DocsStep result={step.result} step={step.step} />;
    }
    return (
        <div className="step">
            <div className="step-head">
                <span className="num">{step.step}</span>
                <span>{step.tool === 'answer_directly' ? 'Answered directly' : step.tool}</span>
            </div>
            {step.reason !== undefined && <p className="route-line">{step.reason}</p>}
            {step.error !== undefined && <p className="error">{step.error}</p>}
        </div>
    );
}

export function Trace({ turn }: { turn: ChatResponse }): React.JSX.Element {
    const [open, setOpen] = useState(false);
    const badges = turn.trace.map(laneBadge).filter((b): b is { cls: string; text: string } => b !== null);

    return (
        <details className="trace" open={open}>
            <summary
                onClick={(e) => {
                    e.preventDefault();
                    setOpen((v) => !v);
                }}
            >
                <span className="tw" aria-hidden="true">
                    ▸
                </span>
                <span>Why this answer</span>
                <span className="lanes">
                    {badges.map((b, i) => (
                        <span key={i} className={`badge ${b.cls}`}>
                            {b.text}
                        </span>
                    ))}
                </span>
            </summary>

            {open && (
                <div className="trace-body">
                    {turn.trace.map((step) => (
                        <Step key={step.step} step={step} />
                    ))}

                    <p className="meta spend">
                        <span>{turn.spend.map((s) => `${s.role} ${s.usage.input_tokens}/${s.usage.output_tokens} tok`).join(' · ')}</span>
                        <span>session ${turn.session_usd.toFixed(4)}</span>
                        <span>{ms(turn.timings.total_ms)} total</span>
                    </p>
                </div>
            )}
        </details>
    );
}
