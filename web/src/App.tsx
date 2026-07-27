import { useEffect, useState } from 'react';

import { ApiError, type ChatResponse, type PersonaProfile, getPersona, postChat, setPersona } from './api';
import { Trace } from './Trace';

import './App.css';

// The UI of core spec §7: chat pane, tool-trace panel, persona switcher with a
// "what changed and why" banner, and a suggested-prompts strip covering the
// four demo beats. Ugly on purpose -- §7 asks for functional styling and no
// design system, and the trace panel is where the care goes.

/**
 * The four demo beats, verbatim from core spec §10.1-4.
 *
 * Verbatim matters: these are the acceptance criteria, and a strip that
 * paraphrased them would let the demo drift from the document it is graded
 * against. Anyone checking the criteria should be able to click, not retype.
 */
const SUGGESTED: { label: string; prompt: string }[] = [
    { label: 'SQL question', prompt: 'Which region had the most churned customers last quarter?' },
    { label: 'Document question', prompt: 'What does our refund policy say about partial refunds?' },
    { label: 'Cross-lane question', prompt: 'Are we meeting the response times promised in the support policy?' },
    { label: 'Permission difference', prompt: 'Show me the full customer detail for our highest-value accounts.' },
];

interface Turn {
    question: string;
    response: ChatResponse;
}

export function App() {
    const [personas, setPersonas] = useState<PersonaProfile[]>([]);
    const [active, setActive] = useState<PersonaProfile | undefined>(undefined);
    const [turns, setTurns] = useState<Turn[]>([]);
    const [draft, setDraft] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | undefined>(undefined);
    const [resetNote, setResetNote] = useState(false);

    useEffect(() => {
        getPersona()
            .then((res) => {
                setActive(res.persona);
                setPersonas(res.available);
            })
            .catch((err: unknown) => {
                setError(err instanceof Error ? err.message : String(err));
            });
    }, []);

    async function switchTo(id: string): Promise<void> {
        if (id === active?.id) {
            return;
        }

        try {
            const res = await setPersona(id);
            setActive(res.persona);
            setPersonas(res.available);
            // The server issues a fresh session on a switch. Clearing the
            // transcript without saying why would look like lost data.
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
        if (question === '' || pending) {
            return;
        }

        setPending(true);
        setError(undefined);
        setResetNote(false);

        try {
            const response = await postChat(question);
            setTurns((prev) => [...prev, { question, response }]);
            setDraft('');
        } catch (err: unknown) {
            // A 503 here is the expected state of a checkout with no API key,
            // not a bug. Say which it is, since the fix is a setup step.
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

    return (
        <main>
            <h1>Two-lane LLM brain demo</h1>
            <p className="thesis">
                One question, two ways of answering it: a <strong>SQL lane</strong> over governed business data, and a{' '}
                <strong>document lane</strong> over a written corpus. A router picks; a synthesis step answers. Open the
                trace on any answer to see which lane ran, the SQL or chunks behind it, and what each step cost.
            </p>

            <section className="personas">
                <h2>Persona</h2>
                <div className="switcher" role="group" aria-label="Persona switcher">
                    {personas.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            aria-pressed={p.id === active?.id}
                            className={p.id === active?.id ? 'active' : ''}
                            onClick={() => void switchTo(p.id)}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                {/* The banner is the server's own explainer text, not a copy
                    kept here. If the persona's behaviour changes, this changes
                    with it -- the two cannot drift apart. */}
                {active !== undefined && <p className="banner">{active.explainer}</p>}
                {resetNote && <p className="note">New persona, new session — the transcript above was cleared.</p>}
            </section>

            <section className="prompts">
                <h2>Try one</h2>
                <div className="strip">
                    {SUGGESTED.map((s) => (
                        <button key={s.label} type="button" title={s.prompt} disabled={pending} onClick={() => setDraft(s.prompt)}>
                            {s.label}
                        </button>
                    ))}
                </div>
            </section>

            <section className="chat">
                <h2>Chat</h2>

                {turns.length === 0 && !pending && <p className="muted">No questions yet. Pick a beat above, or type one.</p>}

                <ol className="transcript">
                    {turns.map((turn, i) => (
                        <li key={i}>
                            <p className="question">{turn.question}</p>
                            <p className="answer">{turn.response.answer}</p>

                            {turn.response.capped && (
                                <p className="warn">
                                    Refused: this session reached its spend cap (MAX_SESSION_SPEND). No model call was made.
                                </p>
                            )}
                            {turn.response.truncated && (
                                <p className="warn">
                                    Partial answer: the turn hit its tool-call ceiling with the model still asking for lanes.
                                </p>
                            )}

                            <Trace turn={turn.response} />
                        </li>
                    ))}
                </ol>

                {pending && <p aria-live="polite">Thinking…</p>}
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
                        placeholder="Ask about customers, orders, or the policy documents…"
                        aria-label="Question"
                        onChange={(e) => setDraft(e.target.value)}
                    />
                    <button type="submit" disabled={pending || draft.trim() === ''}>
                        Ask
                    </button>
                </form>
            </section>
        </main>
    );
}
