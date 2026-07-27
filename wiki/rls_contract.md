---
name: rls_contract
desc: How persona permissions are enforced in Postgres — the schema split, the view ownership trick, and the per-request protocol the app must follow.
created: 2026-07-26T13:20:40Z
updated: 2026-07-26T13:20:40Z
---

# rls_contract

`infra/roles.sql` is the canonical source; this page is the contract other work
must hold up, and the reasoning that is not obvious from reading the SQL. Read
the file for the policies themselves.

The claim being enforced: the same question asked by two personas returns
different data because Postgres refuses the rest — not because application code
decided to hide it.

## The schema split is load-bearing

Base tables live in schema **`core`**. Views named for those tables live in
**`public`**. The demo's query role has no privilege on `core` at all.

**Anything creating business tables must create them in `core`.** A table
created in `public` would collide with its own persona view and sit outside
every policy — silently unprotected, with nothing to signal it.

`infra/schema.sql` holds that DDL and honours the split. It is DDL only: no
policy, grant, role or view lives there, so the security story stays readable
end to end in one file. The two are mounted as `10_schema.sql` and
`20_roles.sql`, and that order is load-bearing — a policy cannot attach to a
table that does not exist yet.

The tables and the columns the policies depend on: `customers` (needs `status`,
so support can be denied churned accounts), `orders`, `tickets`, `staff` (needs
`team`), and `chunks` (needs `acl`).

`customers.churn_date` is exposed in the persona view **unmasked for both
personas**, which looks like an omission and is not. Support can only ever
reach rows where `status = 'active'`, and the CHECK constraint on that table
makes `churn_date` NULL for exactly those rows — so a persona rule here would
be a rule that can never fire. See `demo_data_contract` for why the column
exists at all.

## Why the views are not `security_invoker`

Postgres has no per-session column privileges. `GRANT SELECT (col)` attaches to
a *role*, and this demo has one query role plus a session variable, so no grant
can express "support may not see `lifetime_value` while the analyst may".

So the persona views mask columns — and they are created **without**
`security_invoker`, which is the whole point. They execute with
`demo_view_owner`'s privileges, so the query role needs no access to `core` and
cannot reach the unmasked column even by writing its own SQL against the base
table. The masked value has no back door, not merely an inconvenient one.

Row filtering is unaffected by that choice, which is the part worth
understanding before changing it: `demo_view_owner` is a plain `NOBYPASSRLS`
role, so base-table policies are genuinely evaluated for it, and the persona
lives in a *session* variable that does not care whose privileges are being
checked. Rows are filtered, then columns are masked, then the result leaves the
database.

Adding `security_invoker = true` to these views would invert that: the query
role would then need base-table grants, and the column guarantee would collapse
to advisory masking.

## Fail closed, in exactly one place

`app.current_persona()` is the only reader of the `app.persona` session
variable. It whitelists `support`/`analyst`; anything unset or unrecognised
collapses to the empty string, which matches no policy. **Unknown persona sees
nothing.**

Do not add a fallback branch, and do not read `current_setting('app.persona')`
in a policy directly. Written the direct way it either raises when the setting
is absent or yields NULL — and the natural "fix" for that NULL is an OR-null
fallback that opens every table to everyone.

The same fail-closed shape applies to `chunks.acl`: `public` is visible to
both personas, `management` to the analyst only, and any other value is
invisible to both.

That policy names the personas explicitly on **both** branches, including the
`public` one, and the redundant-looking half is the important one. Written as a
bare `acl = 'public'`, public chunks are readable with no persona set at all --
the single table where an unset persona still sees rows, contradicting the rule
every other policy keeps. It makes no functional difference, because the app
always sets a persona before it queries; that is exactly what makes it worth
closing, since a rule holding by convention rather than by construction is one
refactor away from being false. Do not simplify it back.

## The per-request protocol the app owes

The query role is `NOLOGIN` — a privilege hat, not an account, so there is no
database credential in the repository. The app connects with its own DSN and
per request:

    BEGIN READ ONLY;
      SET LOCAL ROLE demo_readonly;
      SET LOCAL statement_timeout = '3s';
      SET LOCAL app.persona = 'support';   -- from the signed cookie
      <the model's SQL, ONE statement, extended protocol>
    COMMIT;

Three properties, all required:

- **`READ ONLY`** at transaction level, so nothing can write even if a grant
  were wrong.
- **`SET LOCAL`**, so the hat and the persona die with the transaction and
  cannot leak into the next request on a pooled connection.
- **One statement over the extended protocol.** This is the load-bearing one:
  `SET LOCAL ROLE` is undone by `RESET ROLE`, so generated SQL executed through
  the simple query protocol can chain `; RESET ROLE` and remove the hat. Without
  single-statement enforcement, every other guarantee is bypassable by a
  semicolon.

`SET LOCAL ROLE` changes privileges only. It does **not** change session
settings, so two things do not come along with the hat: role-level `ALTER ROLE
... SET` values (those apply only to a session that *logs in* as the role, which
this one never does — hence the `SET LOCAL` duplicates above), and `search_path`
(the default already includes `public`, where the views live, so this is a
non-issue today — but a session that narrows `search_path` will not find them). Both exist on purpose; the role-level pair is there for
anyone who later gives the role a password for direct `psql` access.

## What "Support sees nothing" actually means

Worth stating plainly, because the natural phrasing of the demo's own acceptance
criterion is looser than the guarantee, and testing the phrasing instead of the
guarantee produces a failing test against a correct system.

Ask both personas a question about management-only material — compensation,
salary bands, bonuses. The Analyst gets chunks carrying the `management` ACL.
The Support persona does **not** get zero chunks. It gets whatever
support-visible documents happen to match the query terms, which for a question
about "salary" and "bonuses" is usually several: an expenses policy, an HR FAQ,
whatever else the corpus holds. Retrieval is still retrieval; RLS is not a
relevance filter.

The guarantee is narrower and stronger than "nothing comes back": **no row whose
ACL the persona does not hold is ever visible to that persona's session**, and
the filtering happens inside Postgres, so the excluded rows never reach the
application at all. Any verification of chunk-level RLS should assert on the
ACLs of what came back, not on the count. Asserting `count == 0` couples the
test to the corpus, and it will fail the moment someone adds a support-visible
document that mentions salaries.

## Verifying it

Superusers and `BYPASSRLS` roles bypass RLS unconditionally. Two consequences:
seeding as the superuser works without fighting policies, and **any check that
connects as a superuser proves nothing** — it will pass against a database with
no policies at all.

One trap specific to this file, worth knowing before editing it: `ALTER VIEW ...
OWNER TO` requires the *incoming* owner to hold `CREATE` on the schema, so
`roles.sql` opens that grant for the five ownership changes and revokes it on the
next line. The steady state holds no `CREATE` anywhere. Audit the end state, not
the midpoint — and if you add a view, keep it inside that window.

`scripts/rls_check.sh` is the executable form of this whole page: it makes every
claim above as an assertion, while hatted, against a live database. Two things
about it are worth knowing before running or extending it. It derives its
expectations from ground-truth queries read as the superuser rather than from
constants, so a seed change cannot masquerade as an RLS failure. And it reports
`PARTIAL` rather than `PASS` while `core.chunks` is empty, falling back to
fixture rows in a rolled-back transaction — because an empty table returns no
rows whatever the policy says, so a chunk assertion against one proves nothing.
`RLS_CHECK_REQUIRE_CORPUS=1` turns that fallback into a failure once ingestion
exists. **Ingestion has now run**, so that fallback should no longer be
reachable on a stack whose `ingest` service has completed: the corpus is 42
chunks from 17 documents, 6 of them `management`, and the chunk policy is
enforced against real rows rather than fixtures. `scripts/doc_lane_check.sh`
asserts the same separation from the application side and refuses to run at all
against an empty table, on the same reasoning.

`rls_check.sh` has been run against a live database and passes its full set of
assertions, so the contract on this page is enforced fact rather than intent.
Getting to that first live run cost two fixes worth remembering, because both
were invisible to static reading: a `docker-compose.yml` mount that prevented
the container from starting at all, and a `core.chunks` policy that failed
*open* rather than closed. Static verification had reported both files clean.
Treat a green static pass as necessary and not sufficient — run the script.

Alongside the live run, the static check that has earned its keep is a
**cross-file one**: parse `schema.sql` and `roles.sql`
together with a real Postgres parser and resolve every column the policies and
views reference against the schema's column lists. A grammar parse alone cannot
see a missing referent — it accepted `roles.sql` while the tables it names did
not exist at all. Run any such check against a deliberately broken copy before
trusting it; a resolver with an alias bug resolves nothing and reports a clean
pass.

Known limits are listed at the end of `infra/roles.sql` rather than here, so
they sit beside the code they qualify: superuser bypass, multi-statement SQL,
aggregate inference, and the fact that chunk RLS enforces whatever `acl` value
ingestion wrote.

## Two things the protocol needs that reading it does not reveal

Both were found by running `scripts/sql_lane_check.sh` against a live server,
after static review and a passing unit suite had endorsed the broken code.

**A failed statement aborts the transaction, so a retry needs a savepoint.**
Core spec §3 allows the SQL lane one bounded retry on a Postgres error. Without
help that retry cannot work at all: once a statement fails, PostgreSQL answers
everything until the end of the transaction block with `current transaction is
aborted, commands ignored`, so the *corrected* SQL fails too, with an error that
has nothing to do with the correction. Wrapping each caller statement in its own
`SAVEPOINT` (released on success, rolled back to on error) makes an attempt
recoverable without abandoning the transaction — which matters because
abandoning it would mean re-establishing the whole hat, and `ROLLBACK TO
SAVEPOINT` is one of the few commands an aborted transaction still accepts.
`app/src/db.ts` does this for every statement, so any lane inherits it.

**`::regclass` performs a schema permission check; a catalog join does not.**
Reading column comments for the prompt via `'core.customers'::regclass` fails
under the hat with `permission denied for schema core` — the query role is
denied `core` by design, and the cast checks that grant. Joining `pg_class` to
`pg_namespace` on `nspname = 'core'` reads the same catalog rows and is allowed,
because `pg_description` and friends are world-readable. The comments were never
the privileged thing; naming the schema in a cast was.

**Retrieval reads `public.chunks`, never `core.chunks`.** The same denial that
breaks `::regclass` breaks the document lane's two queries: `demo_readonly` holds
no `USAGE` on schema `core`, so naming the base table fails with `permission
denied for schema core` (SQLSTATE 42501) before any policy is consulted. The
`public.chunks` persona view is the way in, exactly as for the four business
tables, and `roles.sql` sets the role's `search_path` to `public` for this
reason. The view deliberately exposes `embedding` and `tsv` alongside the
display columns, because a lane that could not reach them would have to run
privileged and re-filter afterwards — the design this whole contract exists to
avoid.

The general shape is the one this page's verification section already argues,
now with three more instances: a static check reaches the reference, never the
other side of it. All three are *runtime privilege and transaction state*, and
neither a parser nor a unit test with a fake session can see them.
