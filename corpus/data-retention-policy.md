---
doc_id: data-retention-policy
title: Data Retention Policy
acl: public
---

Meridian keeps customer data for as long as it is useful and no longer. This
policy states the periods, who owns each one, and what happens at the end of
them. It is owned by Finance jointly with Engineering.

## Retention periods

**Customer account records** — name, contact details, region, segment, and
lifecycle dates — are retained for the life of the account and for 24 months
after an account churns. The lifecycle dates matter after the account closes:
they are what makes retention analysis possible at all, and deleting them the
day an account leaves would erase the record of why it left.

**Order records** are retained for seven years after the order date, because
they are accounting records and the retention period is set by tax law rather
than by us.

**Support tickets**, including their category and their opened and closed
timestamps, are retained for 36 months. Ticket bodies are retained for the same
period; a ticket body often contains customer data the customer pasted in
themselves, which is why the period is shorter than the order period.

**Queryable billing history** is retained for 12 months. Older invoices remain
available as documents, but are not available in a form Support can query — which
is why the refund policy declines charge disputes older than twelve months rather
than promising an investigation we cannot actually run.

**Staff records** are retained for six years after employment ends, as required
for employment and payroll purposes.

## Deletion on request

A customer may ask us to delete their personal data, and we do so within 30
days, with two exceptions we state plainly rather than burying: order records
required for tax purposes are retained for the statutory period, and records
subject to an active dispute are retained until the dispute closes.

Deletion means deletion of the personal fields — name, contact details, and any
free text they appear in — not deletion of the aggregate. An order row survives
as a figure attached to a region and a segment with no identifiable customer,
because removing it would silently change historical revenue reporting.

Requests arrive as Billing tickets and are worked by Support with Engineering
executing the deletion. The 30-day clock is a legal obligation and takes
precedence over the ordinary resolution target in the support policy: a deletion
request is not closed early to keep a ticket metric tidy.

## Backups and derived data

Backups are retained for 35 days and then expire. A deletion request is applied
to live systems immediately and to backups by expiry rather than by surgery,
which means a restored backup can briefly reintroduce deleted records. Where
that happens, Engineering re-applies outstanding deletions as a documented step
of the restore.

Derived and aggregated data — dashboards, quarterly reports, the analytics tables
behind Atlas Insights — is not personal data once identifiers are removed and is
retained indefinitely.

## Who checks

Engineering runs the expiry jobs; Finance reviews annually that the periods above
match what we tell customers in our contracts and trust documentation. Where this
policy and a signed Enterprise agreement differ, the agreement wins and Finance
records the exception, because an unrecorded exception is indistinguishable from
a breach of our own policy.
