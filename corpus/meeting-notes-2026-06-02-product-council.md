---
doc_id: meeting-notes-2026-06-02-product-council
title: Product Council — 2 June 2026
acl: public
---

Attending: Engineering leads, Support Manager, Sales lead, one Leadership
representative. Monthly. Purpose is to decide what Engineering works on next, not
to review everything.

## Atlas Connect reliability comes first

Agreed without much argument: the next quarter's Engineering priority is Atlas
Connect reliability rather than new connectors. Sales pushed for two connectors
that keep appearing in deals; the Support Manager pointed at the Outage volume, and
the April incident settled it.

Specifically prioritised: surfacing credential expiry to the customer's
administrator *before* a connection stops, and making a stopped connection's run
log easier to read without support involvement. Both address the same thing — the
customer finding out from us rather than from their own alerting.

The connector library grows only where a connector is already being asked for in
more than one deal, and bespoke connector work stays professional services. Sales
accepted this and asked that it be stated on the website rather than discovered
during negotiation.

## Atlas Insights: point-in-time reporting

Deferred. Customers keep asking to see how a figure looked at a past date, and the
product genuinely does not do it — the FAQ says so, and it is honest, but it comes up
in Enterprise deals often enough to be worth building eventually.

Not this quarter. The reason recorded plainly: it is a data-modelling change rather
than a feature, and doing it badly would give customers snapshots they trust and
that are subtly wrong. Sales to keep positioning scheduled exports as the answer in
the meantime, during the sale rather than at quarter-end.

## Atlas Core

No changes proposed. One request from Support to make permission configuration
easier for customer administrators, since walking an administrator through it is a
recurring How-to. Accepted as small work, unscheduled.

## Retention questions we could not answer

Sales raised that they are being asked about churn in Enterprise renewals — how many
accounts leave, from which regions, and why — and that nobody in the room could
answer with numbers. Leadership noted the quarterly review covers it and that the
figures come from the customer records rather than from this meeting.

Agreed that no one will circulate an informal estimate. An estimate repeated twice
becomes a fact, and the retention picture is exactly the kind of thing where a
confident wrong number does damage in a renewal conversation. Finance owns the
analysis; ask Finance.

## Actions

- Engineering: credential-expiry warnings and readable run logs for Atlas Connect
  this quarter.
- Sales: professional-services boundary stated publicly for connector work.
- Atlas Insights point-in-time reporting: revisit next quarter, not scheduled.
- Nobody circulates informal retention figures. Finance owns the analysis.
