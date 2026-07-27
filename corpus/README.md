# corpus/

The document lane's source material: 17 hand-written fake documents for a
fictional company, **Meridian**, which sells the Atlas product line and the
Beacon Support Plan.

These are inputs, not prose about the demo. `scripts/ingest.ts` reads every
`*.md` file in this directory except this README, splits it on `##` headings,
embeds each chunk locally, and inserts it into `core.chunks`.

## The front-matter contract

Every document starts with YAML front matter carrying exactly three keys:

```yaml
---
doc_id: refund-policy
title: Refund Policy
acl: public
---
```

- **`doc_id`** — kebab-case, and equal to the filename stem. A citation shown
  in the UI can therefore be traced back to a file by eye, with no lookup
  table.
- **`title`** — the human-readable citation, stored on every chunk from this
  document.
- **`acl`** — `public` or `management`, and nothing else. The set is not a
  convention here; it is the `CHECK` constraint on `core.chunks.acl`, so a
  fourth value fails at insert time rather than silently becoming invisible.

Text before the first `##` heading is the document preamble and ingests with a
NULL `section`.

## Why `acl` is not access control in this directory

Two documents carry `acl: management` — `compensation-policy` and
`meeting-notes-2026-06-18-leadership-comp-review`. Nothing about the files
themselves is protected: they are plain text in a public git repository, and
anyone reading the repo can read them.

The enforcement happens after ingestion. Each chunk lands in `core.chunks` with
its `acl`, and the row policy in `infra/roles.sql` makes a `management` chunk
unreadable to the support persona *inside Postgres*. Retrieval cannot leak what
the role cannot see, because the row never leaves the database — which is the
point the core profile exists to make (core spec §4).

So `acl` in this front matter is a **classification**, and `infra/roles.sql` is
the **enforcement**. Do not add a second enforcement layer in the application;
that would hide whether the database one works.

## The facts these documents must agree with

The corpus is only useful if it agrees with `infra/seed.sql`. Where a document
states a figure the database also knows — headcount, product names, the support
SLA — that figure comes from the project wiki's `demo_data_contract` page,
which is the contract for both artifacts. Do not re-derive numbers by reading
`seed.sql` by hand, and do not invent a product, region, segment, or ticket
category outside these sets:

- Products: Atlas Core, Atlas Insights, Atlas Connect, Beacon Support Plan
- Regions: UK, DACH, Nordics, Benelux, Iberia
- Customer segments: SMB, Mid-Market, Enterprise
- Ticket categories: Billing, Bug, How-to, Outage
- Teams: Support, Sales, Engineering, Finance, Leadership

"Meridian" is a corpus-only name: no column in the database holds the vendor's
own name, so nothing can contradict it.

## Two things these documents deliberately do not say

**No document states how the support SLA is actually performing.** The policy
promises a target; whether the target is met is a measurement, and measurement
is the SQL lane's job. A corpus that already contained the answer would make
acceptance criterion §10.3 a single-lane question and prove nothing about
synthesis.

**No document ranks regions by churn.** Acceptance criterion §10.1 asks which
region churned most last quarter, and that answer must come from a query. If a
meeting note recorded the ranking, the document lane could answer from text and
the routing demo would be a fiction. Regions are named freely; the ranking
appears nowhere.

## The SLA is a resolution target, not a response-time target

`core.tickets` records `opened` and `closed` and has no first-contact column.
A document promising how quickly Meridian *replies* would promise something the
database cannot measure, so the support policy promises resolution: 95% of
tickets resolved within 48 hours. Keep it that way — the phrasing is load-
bearing for §10.3.
