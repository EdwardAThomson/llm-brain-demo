import { useEffect, useState } from 'react';

import { ApiError, type ChatResponse, type PersonaProfile, getPersona, postChat, setPersona } from './api';
import { Trace } from './Trace';

import './App.css';

// The Beacon UI (core spec §6/§7, revised): a realistic internal-assistant shell
// -- sidebar, a demo-mode "view as" account switcher, an Ask page, Sources, and
// a How-it-works page -- wired to the live backend. The answers, the trace, and
// the persona-governed results are all real; only the switcher is scaffolding,
// and it is labelled as such.

type Page = 'ask' | 'sources' | 'how' | 'activity' | 'settings';

interface Turn {
    question: string;
    response: ChatResponse;
}

/** The four demo beats. Clicking one asks it; it does not merely fill the box. */
const SUGGESTED: { tag: string; cls: 'sql' | 'docs' | 'both'; prompt: string }[] = [
    { tag: 'Data', cls: 'sql', prompt: 'Which region had the most churned customers last quarter?' },
    { tag: 'Docs', cls: 'docs', prompt: 'What does our refund policy say about partial refunds?' },
    { tag: 'Data', cls: 'sql', prompt: 'Show me our highest-value accounts by lifetime value.' },
    { tag: 'Both', cls: 'both', prompt: 'Are we meeting the response times promised in the support policy?' },
];

function initials(name: string): string {
    return name
        .split(/\s+/)
        .map((w) => w[0] ?? '')
        .join('')
        .slice(0, 2)
        .toUpperCase();
}

/** A real signal we can act on: a SQL lane that returned no rows, no error. */
function roleLimited(response: ChatResponse): boolean {
    return response.trace.some((s) => s.result?.lane === 'sql' && s.result.error === null && s.result.row_count === 0);
}

export function App(): React.JSX.Element {
    const [personas, setPersonas] = useState<PersonaProfile[]>([]);
    const [active, setActive] = useState<PersonaProfile | undefined>(undefined);
    const [page, setPage] = useState<Page>('ask');
    const [turns, setTurns] = useState<Turn[]>([]);
    const [draft, setDraft] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | undefined>(undefined);
    const [resetNote, setResetNote] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [coachDismissed, setCoachDismissed] = useState(false);

    useEffect(() => {
        getPersona()
            .then((res) => {
                setActive(res.persona);
                setPersonas(res.available);
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
    }, []);

    useEffect(() => {
        if (!menuOpen) return;
        const close = (): void => setMenuOpen(false);
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') setMenuOpen(false);
        };
        document.addEventListener('click', close);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('click', close);
            document.removeEventListener('keydown', onKey);
        };
    }, [menuOpen]);

    async function switchTo(id: string): Promise<void> {
        setMenuOpen(false);
        if (id === active?.id) return;
        try {
            const res = await setPersona(id);
            setActive(res.persona);
            setPersonas(res.available);
            if (res.session_reset === true) {
                setTurns([]);
                setResetNote(true);
            }
            setError(undefined);
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : String(err));
        }
    }

    async function send(message: string): Promise<void> {
        const question = message.trim();
        if (question === '' || pending) return;
        setPage('ask');
        setPending(true);
        setError(undefined);
        setResetNote(false);
        try {
            const response = await postChat(question);
            setTurns((prev) => [...prev, { question, response }]);
            setDraft('');
        } catch (err: unknown) {
            setError(
                err instanceof ApiError && err.status === 503
                    ? `${err.message} — set ANTHROPIC_API_KEY in .env and restart; the lanes and the database work without it, but a turn needs the model.`
                    : err instanceof Error
                      ? err.message
                      : String(err),
            );
        } finally {
            setPending(false);
        }
    }

    function newChat(): void {
        setTurns([]);
        setDraft('');
        setResetNote(false);
        setError(undefined);
        setPage('ask');
    }

    // The demo coachmark: shown once, when the Support persona hits a role-limited
    // result, pointing at the switcher. It lives in the demo layer, not the
    // product chrome, so a real refusal never coaches a user on how to bypass it.
    const showCoach = active?.id === 'support' && !coachDismissed && turns.some((t) => roleLimited(t.response));

    useEffect(() => {
        if (!showCoach) return;
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') setCoachDismissed(true);
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [showCoach]);

    const analyst = active?.id === 'analyst';

    const NAV: { id: Page; label: string; soon?: boolean }[] = [
        { id: 'ask', label: 'Ask' },
        { id: 'sources', label: 'Sources' },
        { id: 'how', label: 'How it works' },
    ];

    return (
        <div className="app">
            {/* demo-mode banner: the "view as" switcher lives here, not in the product chrome */}
            <div className="demobar">
                <span className="chip">Demo</span>
                <span className="hint">
                    Exploring Beacon as a sample employee — permissions are enforced by the database, not this switcher.
                </span>
                <div className="viewas">
                    <button
                        className={`viewas-btn${showCoach ? ' attn' : ''}`}
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        onClick={(e) => {
                            e.stopPropagation();
                            setMenuOpen((v) => !v);
                        }}
                    >
                        <span className={`avatar sm ${active?.id ?? 'support'}`} aria-hidden="true">
                            {active ? initials(active.name) : ''}
                        </span>
                        <span className="who">
                            Viewing as <b>{active?.name ?? '…'}</b> <span>· {active?.role ?? ''}</span>
                        </span>
                        <span className="chev" aria-hidden="true">
                            ▾
                        </span>
                    </button>
                    {menuOpen && (
                        <div className="viewas-menu" role="menu" aria-label="View as employee" onClick={(e) => e.stopPropagation()}>
                            <div className="cap">View as employee</div>
                            {personas.map((p) => (
                                <button
                                    key={p.id}
                                    className="opt"
                                    role="menuitemradio"
                                    aria-checked={p.id === active?.id}
                                    onClick={() => void switchTo(p.id)}
                                >
                                    <span className={`avatar md ${p.id}`} aria-hidden="true">
                                        {initials(p.name)}
                                    </span>
                                    <span className="who">
                                        <b>{p.name}</b>
                                        <span>
                                            {p.role} · {p.team}
                                        </span>
                                    </span>
                                    {p.id === active?.id && (
                                        <span className="check" aria-hidden="true">
                                            ✓
                                        </span>
                                    )}
                                </button>
                            ))}
                            {active && <p className="viewas-explainer">{active.explainer}</p>}
                            <p className="viewas-note">
                                <b>Why can I switch?</b> In the real product each person signs in once and is only ever
                                themselves. Here you can change seats to watch the same question return different data per role.
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {showCoach && (
                <div className="coach" role="status">
                    <div className="ch">
                        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12 2l1.7 5.6L19 9l-5.3 1.4L12 16l-1.7-5.6L5 9l5.3-1.4z" />
                        </svg>
                        Demo guide
                    </div>
                    <p>
                        {active?.name ?? 'This employee'} can’t see this data. In the live product, that’s the end of it. For
                        the demo, switch the viewing employee above to a role that can.
                    </p>
                    <button className="gotit" onClick={() => setCoachDismissed(true)}>
                        Got it
                    </button>
                </div>
            )}

            <div className="shell">
                {/* sidebar */}
                <aside className="sidebar">
                    <div className="wordmark">
                        <div className="logo" aria-hidden="true" />
                        <div className="txt">
                            <b>Beacon</b>
                            <span>Northwind workspace</span>
                        </div>
                    </div>

                    <button className="newchat" onClick={newChat}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                            <path d="M12 5v14M5 12h14" />
                        </svg>
                        <span>New chat</span>
                    </button>

                    <nav className="nav">
                        <div className="navcap">Workspace</div>
                        {NAV.map((item) => (
                            <button
                                key={item.id}
                                className={`navitem ${page === item.id ? 'active' : ''}`}
                                aria-current={page === item.id ? 'page' : undefined}
                                onClick={() => setPage(item.id)}
                            >
                                <span>{item.label}</span>
                            </button>
                        ))}
                        <div className="navcap">Admin</div>
                        <button className="navitem" disabled>
                            <span>Activity</span>
                            <span className="soon">soon</span>
                        </button>
                        <button className="navitem" disabled>
                            <span>Settings</span>
                            <span className="soon">soon</span>
                        </button>
                    </nav>

                    <div className="side-foot">
                        <div className="userchip">
                            <span className={`avatar md ${active?.id ?? 'support'}`} aria-hidden="true">
                                {active ? initials(active.name) : ''}
                            </span>
                            <span className="who">
                                <b>{active?.name ?? '…'}</b>
                                <span>{active?.role ?? ''}</span>
                            </span>
                        </div>
                    </div>
                </aside>

                {/* main */}
                <main className="main">
                    {page === 'ask' && (
                        <section className="page">
                            <div className="canvas ask-canvas">
                                {resetNote && (
                                    <p className="note reset">New persona, new session. The previous conversation was cleared.</p>
                                )}
                                {turns.length === 0 && !pending ? (
                                    <div className="empty">
                                        <div className="orb" aria-hidden="true" />
                                        <h2>What would you like to know?</h2>
                                        <p>
                                            Ask about customers, orders, support tickets, or any company policy. Beacon finds the
                                            answer and shows its work.
                                        </p>
                                        <div className="starters">
                                            {SUGGESTED.map((s) => (
                                                <button key={s.prompt} className="starter" disabled={pending} onClick={() => void send(s.prompt)}>
                                                    <span className={`tag ${s.cls}`}>{s.tag}</span>
                                                    {s.prompt}
                                                    <span className="arr" aria-hidden="true">
                                                        →
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ) : (
                                    <div className="center">
                                        <div className="thread">
                                            {turns.map((turn, i) => (
                                                <div className="turn" key={i}>
                                                    <div className="ask-row">
                                                        <div className="bubble">{turn.question}</div>
                                                    </div>
                                                    <div className="reply">
                                                        <div className="bot" aria-hidden="true" />
                                                        <div className="card">
                                                            <p className="answer">{turn.response.answer}</p>

                                                            {active?.id === 'support' && roleLimited(turn.response) && (
                                                                <div className="restricted">
                                                                    <span className="lock" aria-hidden="true">
                                                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                            <rect x="4" y="10.5" width="16" height="10" rx="2" />
                                                                            <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
                                                                        </svg>
                                                                    </span>
                                                                    <div>
                                                                        <h4>Limited by your role</h4>
                                                                        <p>
                                                                            No matching records were returned to the {active.role} role.
                                                                            Some data may exist but sit outside your permissions, enforced
                                                                            by the database rather than the app.
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                            )}

                                                            {turn.response.capped && (
                                                                <p className="warn">
                                                                    Refused: this session reached its spend cap (MAX_SESSION_SPEND). No
                                                                    model call was made.
                                                                </p>
                                                            )}
                                                            {turn.response.truncated && (
                                                                <p className="warn">
                                                                    Partial answer: the turn hit its tool-call ceiling with the model still
                                                                    asking for lanes.
                                                                </p>
                                                            )}

                                                            <Trace turn={turn.response} />
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                            {pending && (
                                                <p className="thinking" aria-live="polite">
                                                    Thinking…
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="composer-wrap">
                                {error !== undefined && (
                                    <p className="error" role="alert">
                                        {error}
                                    </p>
                                )}
                                <form
                                    className="composer"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        void send(draft);
                                    }}
                                >
                                    <input
                                        type="text"
                                        value={draft}
                                        placeholder="Ask Beacon a question…"
                                        aria-label="Question"
                                        onChange={(e) => setDraft(e.target.value)}
                                    />
                                    <button className="send" type="submit" disabled={pending || draft.trim() === ''}>
                                        Ask
                                    </button>
                                </form>
                            </div>
                        </section>
                    )}

                    {page === 'sources' && (
                        <section className="page">
                            <div className="pagehead">
                                <h1>Sources</h1>
                                <p>What Beacon is connected to. What you can see here matches what your role can query.</p>
                            </div>
                            <div className="canvas">
                                <div className="center">
                                    <div className="srcgroup">
                                        <h3>Company database</h3>
                                        <div className="srclist">
                                            <SrcRow name="Customers" meta="500 records · region, segment, status, lifetime value" full={analyst} partial="Active only" />
                                            <SrcRow name="Orders" meta="2,000 records · product, amount, status" full={analyst} partial="Linked accounts" />
                                            <SrcRow name="Support tickets" meta="900 records · category, timings, satisfaction" full both />
                                            <SrcRow name="Staff" meta="30 records · team, role" full={analyst} partial="Support team" />
                                        </div>
                                    </div>
                                    <div className="srcgroup">
                                        <h3>Document library</h3>
                                        <div className="srclist">
                                            <SrcRow doc name="Refund Policy" meta="Public · customer-facing" full both readable />
                                            <SrcRow doc name="Support SLA Policy" meta="Public · response-time commitments" full both readable />
                                            <SrcRow doc name="Employee Handbook" meta="Public · general staff reference" full both readable />
                                            <SrcRow doc name="Compensation Policy" meta="Management · salary bands & bonuses" full={analyst} restricted readable />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </section>
                    )}

                    {page === 'how' && (
                        <section className="page">
                            <div className="pagehead">
                                <h1>How it works</h1>
                                <p>One assistant, two ways of answering, and permissions the interface can’t talk its way around.</p>
                            </div>
                            <div className="canvas">
                                <div className="center prose">
                                    <h2>A router, not a search box</h2>
                                    <p>
                                        Beacon reads your question and sends it to the right place. Countable, record-level questions
                                        go to the <strong>data lane</strong>; questions about written policy go to the{' '}
                                        <strong>document lane</strong>. Some questions need both, and it uses both in one turn.
                                    </p>
                                    <div className="lanes2">
                                        <div className="lanebox sql">
                                            <div className="h">
                                                <span className="badge sql">Data lane</span>
                                            </div>
                                            <p>Turns your question into a database query, runs it, and reports the figures — with the query itself on screen.</p>
                                        </div>
                                        <div className="lanebox docs">
                                            <div className="h">
                                                <span className="badge docs">Document lane</span>
                                            </div>
                                            <p>Searches the document library by meaning and by keyword, then answers with citations back to the source passage.</p>
                                        </div>
                                    </div>

                                    <h2>Permissions live in the database</h2>
                                    <p>
                                        Beacon never decides what to hide. Every query runs as <strong>you</strong>, and the database
                                        returns only the rows and columns your role is allowed to see. A restricted result isn’t the
                                        app being cautious, it’s the data layer refusing.
                                    </p>
                                    <div className="callout">
                                        Ask “which region had the most churned customers?” as a Support Agent and you’ll get nothing,
                                        not because the data is missing, but because Support isn’t permitted to see churned accounts.
                                        Switch to the Analyst and the same question answers. Try it from the demo banner above.
                                    </div>

                                    <h2>What this demo doesn’t include</h2>
                                    <ul className="plain">
                                        <li>Single sign-on, mapping real staff to database roles (here, a manual switcher stands in).</li>
                                        <li>Audit logging of who asked what and which records were returned.</li>
                                        <li>Administration for sources, roles, and spend.</li>
                                    </ul>
                                </div>
                            </div>
                        </section>
                    )}
                </main>
            </div>
        </div>
    );
}

function SrcRow({
    name,
    meta,
    doc = false,
    full = false,
    both = false,
    partial,
    restricted = false,
    readable = false,
}: {
    name: string;
    meta: string;
    doc?: boolean;
    full?: boolean;
    both?: boolean;
    partial?: string;
    restricted?: boolean;
    readable?: boolean;
}): React.JSX.Element {
    return (
        <div className="srcrow">
            <span className={`ic ${doc ? 'doc' : 'db'}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    {doc ? (
                        <>
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <path d="M14 2v6h6" />
                        </>
                    ) : (
                        <>
                            <ellipse cx="12" cy="5" rx="9" ry="3" />
                            <path d="M3 5v14a9 3 0 0 0 18 0V5" />
                        </>
                    )}
                </svg>
            </span>
            <div className="info">
                <b>{name}</b>
                <span>{meta}</span>
            </div>
            <div className="access">
                {both ? (
                    <span className="pill full">{readable ? 'Readable' : 'Full access'}</span>
                ) : full ? (
                    <span className="pill full">{readable ? 'Readable' : 'Full access'}</span>
                ) : restricted ? (
                    <span className="pill none">Restricted</span>
                ) : (
                    <span className="pill partial">{partial}</span>
                )}
            </div>
        </div>
    );
}
