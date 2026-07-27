---
doc_id: product-faq-atlas-connect
title: Atlas Connect — Frequently Asked Questions
acl: public
---

Atlas Connect moves data between Atlas Core and a customer's other systems.
It is the integration product: scheduled syncs, webhooks, and a connector library.
It requires Atlas Core and is sold separately.

## How it works, in the terms customers ask about

A connection is a pair — one side Atlas Core, the other an external system — plus a
direction and a schedule. Syncs run on a schedule or on a webhook trigger, and
every run is logged with its record counts. When a customer says "the sync is
broken", the run log is the first thing to look at, and it is visible to them
without involving us.

Failed runs retry with backoff and then stop rather than retrying forever. A
stopped connection raises an alert to the customer's administrator; it does not
silently keep failing, and it does not silently resume.

## Common questions

**Which systems do you connect to?** The published connector library, plus a
generic HTTP connector for anything not in it. We do not build bespoke connectors
as part of a subscription; that is professional services work and is quoted
separately.

**What happens to conflicts?** Each connection nominates one side as authoritative
per field. Where both sides changed since the last run, the authoritative side
wins and the other value is recorded in the run log rather than discarded quietly.

**Does it handle deletes?** Only if the connection is configured to, and it is off
by default. Turning delete propagation on is deliberately a two-step change with a
confirmation, because it is the setting most capable of destroying a customer's
data on our schedule.

**Is there a limit on volume?** Connections are metered by records synced per
month, and the allowance is set by the plan. Overage is notified before it is
charged — see the refund policy for what happens if it was not.

## Why this product generates Outage tickets

Atlas Connect fails visibly when something upstream changes, and Outage is the
category those tickets arrive in. Most are not our outage: an expired credential
on the customer's side, an external API that changed shape, a firewall rule
altered on a Friday.

That does not make them less urgent. A stopped sync means the customer's other
systems are drifting out of date, and they are entitled to a resolution inside
the resolution target in the support policy whether the root cause was ours or
not. Diagnose first, apportion afterwards, and never open with the suggestion that
it is probably their end — even when it is.

Where the outage genuinely is ours and exceeds eight consecutive hours, the
customer may claim a pro-rata refund for the affected days under the refund
policy. Support should mention that entitlement rather than waiting to be asked.

## Escalation

Anything affecting more than one customer is an incident, not a ticket, and goes
to Engineering immediately — the second report of the same symptom is the signal to
escalate rather than to keep working the queue.
