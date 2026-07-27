---
doc_id: product-faq-atlas-insights
title: Atlas Insights — Frequently Asked Questions
acl: public
---

Atlas Insights is the reporting and analytics product. It reads the records held
in Atlas Core and adds dashboards, scheduled reports, and a query interface. It
requires an Atlas Core subscription; it is not sold standalone.

## What customers actually buy it for

Three uses cover most of our Atlas Insights customers: revenue reporting by
region and segment, support performance against their own targets, and retention
analysis — which accounts closed, when, and what they were worth.

That last use is the one to understand before answering a ticket about it.
Retention analysis depends on lifecycle dates being present on closed accounts, so
a customer who aggressively purges closed records will find their retention
reporting empty and will usually blame the product. Point them at their own
retention configuration first.

## Common questions

**How fresh is the data?** Dashboards read the operational records directly, so
they are current as of the query. Scheduled reports are generated at the time they
are sent and are not cached from an earlier run.

**Can we build our own metrics?** Yes. Saved queries can be shared with a role
rather than with named individuals, so a metric definition does not evaporate when
its author leaves.

**Why does a figure here differ from a figure in our own spreadsheet?** Nearly
always a definition difference rather than a defect: an average that includes
still-open items where the spreadsheet excluded them, or a period boundary a day
out. Ask for both definitions before investigating anything else. This is the
single most common Bug ticket on Atlas Insights that turns out not to be a bug.

**Does it respect our permissions?** Yes. A report shows the reader only what
their role in Atlas Core may see, which means two people can open the same
dashboard and see legitimately different totals. Explain that plainly if a
customer reports it as an inconsistency, because it is the product working
correctly.

**Can we get the underlying rows?** Yes, every chart drills through to the records
behind it, subject to the reader's permissions.

## Limits worth stating up front

Atlas Insights is a reporting tool, not a data warehouse. It does not join to
external sources — that is what Atlas Connect is for — and it does not retain a
history of its own separate from the operational records. If a customer needs
point-in-time snapshots of how a figure looked last March, they need to export on a
schedule, and it is better to say so during the sale than during a quarter-end.

## Escalation

A wrong number is an Engineering matter once a definition difference has been
ruled out, and it is ruled out by getting both definitions in writing on the
ticket. A slow dashboard is worth escalating with the saved query attached;
without the query there is nothing for Engineering to reproduce.
