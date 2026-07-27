---
doc_id: compensation-policy
title: Compensation Policy (Management Only)
acl: management
---

**Management only.** This document describes how Meridian sets salaries, bands,
and bonuses. It is circulated to Leadership and to team managers, and it is not
published to the wider company or to customers. Individual salaries are not
recorded here; this is the framework, not the payroll.

## Bands

Every role at Meridian sits in one of five bands. A band is a range, and the
range is the same in every region — we do not discount a band because someone
lives somewhere cheaper.

| Band | Example roles | Annual range (€) |
|------|---------------|------------------|
| M1 | Associate, first role | 38,000 – 48,000 |
| M2 | Engineer, Support Engineer, Account Executive | 48,000 – 66,000 |
| M3 | Senior Engineer, Support Team Lead, Senior AE | 66,000 – 88,000 |
| M4 | Staff Engineer, Support Manager, Finance Manager | 88,000 – 115,000 |
| M5 | Leadership | 115,000 – 160,000 |

Bands overlap at the edges on purpose, so that a promotion is a change of
responsibility rather than an automatic jump in pay, and so that someone at the
top of their band is not stuck waiting for a title to get a raise.

Placement within a band is set on evidence of scope and consistency, and is
reviewed annually in the March cycle. Movement within a band does not require
Leadership approval; movement between bands does.

## The annual review cycle

Reviews run in March, with changes effective 1 April. The sequence is fixed:
managers propose, Finance models the total, Leadership approves the envelope,
and only then is anything communicated to staff. Nobody is told a number before
the envelope is approved — a promise made early that Finance then cannot fund is
worse than a slow answer.

The 2026 cycle applied a 3.1% average uplift across the company, with individual
outcomes between 0% and 9%. Two roles were re-banded upward following the
Support restructure: the Support Team Lead role moved from M2 to M3, recognising
that team leads carry queue accountability rather than just seniority.

## Bonus

Support, Engineering, and Finance staff are on a company bonus of up to 8% of
salary, paid annually, based on company performance against the plan agreed with
Leadership at the start of the year. It is not individually differentiated: the
whole team receives the same percentage, because splitting a small pool
individually produced more resentment than motivation when we tried it.

Sales staff are on commission instead of the company bonus, at 6–10% of net new
annual contract value depending on band, with an accelerator above quota.
Commission is paid quarterly on collected revenue rather than on signature, so a
deal that is signed and never paid does not generate commission. Refunds are
clawed back from the next commission payment, which is the reason the Sales owner
is informed of a large partial refund before the customer is.

Leadership bonuses are set individually by the founders and are not covered by
this framework.

## Equity

New hires at M2 and above receive share options vesting over four years with a
one-year cliff. Grant sizes are set by band, not negotiated individually, and
the band table for grants is held by Finance rather than in this document,
because it changes with each valuation and a stale copy circulating among
managers is worse than no copy.

Options are not re-priced. Where a grant is underwater at a valuation event,
Leadership may issue a supplementary grant, but will not adjust the strike price
of an existing one.

## What managers may and may not say

Managers may tell their reports which band a role sits in and the range of that
band; the table above is not a secret from the person whose role it describes.
Managers may not disclose another individual's placement, any individual's
salary, or the contents of the bonus model beyond the headline percentage.

If a report asks a question this document does not answer, the honest response is
that you will find out — not an improvised answer. Pay is the area where a
confident guess does the most damage.

## Why this document is restricted

Two reasons, and only the second is about confidentiality. The first is that
compensation frameworks are read badly out of context: a band range without the
placement criteria reads as a promise. The second is ordinary — the salary
implications of the band table, combined with a company org chart, are close
enough to individual pay data to be treated as personal.

This is also the document the demo uses to show chunk-level access control. It
is classified `management`, so its chunks are readable by the analyst persona and
unreadable by the support persona inside Postgres itself. A support user asking
about salary bands does not get a refusal message written by an application; the
rows are simply not visible to the role executing the query.
