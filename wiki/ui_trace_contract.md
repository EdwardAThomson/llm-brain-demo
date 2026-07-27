---
name: ui_trace_contract
desc: What the UI must render for the acceptance criteria to be demonstrable — the trace panel's evidence, the persona banner's single source, and the browser/server type boundary.
created: 2026-07-26T23:05:00Z
updated: 2026-07-26T23:05:00Z
---

# ui_trace_contract

Core spec §7 lists four components in one sentence: chat pane, collapsible
tool-trace panel, persona switcher, suggested-prompts strip. The Cloudflare
profile's spec names the same four. This page records what that sentence turns
into once built, because every acceptance criterion in §10.1–5 is a claim about
what a person can **see** — "SQL visible", "chunks visible with sources",
"demonstrated in the trace panel". A UI that renders a lane name and a duration
satisfies none of them while appearing to.

The core implementation is `web/src/{App,Trace,api}.tsx|ts`. The envelope it
renders is `RouterResult`; see `router_contract` for what produces it.

## The trace panel is the deliverable, not a debug view

Show the evidence the server went to the trouble of sending. Specifically:

- **The failed first attempt, when the SQL lane retried.** `first_sql` is in the
  envelope precisely so it can be shown. A lane that failed once and recovered
  is a more honest picture of the system than a clean single query, and hiding
  it wastes the one bounded retry the spec allows.
- **The pre-truncation row count**, not the number of rows that fit on screen.
  Criterion §10.4 turns on the same question returning *visibly different* rows
  per persona; the count Postgres actually returned is the comparison.
- **Both lanes' ranks per chunk, not only the fused score.** The question a
  viewer asks is "why is this chunk here?", and the answer is usually "both
  lanes found it" or "only keyword search did, and it has the exact figure you
  typed". A single RRF number cannot say either. RRF scores are comparable
  within one result and nowhere else, so label them; never render one as a
  percentage or a confidence.
- **Spend.** The courtesy cap (`MAX_SESSION_SPEND`) is part of the posture, and
  a cap nobody can see approaching is a worse surprise than the cap itself.

Collapsed by default. The answer is what a reader wants first; an always-open
panel of SQL and chunk text buries it.

## An empty chunk list is a finding, not a blank space

Criterion §10.5 *is* the empty case: a management-only policy returns chunks as
Analyst and nothing as Support. So the panel must say, in words, that nothing
was visible to this persona and that row-level security filtered it **inside
Postgres** — the rows never reached the app.

Rendering that case as whitespace demonstrates nothing, and is the single
easiest way to build a UI that passes review and fails the demo.

## The persona banner renders the server's own text

`PersonaProfile.explainer` is data from `app/src/personas.ts`, not prose in a
component. The banner displays that string verbatim. This is what stops the
"what changed and why" explanation from drifting away from the behaviour it
describes — the API answers for itself.

Likewise `session_reset` on a persona switch: the server issues a fresh session,
so the transcript is cleared, and the UI must *say why*. A transcript that
silently empties looks like lost data.

## Suggested prompts are the acceptance criteria, verbatim

The four demo beats are §10.1–4 word for word. Paraphrasing them lets the demo
drift from the document it is graded against; verbatim means anyone checking the
criteria can click rather than retype.

## The browser/server type boundary

The web workspace mirrors the server's wire types by hand (`web/src/api.ts`)
rather than importing from `app/src`. That is deliberate: the import would pull
`pg` — which opens a connection pool — into the browser bundle.

The cost is that the mirror can silently drift from the original. What makes
that drift *falsifiable* is typing the e2e fixtures as those mirrored types: if
the server's shape moves and the mirror does not, the tests stop compiling
instead of quietly testing a shape nobody sends.

## What a UI test can and cannot prove

Browser tests can drive `/api/persona` end to end — it needs no model. Anything
that renders a chat turn needs a `RouterResult`, and every route to a real one
goes through the model provider.

Stubbing the chat route with typed fixtures is a legitimate test **of the
rendering**, which is what these components are. It is not a test that a live
turn produces those envelopes, and a green suite must never be reported as if it
were. That claim belongs to `scripts/acceptance.sh`. Keep the distinction
written down next to the tests, not just known by whoever wrote them.
