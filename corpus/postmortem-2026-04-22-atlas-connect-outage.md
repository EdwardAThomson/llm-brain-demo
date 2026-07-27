---
doc_id: postmortem-2026-04-22-atlas-connect-outage
title: Postmortem — Atlas Connect Outage, 22 April 2026
acl: public
---

Severity 1. Atlas Connect scheduled syncs failed for multiple customers for 11
hours 40 minutes, from 03:10 to 14:50 UTC on 22 April 2026. Atlas Core and Atlas
Insights were unaffected. Blameless by policy and in tone: the failure was in our
design, and the design was reasonable when it was written.

## What happened

A routine change to our outbound HTTP client, deployed the previous evening,
tightened connection timeouts. Under the tighter timeout a slow-but-working
external endpoint began returning errors on the first attempt. The retry logic
backed off correctly, exhausted its attempts, and stopped the connection — exactly as
designed.

The design assumption that failed was that a stopped connection is rare and
customer-specific. When one change makes many connections fail at once, "stop and
alert the administrator" turns a transient upstream slowness into a fleet-wide
outage that only a human can clear.

Sync failures began at 03:10. Nothing paged, because our alerting watched error
rates on our own API rather than the health of scheduled syncs.

## How we found out

A customer opened an Outage ticket at 08:05 local time. The support engineer
followed the runbook, saw a second report from a different customer at 08:20, and
escalated to Engineering immediately as an incident rather than continuing to work
two tickets. That escalation was the fastest part of the response and it worked
because the rule is "second report, different customer" and not a judgement call.

Engineering identified the deployment as the likely cause by 09:40, rolled it back
by 10:15, and then spent four and a half hours clearing stopped connections, because
stopped connections do not resume on their own. Full recovery at 14:50.

## Impact

Fourteen customers had at least one failed sync; nine had connections stopped and
needed manual clearing. Two customers exceeded eight consecutive hours of affected
service and were told — unprompted — that they were entitled to a pro-rata refund for
the affected day under the refund policy. Both claimed; both were paid inside ten
business days.

No data was lost, and no data was written to the wrong system. Conflicts that
arose from the delayed catch-up sync were resolved by the authoritative side as
designed and recorded in the run logs.

## What we are changing

1. **Alert on sync health, not just API errors.** A drop in successful scheduled
   runs pages on-call. Owner: Engineering. Due 15 May 2026. *Done.*
2. **Distinguish upstream slowness from upstream failure** before exhausting
   retries, so a timeout change cannot present as an endpoint outage. Owner:
   Engineering. Due 30 June 2026.
3. **Bulk-clear stopped connections.** Four and a half hours of the outage was
   manual clearing. Owner: Engineering. Due 30 June 2026.
4. **Surface credential and connection health to customer administrators.** Now the
   prioritised Atlas Connect work for the quarter. Owner: Engineering.
5. **Proactive refund offers.** Where an outage crosses the eight-hour threshold,
   Support offers the pro-rata refund rather than waiting to be asked. Owner:
   Support Manager. *Done, added to the runbook.*

## What we are not changing

We are not removing the stop-after-retries behaviour. A connection that retried
forever would have hidden this failure for longer and could corrupt data on
recovery. The problem was not that connections stopped; it was that nothing told us
they had.
