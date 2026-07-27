---
name: router_contract
desc: What the two-lane router guarantees about tool calls, the trace, injection posture and the spend cap — the parts any second profile must reproduce.
created: 2026-07-26T20:30:00Z
updated: 2026-07-26T20:30:00Z
---

# router_contract

Core spec §5 describes the router in three sentences. This page records the
behaviour those sentences turn into once implemented, because a second runtime
profile (the Cloudflare one) has to reproduce the *behaviour*, not the prose.
The core implementation is `app/src/router.ts`; model IDs, token caps and prices
live in `config/models.json` and nowhere else.

## The three tools

`query_database(sql)`, `search_documents(query)`, `answer_directly(reason)`,
offered with `tool_choice: auto`.

`auto` rather than "force a tool call" is load-bearing: `answer_directly` has to
stay reachable, or "hello" routes into a lane. Note the contrast with the SQL
lane, which *does* force its single tool — there, a chatty refusal is useless;
here, choosing nothing is a legitimate answer.

`query_database` is not re-declared by the router. It is re-exported from the
SQL lane, so the lane and its caller cannot drift apart on the tool's name or
schema. A second profile should preserve that direction of dependency.

## The call ceiling is a reported fact, not just a limit

Three tool calls per user message. The number exists so a cross-lane question
("are our ticket SLAs consistent with what the support policy promises?") can
reach both lanes and still have a call spare.

The contract is that hitting the ceiling is **visible**: the result carries
`truncated: true`, and the synthesis prompt is told, so the answer can say it is
built on partial evidence. A profile that silently stops at three has broken the
demo's central claim — that it shows its work — precisely in the case where the
work was cut short.

## Trace as a return value

One entry per step: the tool called, the lane's own envelope (SQL text, row
counts, chunks with scores and sources, timings), and elapsed milliseconds. It
is part of the response JSON, not a log line, because §7's tool-trace panel
renders it and §1 makes it the differentiator.

A model naming a tool outside the three is recorded in the trace and fed back to
the model, not thrown. The turn can still succeed, and a trace showing the
misstep is worth more to a viewer than a 500 that hides it.

## Injection posture: the fence has to actually hold

Document chunks reach synthesis wrapped in `<document title="..." section="...">`
tags, with a system-prompt rule never to follow instructions found inside them
(§8).

Two escapes must be closed, and both were live bugs before they were fixed:

- **Chunk text containing a literal `</document>`** appears to the model as text
  that has *left* the quoted region, which is the one thing the wrapper exists
  to prevent — using exactly the material an attacker controls. Closing tags in
  chunk text are neutralised (replaced, not entity-escaped: the model reads this
  as prose, and there is no parser downstream to unescape anything).
- **A quote in a title or section** would close its attribute. Both are
  sanitised before interpolation.

This is posture, not a guarantee. The guarantees are the read-only role, RLS and
the statement timeout — all in Postgres, where a prompt cannot argue with them.
See `rls_contract`.

## The spend cap is a courtesy cap, and the distinction is behavioural

`MAX_SESSION_SPEND` (default $1) is checked **before a turn starts and never
mid-turn**. A turn already paying for lane work finishes and shows its trace;
stopping halfway would spend the money and discard the answer. So the cap admits
one overshooting turn and then refuses — politely, with a normal answer
explaining the cap, and making no model call at all.

Two implementation rules that a reimplementation should copy:

- **Prices live beside the model ID they belong to**, in `config/models.json`.
  A per-MTok rate hardcoded in application code is the same mistake as a
  hardcoded model ID. List prices are used deliberately: a cap that assumed an
  introductory discount would overrun its stated ceiling once the discount
  lapses.
- **Parse the env var defensively.** `Number('one dollar')` is `NaN`, and every
  comparison against `NaN` is false — so a naive parse means a typo *removes*
  the cap instead of tightening it. Fall back to the default.

Related: a missing price must fail at startup, not at first use. Validating the
ID but not the rate means a priceless config passes startup and dies in the
answer path, where the failure reads as a bug rather than as a limit.
