---
doc_id: meeting-notes-2026-05-14-support-review
title: Support Review — 14 May 2026
acl: public
---

Attending: Support Manager, two Support Team Leads, one Engineering
representative, Finance analyst. Monthly review between quarterly Leadership
reports.

## Queue and the resolution target

The Support Manager opened on the 48-hour resolution target and said what everyone
in the room already suspected: we are close to 95% and not clearly above it, and
nobody could state the actual figure with confidence. Three people had three
numbers, all produced differently — one counting still-open tickets as failures, one
excluding them, one having filtered to a single region without saying so.

Agreed that the number will not be argued about in this meeting again. The
resolution rate is a measurement, it comes from the ticket records with the
definition written down, and Finance will produce it that way for the quarterly
report. The definition agreed: all tickets opened in the period, resolution time
measured from opened to closed in elapsed hours including weekends, tickets still
open at period end excluded from the percentage and reported separately as open
volume.

Nobody defended the practice of closing a ticket to protect the clock, and nobody
claimed to have seen it recently. Left as a standing reminder in the onboarding
runbook rather than a new rule.

## Categories and where the volume is

Atlas Connect continues to generate the Outage tickets, and the split between "our
outage" and "something changed upstream" is still roughly even. A team lead argued
for a separate category to distinguish them. Declined: four categories are
already sometimes guessed at, a fifth would be guessed at more, and the
distinction is a root cause rather than a category. It can live in the ticket.

Billing volume is steady. The most common Billing ticket remains a customer
surprised by an annual renewal, which the refund policy already covers — the
fourteen-day window after an unnotified renewal exists precisely for this. Action:
the Support Manager will check with Finance that renewal notices are actually going
out thirty days ahead, because the policy is only fair if the notice is real.

How-to volume on Atlas Insights is dominated by figures that disagree with a
customer's own spreadsheet, almost always a definition difference. The FAQ says so;
new engineers are still investigating before asking for both definitions. Covered
in shadowing rather than by another document.

## Actions

- Finance to produce the resolution rate for the quarterly report on the agreed
  definition, with open volume reported separately. Owner: Finance analyst.
- Support Manager to confirm renewal notices are sent 30 days ahead.
- Team leads to cover the "both definitions in writing" habit during shadowing.
- No new ticket category. Revisit only if Atlas Connect volume doubles.
