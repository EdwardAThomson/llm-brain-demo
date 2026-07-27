---
name: demo_data_contract
desc: The figures the seeded database embodies, which the document corpus must quote verbatim for the cross-lane questions to work.
created: 2026-07-26T13:49:27Z
updated: 2026-07-26T13:49:27Z
---

# demo_data_contract

The two lanes only look intelligent together if they agree. The SQL lane reads
`infra/seed.sql`; the document lane reads `corpus/`. Every acceptance criterion
that spans both is really a question about whether those two artifacts were
written against the same set of facts.

This page is that set of facts. It is the contract, not a summary of one: the
corpus must quote these figures verbatim, and anything that regenerates the
seed must keep producing them.

## Where the numbers come from

`scripts/seed.py` generates `infra/seed.sql` offline and the output is
committed, so the database is byte-identical on every machine. The generator is
standard-library only and seeded with `random.Random(20260701)`; the calendar
is pinned to a `TODAY = 2026-07-01` constant rather than the wall clock, which
is what makes "last quarter" a fixed window instead of a moving one.

**Last quarter means 1 April – 30 June 2026.** Any query, document, or test
that says "last quarter" means those dates.

## Churn — acceptance criterion 1

"Which region had the most churned customers last quarter?"

| Region  | Churned in 2026 Q2 |
|---------|--------------------|
| DACH    | 24                 |
| UK      | 8                  |
| Nordics | 5                  |
| Benelux | 4                  |
| Iberia  | 3                  |

The answer is **DACH**, at three times the runner-up. Two properties of that
margin are deliberate and worth preserving if the data is ever regenerated:

- **It is a spike, not a size effect.** The three preceding quarters are flat
  across regions (each region loses 2–4 accounts per quarter), so DACH's Q2 is
  visibly anomalous rather than a large region behaving normally.
- **UK is the largest region** (160 accounts against DACH's 120). If the
  biggest region also churned most, the question would be answerable by
  guessing, and the demo would prove nothing about querying.

Churn is dated by `customers.churn_date`, which is NULL for active accounts and
CHECK-constrained to be present exactly when `status = 'churned'`.
`signup_date` says when an account opened and cannot answer a churn question.

## Support SLA — acceptance criterion 3

"Are we meeting the response times promised in the support policy?"

- The corpus support policy promises **95% of tickets resolved within 48
  hours**.
- The data delivers **765 of 855 resolved tickets, 89.5%**.
- A further **45 tickets are still open** (`closed IS NULL`) and must be
  excluded from any average rather than counted as zero.

The honest answer is "close, but not meeting it" — which is the point. A demo
where the documented promise and the measured reality agree needs only one
lane; the gap is what forces a genuine cross-lane synthesis.

**The SLA has to be a resolution SLA, not a first-response SLA.**
`core.tickets` records `opened` and `closed` and has no first-response column,
so a corpus document promising a first-response time would be promising
something the database cannot measure.

## Shared vocabulary

Products, quoted identically in both lanes:
**Atlas Core**, **Atlas Insights**, **Atlas Connect**, **Beacon Support Plan**.

Regions: UK, DACH, Nordics, Benelux, Iberia.
Ticket categories: Billing, Bug, How-to, Outage.
Teams: Support (12 of the 30 staff), Sales, Engineering, Finance, Leadership.

Volumes: 500 customers, 2,000 orders, 900 tickets, 30 staff.

## Internal consistency the data already guarantees

Worth knowing before writing a document or a test that contradicts it:

- `customers.lifetime_value` is exactly the sum of that customer's **completed**
  orders — not an independent number, so the revenue column and the order rows
  cannot disagree.
- No order or ticket falls outside its customer's active life: nothing is dated
  before signup, and a churned account stops transacting on its churn date.
- All identifiers are explicit integers with no identity columns, because the
  seed is committed and must load identically everywhere.

## The corpus, and what its shape forces on ingestion

`corpus/` holds 17 hand-written documents — 15 classified `public`, 2
`management`. The front-matter contract (`doc_id`, `title`, `acl`) is stated in
`corpus/README.md`, which is the canonical copy; `acl` takes its allowed values
from the `CHECK` on `core.chunks.acl`, so classification and enforcement cannot
drift apart.

Two things the corpus deliberately does **not** contain, both load-bearing:

- **No statement of how the support SLA is performing.** The corpus carries the
  promise (95% resolved within 48 hours); the measurement is the SQL lane's job.
  A corpus containing the answer makes acceptance criterion 3 a single-lane
  question.
- **No ranking of regions by churn.** Acceptance criterion 1 must be answerable
  only by query. Regions are named freely; the ranking appears nowhere.

**Measured shape, which constrains any chunker:** 76 `##` sections, median ~140
tokens, maximum ~397. Every section sits *below* the ~400–600 token target
window. Heading-aware chunking therefore means boundaries fall on headings, not
that each heading becomes a chunk — an implementation must **pack** consecutive
sections up to the window and split only a section that overflows it. Expect on
the order of 25–35 rows in `core.chunks`, not 76.

## The one untested assumption

`seed.sql` loads as `30_seed.sql`, *after* `20_roles.sql` has put every table
under `FORCE ROW LEVEL SECURITY` with SELECT-only policies. It works because
initdb runs as a superuser, and superusers bypass RLS. That reasoning has never
been executed against a live server. If it is wrong, the container comes up
with empty tables and no error anyone reads — check it first on any machine
that can run `docker compose up`.
