import { useState } from 'react';

import type { ChatResponse, DocLaneResult, FusedChunk, SqlLaneResult, TraceStep } from './api';

// The tool-trace panel (core spec §7), collapsible per message.
//
// This is the component the demo is actually about. Criteria §10.1-5 are all
// claims about what a viewer can *see*: "SQL visible", "chunks visible with
// sources", "chunk-level RLS demonstrated in the trace panel". A panel that
// renders a lane badge and a duration would satisfy none of them. So the rule
// here is: show the evidence the server went to the trouble of sending, and
// never summarise away the part that makes the governance argument.
//
// Collapsed by default -- the answer is what a reader wants first, and an
// always-open panel of SQL and chunk text buries it.

const ms = (n: number): string => `${Math.round(n)}ms`;

/** A short, stable label per tool, so the eye can find the lane at a glance. */
function laneLabel(step: TraceStep): string {
    if (step.result?.lane === 'sql') {
        return 'SQL lane';
    }
    if (step.result?.lane === 'docs') {
        return 'Document lane';
    }
    return step.tool === 'answer_directly' ? 'Answered directly' : step.tool;
}

function SqlStep({ result }: { result: SqlLaneResult }): React.JSX.Element {
    return (
        <div className="lane">
            {/* The retry is shown, not hidden. A lane that failed once and
                recovered is a more honest picture of the system than a clean
                single query, and §3 caps it at one attempt for that reason. */}
            {result.first_sql !== undefined && (
                <>
                    <h4>First attempt (failed, retried)</h4>
                    <pre className="sql failed">{result.first_sql}</pre>
                </>
            )}

            <h4>SQL</h4>
            {result.sql === null ? (
                <p className="muted">The model produced no SQL for this step.</p>
            ) : (
                <pre className="sql">{result.sql}</pre>
            )}

            {result.error !== null && <p className="error">Postgres: {result.error}</p>}

            {result.rows.length > 0 && (
                <table>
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
                                {result.columns.map((col) => (
                                    <td key={col}>{String(row[col] ?? '')}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            {/* Row count before truncation: criterion §10.4 is about the same
                question returning *visibly different* rows per persona, so the
                number Postgres actually returned is the point, not the number
                that happened to fit on screen. */}
            <p className="muted">
                {result.row_count} row{result.row_count === 1 ? '' : 's'} from Postgres
                {result.truncated && ' (display truncated)'}
                {result.retried && ' · retried once'} · generate {ms(result.timings.generate_ms)}, execute{' '}
                {ms(result.timings.execute_ms)}
            </p>
        </div>
    );
}

function ChunkCard({ hit }: { hit: FusedChunk }): React.JSX.Element {
    return (
        <li className="chunk">
            <div className="chunk-head">
                <strong>{hit.chunk.title}</strong> <span className="muted">· {hit.chunk.section}</span>{' '}
                <span className="acl">{hit.chunk.acl}</span>
            </div>

            {/* Both lanes' ranks, not just the fused score. "Why is this chunk
                here?" is the question a viewer asks, and its answer is usually
                "both lanes found it" or "only keyword search did, and it has
                the exact figure you typed" -- which a single number cannot
                say. RRF scores are comparable within this result and nowhere
                else, so they are labelled, never presented as a percentage. */}
            <div className="scores">
                <span>RRF {hit.rrf_score.toFixed(4)}</span>
                <span>{hit.vector === null ? 'vector: miss' : `vector: #${hit.vector.rank} (${hit.vector.score.toFixed(3)})`}</span>
                <span>
                    {hit.keyword === null ? 'keyword: miss' : `keyword: #${hit.keyword.rank} (${hit.keyword.score.toFixed(3)})`}
                </span>
            </div>

            <p className="chunk-text">{hit.chunk.text}</p>
        </li>
    );
}

function DocsStep({ result }: { result: DocLaneResult }): React.JSX.Element {
    return (
        <div className="lane">
            <h4>Search</h4>
            <p>
                <code>{result.query}</code>
            </p>

            {result.error !== null && <p className="error">Retrieval: {result.error}</p>}

            {/* An empty result is a *finding*, not a blank space: criterion
                §10.5 is precisely the case where Support sees nothing and
                Analyst sees chunks. Saying so, and saying where the filtering
                happened, is the whole demonstration. */}
            {result.chunks.length === 0 ? (
                <p className="empty">
                    No chunks visible to this persona. Row-level security filtered them inside Postgres — the rows never
                    reached this process.
                </p>
            ) : (
                <ol className="chunks">
                    {result.chunks.map((hit) => (
                        <ChunkCard key={hit.chunk.id} hit={hit} />
                    ))}
                </ol>
            )}

            <p className="muted">
                vector {result.counts.vector} · keyword {result.counts.keyword} · fused {result.counts.fused} · embed{' '}
                {ms(result.timings.embed_ms)}, vector {ms(result.timings.vector_ms)}, keyword{' '}
                {ms(result.timings.keyword_ms)}
            </p>
        </div>
    );
}

function Step({ step }: { step: TraceStep }): React.JSX.Element {
    return (
        <li className="step">
            <div className="step-head">
                <span className="badge">{laneLabel(step)}</span>
                <span className="muted">
                    step {step.step} · {ms(step.elapsed_ms)}
                </span>
            </div>

            {step.reason !== undefined && <p className="reason">{step.reason}</p>}
            {step.error !== undefined && <p className="error">{step.error}</p>}

            {step.result?.lane === 'sql' && <SqlStep result={step.result} />}
            {step.result?.lane === 'docs' && <DocsStep result={step.result} />}
        </li>
    );
}

export function Trace({ turn }: { turn: ChatResponse }): React.JSX.Element {
    const [open, setOpen] = useState(false);
    const lanes = turn.trace.length;

    return (
        <div className="trace">
            <button type="button" className="trace-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? '▾' : '▸'} Trace: {lanes} step{lanes === 1 ? '' : 's'} · {ms(turn.timings.total_ms)}
            </button>

            {open && (
                <div className="trace-body">
                    <ol className="steps">
                        {turn.trace.map((step) => (
                            <Step key={step.step} step={step} />
                        ))}
                    </ol>

                    {/* Spend is part of the trace, not a footnote: §8 makes the
                        courtesy cap on the client's key an explicit part of the
                        posture, and a cap nobody can see coming is a worse
                        surprise than the cap itself. */}
                    <p className="muted spend">
                        {turn.spend.map((s) => `${s.role} ${s.usage.input_tokens}/${s.usage.output_tokens} tok`).join(' · ')}
                        {turn.spend.length > 0 && ' · '}
                        session ${turn.session_usd.toFixed(4)}
                    </p>
                </div>
            )}
        </div>
    );
}
