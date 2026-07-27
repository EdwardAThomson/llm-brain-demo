---
doc_id: escalation-matrix
title: Escalation Matrix
acl: public
---

Who owns what, once a ticket stops being something Support can resolve alone. Kept
deliberately short so it can be read during an incident.

## By category

| Ticket category | First owner | Escalates to | When |
|---|---|---|---|
| Billing | Support engineer | Finance | Refund above €2,000, bespoke Enterprise terms, or any invoice older than the 12-month queryable window |
| Bug | Support engineer | Engineering | Behaviour contradicts documentation and no workaround exists, or a workaround exists but the data is wrong |
| How-to | Support engineer | Product owner in Engineering | The correct answer is "the product cannot do that" and the customer's use case is common |
| Outage | Any support engineer | Engineering, immediately | Always, and before diagnosis is complete |

Two rules override the table. A second report of the same symptom from a different
customer is an incident and goes to Engineering regardless of category. And
anything that looks like one customer seeing another customer's data is a security
incident: it goes to Engineering immediately under the information security
policy, and it is treated as real until proven otherwise.

## By severity, for Outage tickets

**Sev 1** — a product is unavailable for multiple customers, or any customer's
data integrity is at risk. Engineering on-call is paged, Leadership is informed
within the hour, and the customer-facing updates come from the Support Manager so
that engineers are not writing status notes instead of fixing the problem.

**Sev 2** — one customer's product or integration is down. Engineering is engaged
in working hours, on-call at weekends for Beacon Support Plan customers. Most
Atlas Connect outages land here, including the ones whose root cause turns out to
be an expired credential on the customer's side.

**Sev 3** — degraded but usable. Worked in the queue at Outage priority, no page.

Severity is set by impact, not by who is asking. A Beacon customer's Sev 3 does not
become a Sev 1 because the plan is paid for; it gets priority placement within its
severity, which is what the plan actually promises.

## Commercial escalations

A customer threatening to leave goes to the Sales owner for that region and to the
Support Manager, together, on the same day. Neither of them should learn it from
the other's summary a week later.

A request for terms we do not offer — an uptime guarantee, a shorter resolution
commitment, a bespoke connector inside a subscription — goes to Sales, and the answer
comes from Sales rather than from Support. Support's job in that conversation is to
state accurately what our policies say, which is a different thing from
negotiating them.

Large partial refunds inform the Sales owner **before** the customer, because
commission is paid on collected revenue and a clawback lands on their next
payment. Telling the customer first and Sales afterwards is how that becomes an
argument between teams.

## After the escalation

Whoever escalated stays the customer's point of contact. Engineering talks to
Support and Support talks to the customer; handing a customer directly to an
engineer mid-incident loses the thread and leaves nobody accountable for the
resolution target.

Every Sev 1, and every security incident regardless of severity, gets a written
postmortem with named owners and dates on its actions.
