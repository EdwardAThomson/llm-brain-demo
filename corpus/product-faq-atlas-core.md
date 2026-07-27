---
doc_id: product-faq-atlas-core
title: Atlas Core — Frequently Asked Questions
acl: public
---

Atlas Core is the base product every Meridian customer starts with. Support uses
this FAQ to answer How-to tickets, and the answers here are the ones we are happy
to see quoted back to us.

## What Atlas Core does

Atlas Core is the operational record: customers, orders, and the workflow around
them. Everything else in the Atlas line reads from it. A customer who buys only
one product buys this one, and every plan includes it — there is no tier of
Meridian where Atlas Core is an add-on.

Seats are named users. A seat can be reassigned when someone leaves, and
reassignment is not a new purchase. Data volume is not metered; we charge for
people, not rows, which makes the bill predictable when a customer's business
grows.

## Common How-to questions

**Can we import our existing data?** Yes, from CSV or through the API. Imports
are idempotent on your own reference column, so re-running a failed import does
not duplicate records — worth saying explicitly, because the fear of duplicates is
the usual reason an import gets abandoned half-finished.

**Who can see what?** Permissions are per role, and roles are configured by the
customer's own administrator. Meridian staff do not adjust a customer's internal
permissions on request; we will walk an administrator through it, which keeps the
audit trail in the customer's hands where it belongs.

**Can we export everything?** Yes, at any time, in full, without asking us. An
export is a normal product feature rather than an offboarding process, and it is
also how we satisfy a customer's own data requests.

**Is there an API rate limit?** Yes, and it is published in the developer
documentation. Sustained overage is a conversation about the plan rather than a
cut-off, and Support raises it before anything is throttled.

## Upgrades and adjacent products

Customers who want reporting on top of Atlas Core want Atlas Insights; customers
who want to move data between Atlas Core and their other systems want Atlas
Connect. Both are separate subscriptions and both read the same underlying
records, so neither requires a migration.

Adding seats mid-term is charged pro-rata for the remaining whole months.
Removing them refunds on the same basis. The refund policy has the arithmetic,
and Support should quote it from there rather than estimating.

## When to escalate rather than answer

Anything that looks like data loss, anything where a customer reports seeing
another customer's records, and any question about our own security posture that
goes beyond published documentation goes to Engineering immediately. The first two
are incidents until proven otherwise; the third is answered by a document, not
improvised on a ticket.
