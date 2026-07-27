#!/usr/bin/env bash
#
# rls_check.sh -- prove that the personas are separated by Postgres, not by us.
#
# Core spec §3 claims the demo's access control is enforced in the database:
# the same query, asked by two personas, returns different rows and different
# columns because Postgres refuses the rest. This script is the evidence for
# that claim. It runs one query text per assertion and shows both personas'
# answers side by side, so the difference is visible rather than merely
# asserted.
#
# Usage:
#
#     scripts/rls_check.sh                 # against a running `docker compose up`
#     RLS_CHECK_DSN=postgres://... scripts/rls_check.sh
#     RLS_CHECK_REQUIRE_CORPUS=1 scripts/rls_check.sh   # demand real chunks
#
# Exit status: 0 all assertions passed, 1 at least one failed, 2 the check
# could not be run at all (no client, no server, no schema, no data). A 2 is
# not a pass and not a failure -- it means nothing was proven.
#
# ---------------------------------------------------------------------------
# Three things to understand before trusting or editing this script
# ---------------------------------------------------------------------------
#
# 1. A SUPERUSER CONNECTION PROVES NOTHING. Superusers and BYPASSRLS roles skip
#    row policies unconditionally, so a check that connects as one passes
#    against a database with no policies at all. The compose file connects as
#    POSTGRES_USER (default `brain`), which *is* the initdb superuser -- so
#    every assertion below is made while wearing the hat:
#
#        BEGIN READ ONLY; SET LOCAL ROLE demo_readonly; SET LOCAL app.persona =
#
#    `SET ROLE` is what drops the bypass: afterwards `current_user` is
#    demo_readonly, which is NOSUPERUSER NOBYPASSRLS, and policies are really
#    evaluated. The unhatted superuser connection is still used, for exactly
#    one purpose: reading ground truth -- the totals the personas are then
#    required *not* to reach.
#
# 2. EXPECTED VALUES ARE DERIVED, NOT HARDCODED. Every expectation comes from a
#    ground-truth query in section 1 below, never from a constant transcribed
#    out of infra/seed.sql. Hardcoded counts turn a seed change into a
#    mysterious RLS failure, and couple this file to figures it has no reason
#    to know.
#
# 3. core.chunks IS EMPTY UNTIL scripts/ingest.ts HAS RUN. Ingestion is the
#    *last* item of Phase 2; this check is the second-to-last. So on a fresh
#    `docker compose up` the chunk half of this script has no rows to filter --
#    not because anything is broken, but because the corpus is not in yet.
#    Rather than skip the most interesting policy in the file, the chunk
#    section then inserts two fixture rows inside a transaction it ROLLS BACK,
#    and says so loudly:
#
#      - chunks present  -> assertions run against the real corpus.
#      - chunks empty    -> assertions run against rolled-back fixtures, and
#                           the run is labelled PARTIAL. The database is left
#                           exactly as it was found.
#
#    Fixtures prove the *policy*, which is what this item is about. They do not
#    prove that ingestion wrote sane `acl` values -- that is acceptance.sh's
#    job. Set RLS_CHECK_REQUIRE_CORPUS=1 to turn fixture mode into a failure
#    once ingestion exists.
#
# ---------------------------------------------------------------------------

set -uo pipefail
# Deliberately not `set -e`: several assertions expect a psql command to fail
# (permission denied, read-only transaction, statement timeout), and the exit
# status is the thing being tested.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
COMPOSE_FILE="$REPO_ROOT/infra/docker-compose.yml"

PASSED=0
FAILED=0
PARTIAL=""

# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------

ok()   { printf '  ok    %s\n' "$1"; PASSED=$((PASSED + 1)); }
note() { printf '  note  %s\n' "$1"; }
head2() { printf '\n%s\n' "$1"; }

bad() {
    # $1 what was being checked, $2 expected, $3 actual
    printf '  FAIL  %s\n        expected: %s\n        actual:   %s\n' \
        "$1" "$2" "${3:-<nothing -- the query produced no output>}"
    FAILED=$((FAILED + 1))
}

die() { printf '\nrls_check: %s\n' "$1" >&2; exit 2; }

# eq <label> <expected> <actual>
eq() {
    if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1" "$2" "$3"; fi
}

# ---------------------------------------------------------------------------
# Connection
# ---------------------------------------------------------------------------
#
# Two ways in, tried in order:
#
#   * a local psql against the port compose publishes on loopback;
#   * `docker compose exec -T db psql`, for a host that runs the stack but has
#     no client installed (which is the common case on a demo machine).
#
# Note on DATABASE_URL: the compose file sets it to a DSN whose host is `db`,
# which only resolves *inside* the compose network. It is deliberately not used
# as a default here -- it would fail confusingly from the host. Pass
# RLS_CHECK_DSN if the defaults are wrong.

if [[ -f "$REPO_ROOT/.env" ]]; then
    # Pick up POSTGRES_* the same way compose does, so this script and the
    # stack agree about the credentials without repeating them.
    set -a
    # shellcheck disable=SC1091  # optional, generated per-machine, not in git
    . "$REPO_ROOT/.env"
    set +a
fi

PG_USER="${POSTGRES_USER:-brain}"
PG_DB="${POSTGRES_DB:-brain}"
PG_PASSWORD="${POSTGRES_PASSWORD:-brain}"
PG_HOST="${POSTGRES_HOST:-127.0.0.1}"
PG_PORT="${POSTGRES_PORT:-5432}"

DSN="${RLS_CHECK_DSN:-postgres://${PG_USER}:${PG_PASSWORD}@${PG_HOST}:${PG_PORT}/${PG_DB}}"

MODE=""
if command -v psql >/dev/null 2>&1; then
    MODE="psql"
elif command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    MODE="compose"
else
    die "no psql and no working 'docker compose' -- cannot reach a database.
       Install postgresql-client, or start the stack with
       'docker compose -f infra/docker-compose.yml up -d' on a host with Docker."
fi

# run_psql: SQL on stdin, combined stdout+stderr on stdout, psql's exit status
# preserved. -X ignores ~/.psqlrc (someone else's settings must not change what
# this proves), -q -t -A give bare parseable values, and ON_ERROR_STOP makes a
# failing statement a failing command.
run_psql() {
    case "$MODE" in
        psql)
            PGPASSWORD="$PG_PASSWORD" psql -qtAX -v ON_ERROR_STOP=1 "$DSN" 2>&1
            ;;
        compose)
            docker compose -f "$COMPOSE_FILE" exec -T db \
                psql -qtAX -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" 2>&1
            ;;
    esac
}

# ground <<'SQL' ... SQL -- a single value read as the superuser. Ground truth
# only; never an assertion about what a persona can see.
ground() { run_psql | tr -d '[:space:]'; }

# hatted <persona> <<'SQL' ... SQL
#
# Wraps one statement in the per-request protocol the app itself owes (see the
# rls_contract wiki page): read-only transaction, privileges dropped to
# demo_readonly, statement timeout, persona in a SET LOCAL so it dies with the
# transaction and cannot leak onto a pooled connection.
#
# Pass an empty persona to leave app.persona unset -- that is the fail-closed
# case, and it has to be a real absence rather than an empty string, so the
# SET is omitted entirely.
hatted() {
    local persona="$1" body
    body="$(cat)"
    {
        cat <<'SQL'
BEGIN READ ONLY;
SET LOCAL ROLE demo_readonly;
SET LOCAL statement_timeout = '3s';
SQL
        if [[ -n "$persona" ]]; then
            printf "SET LOCAL app.persona = '%s';\n" "$persona"
        fi
        printf '%s\n' "$body"
        printf '%s\n' 'COMMIT;'
    } | run_psql
}

# value <persona> <<'SQL' -- one scalar, whitespace stripped.
value() { hatted "$1" | tr -d '[:space:]'; }

# refused <label> <persona> <expected-error-regex> <<'SQL'
#
# Asserts the statement FAILS *and* that the message says why we believe it
# fails. Both halves matter: a statement that fails for an unrelated reason
# would otherwise be scored as a working security control.
#
# The pattern is an extended regex, usually an alternation, because two
# independent guards can each refuse the same statement and which one fires
# first is a server implementation detail worth not depending on: a write while
# hatted violates both the missing grant and the read-only transaction.
refused() {
    local label="$1" persona="$2" want="$3" out status
    out="$(hatted "$persona")"
    status=$?
    if [[ $status -eq 0 ]]; then
        bad "$label" "the statement is refused (/$want/)" "it succeeded"
    elif ! printf '%s' "$out" | grep -qiE "$want"; then
        bad "$label" "refused, with a message matching /$want/" \
            "$(printf '%s' "$out" | tr '\n' ' ')"
    else
        ok "$label"
    fi
}

# ---------------------------------------------------------------------------
# 0. Preflight -- fail with a directive message, never a stack trace
# ---------------------------------------------------------------------------

printf 'rls_check: two personas, one query text, Postgres deciding.\n'
printf 'connection: %s\n' "$([[ $MODE == psql ]] && printf 'psql -> %s' "${DSN//:$PG_PASSWORD@/:***@}" || printf 'docker compose exec db psql')"

alive="$(printf 'SELECT 1;\n' | ground)"
[[ "$alive" == "1" ]] || die "cannot query the database.
       Is the stack up? 'docker compose -f infra/docker-compose.yml ps'
       Tried: ${DSN//:$PG_PASSWORD@/:***@}
       psql said: $alive"

missing="$(ground <<'SQL'
SELECT string_agg(t.name, ', ')
  FROM (VALUES ('customers'), ('orders'), ('tickets'), ('staff'), ('chunks')) AS t(name)
 WHERE to_regclass('core.' || t.name) IS NULL;
SQL
)"
[[ -z "$missing" ]] || die "schema not loaded -- core tables absent: $missing
       infra/schema.sql runs as 10_schema.sql on first start only. If the
       volume predates it: 'docker compose -f infra/docker-compose.yml down -v'
       then up again."

roles_missing="$(ground <<'SQL'
SELECT string_agg(t.name, ', ')
  FROM (VALUES ('demo_readonly'), ('demo_view_owner')) AS t(name)
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = t.name);
SQL
)"
[[ -z "$roles_missing" ]] || die "infra/roles.sql has not been applied -- missing roles: $roles_missing"

has_fn="$(ground <<'SQL'
SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'app' AND p.proname = 'current_persona';
SQL
)"
[[ "$has_fn" == "1" ]] || die "app.current_persona() is absent; every policy depends on it"

# ---------------------------------------------------------------------------
# 1. Ground truth, read as the superuser
# ---------------------------------------------------------------------------
#
# This is also the first real finding of the script: these counts are what a
# superuser connection sees, which is *everything*. If the numbers below and
# the persona numbers further down were ever equal, the policies would not be
# running.

TOTAL_CUSTOMERS="$(ground <<'SQL'
SELECT count(*) FROM core.customers;
SQL
)"
ACTIVE_CUSTOMERS="$(ground <<'SQL'
SELECT count(*) FROM core.customers WHERE status = 'active';
SQL
)"
TOTAL_ORDERS="$(ground <<'SQL'
SELECT count(*) FROM core.orders;
SQL
)"
ACTIVE_ORDERS="$(ground <<'SQL'
SELECT count(*) FROM core.orders o
 WHERE EXISTS (SELECT 1 FROM core.customers c
                WHERE c.id = o.customer_id AND c.status = 'active');
SQL
)"
TOTAL_TICKETS="$(ground <<'SQL'
SELECT count(*) FROM core.tickets;
SQL
)"
TOTAL_STAFF="$(ground <<'SQL'
SELECT count(*) FROM core.staff;
SQL
)"
SUPPORT_STAFF="$(ground <<'SQL'
SELECT count(*) FROM core.staff WHERE team = 'Support';
SQL
)"
TOTAL_CHUNKS="$(ground <<'SQL'
SELECT count(*) FROM core.chunks;
SQL
)"

[[ "$TOTAL_CUSTOMERS" =~ ^[0-9]+$ ]] || die "could not read ground truth: '$TOTAL_CUSTOMERS'"
[[ "$TOTAL_CUSTOMERS" -gt 0 ]] || die "core.customers is empty -- infra/seed.sql never loaded.
       It runs as 30_seed.sql on first start only; recreate the volume with
       'docker compose -f infra/docker-compose.yml down -v' and up again."
[[ "$ACTIVE_CUSTOMERS" -lt "$TOTAL_CUSTOMERS" ]] || die "every customer is active, so the
       churned-account rule cannot be observed. The seed is supposed to contain
       churned customers -- check infra/seed.sql."

printf '\nground truth (superuser, no policies apply):\n'
printf '  customers %s of which active %s | orders %s | tickets %s | staff %s of which Support %s | chunks %s\n' \
    "$TOTAL_CUSTOMERS" "$ACTIVE_CUSTOMERS" "$TOTAL_ORDERS" "$TOTAL_TICKETS" \
    "$TOTAL_STAFF" "$SUPPORT_STAFF" "$TOTAL_CHUNKS"

# ---------------------------------------------------------------------------
# 2. Fail closed: no persona, or an unrecognised one, sees nothing
# ---------------------------------------------------------------------------

head2 'fail closed -- an unset or unknown persona reaches no row'

# Said plainly, because "0 rows returned" is exactly what an empty table returns
# too: while the corpus is not ingested, the two `chunks` lines below pass
# without proving anything. The fixture section further down is what actually
# exercises the chunk policy until then.
if [[ "$TOTAL_CHUNKS" -eq 0 ]]; then
    note "core.chunks is empty, so the two chunks lines here pass vacuously --"
    note "an empty table returns no rows whatever the policy says."
fi

for tbl in customers orders tickets staff chunks; do
    got="$(value '' <<SQL
SELECT count(*) FROM $tbl;
SQL
)"
    eq "no persona set: $tbl returns 0 rows" "0" "$got"
done

for tbl in customers orders tickets staff chunks; do
    got="$(value 'root' <<SQL
SELECT count(*) FROM $tbl;
SQL
)"
    eq "persona 'root' (unrecognised): $tbl returns 0 rows" "0" "$got"
done

# ---------------------------------------------------------------------------
# 3. The headline claim: one query text, two personas, different rows
# ---------------------------------------------------------------------------

head2 'row filtering -- the same query, asked by each persona'

sup_customers="$(value support <<'SQL'
SELECT count(*) FROM customers;
SQL
)"
ana_customers="$(value analyst <<'SQL'
SELECT count(*) FROM customers;
SQL
)"

printf '        SELECT count(*) FROM customers  ->  support %s | analyst %s | superuser %s\n' \
    "$sup_customers" "$ana_customers" "$TOTAL_CUSTOMERS"

if [[ "$sup_customers" == "$ana_customers" ]]; then
    bad "the two personas see different numbers of customers" \
        "support < analyst" "both saw $sup_customers"
else
    ok "the two personas see different numbers of customers"
fi
eq "support sees exactly the active customers" "$ACTIVE_CUSTOMERS" "$sup_customers"
eq "analyst sees every customer" "$TOTAL_CUSTOMERS" "$ana_customers"

got="$(value support <<'SQL'
SELECT count(*) FROM customers WHERE status <> 'active';
SQL
)"
eq "support cannot reach a churned account by naming it" "0" "$got"

# Orders carry no status of their own: their policy defers to the customer
# policy through an EXISTS on core.customers, which is itself under RLS. So
# this assertion is really testing that policy composition works.
sup_orders="$(value support <<'SQL'
SELECT count(*) FROM orders;
SQL
)"
ana_orders="$(value analyst <<'SQL'
SELECT count(*) FROM orders;
SQL
)"
printf '        SELECT count(*) FROM orders     ->  support %s | analyst %s | superuser %s\n' \
    "$sup_orders" "$ana_orders" "$TOTAL_ORDERS"
eq "support sees only orders of customers it may see" "$ACTIVE_ORDERS" "$sup_orders"
eq "analyst sees every order" "$TOTAL_ORDERS" "$ana_orders"

got="$(value support <<'SQL'
SELECT count(*) FROM orders o
 WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = o.customer_id);
SQL
)"
eq "no order support can see is orphaned from a customer it can see" "0" "$got"

sup_staff="$(value support <<'SQL'
SELECT count(*) FROM staff;
SQL
)"
ana_staff="$(value analyst <<'SQL'
SELECT count(*) FROM staff;
SQL
)"
printf '        SELECT count(*) FROM staff      ->  support %s | analyst %s | superuser %s\n' \
    "$sup_staff" "$ana_staff" "$TOTAL_STAFF"
eq "support sees its own team's roster only" "$SUPPORT_STAFF" "$sup_staff"
eq "analyst sees the whole org chart" "$TOTAL_STAFF" "$ana_staff"

got="$(value support <<'SQL'
SELECT count(*) FROM staff WHERE team <> 'Support';
SQL
)"
eq "support reaches no one outside its team" "0" "$got"

# Tickets are open to both personas on purpose: the cross-lane demo beat needs
# both to reach ticket timings. Asserted so that a future "tightening" which
# would quietly break that demo shows up here as a failure.
sup_tickets="$(value support <<'SQL'
SELECT count(*) FROM tickets;
SQL
)"
ana_tickets="$(value analyst <<'SQL'
SELECT count(*) FROM tickets;
SQL
)"
eq "tickets stay open to support (the cross-lane demo needs them)" "$TOTAL_TICKETS" "$sup_tickets"
eq "tickets stay open to analyst" "$TOTAL_TICKETS" "$ana_tickets"

# ---------------------------------------------------------------------------
# 4. Column masking, and the absence of a back door
# ---------------------------------------------------------------------------

head2 'column masking -- and no way around it'

got="$(value support <<'SQL'
SELECT count(*) FROM customers WHERE lifetime_value IS NOT NULL;
SQL
)"
eq "lifetime_value is empty for support, on every row it can see" "0" "$got"

got="$(value analyst <<'SQL'
SELECT count(*) FROM customers WHERE lifetime_value IS NULL;
SQL
)"
eq "lifetime_value is populated for analyst, on every row" "0" "$got"

# The masking direction is deliberate and reads backwards at first glance:
# support is the persona that actually contacts people, so it gets the real
# address; the analyst aggregates and gets a masked one.
got="$(value support <<'SQL'
SELECT count(*) FROM customers WHERE email LIKE '_***@%';
SQL
)"
eq "support sees real email addresses (it is the persona that contacts people)" "0" "$got"

got="$(value analyst <<'SQL'
SELECT count(*) FROM customers WHERE email NOT LIKE '_***@%';
SQL
)"
eq "analyst sees only masked email addresses" "0" "$got"

# This is the assertion that makes the masking a guarantee rather than a
# suggestion: the views are not security_invoker, so the query role has no
# privilege on the base table and cannot simply read around them.
refused "the base table is unreachable: SELECT FROM core.customers is denied" \
        support "permission denied" <<'SQL'
SELECT count(*) FROM core.customers;
SQL

refused "core.chunks is unreachable too, so retrieval cannot read around the acl" \
        analyst "permission denied" <<'SQL'
SELECT count(*) FROM core.chunks;
SQL

# ---------------------------------------------------------------------------
# 5. Read-only, and the statement timeout
# ---------------------------------------------------------------------------

head2 'the hat is read-only, and it cannot run forever'

# Two independent reasons this must fail -- no write grant, and a read-only
# transaction. Either alone would do; the message tells us which fired.
out="$(hatted support <<'SQL'
UPDATE customers SET name = 'rls_check should never land this';
SQL
)"
if [[ $? -eq 0 ]]; then
    bad "a write through the persona view is refused" "an error" "the UPDATE succeeded"
else
    ok "a write through the persona view is refused"
    note "refusal was: $(printf '%s' "$out" | grep -oiE 'permission denied[^"]*|read-only transaction' | head -1)"
fi

refused "a write to the base table is refused" support \
        "permission denied|read-only transaction" <<'SQL'
INSERT INTO core.customers (id, name, email, segment, region, signup_date, status)
VALUES (-1, 'x', 'x@example.com', 'smb', 'UK', '2020-01-01', 'active');
SQL

# The role-level caps only bind a session that logs in as the role -- which
# this one never does, since demo_readonly is NOLOGIN. They are asserted
# anyway because they are the safety net if anyone ever gives it a password.
got="$(ground <<'SQL'
SELECT count(*) FROM pg_roles
 WHERE rolname = 'demo_readonly'
   AND rolconfig @> ARRAY['statement_timeout=3s']
   AND rolconfig @> ARRAY['default_transaction_read_only=on'];
SQL
)"
eq "demo_readonly carries the spec's caps as role-level settings" "1" "$got"

# And the mechanism itself, proven rather than assumed. 500ms/2s instead of the
# protocol's 3s/4s purely to keep the script quick; the value under test is the
# SET LOCAL, not the number.
out="$(
    {
        cat <<'SQL'
BEGIN READ ONLY;
SET LOCAL ROLE demo_readonly;
SET LOCAL statement_timeout = '500ms';
SET LOCAL app.persona = 'analyst';
SELECT pg_sleep(2);
COMMIT;
SQL
    } | run_psql
)"
if [[ "$out" == *"canceling statement due to statement timeout"* ]]; then
    ok "statement_timeout actually cancels a long query"
else
    bad "statement_timeout actually cancels a long query" \
        "cancelled with a timeout error" "$(printf '%s' "$out" | tr '\n' ' ')"
fi

# ---------------------------------------------------------------------------
# 6. chunks -- document permissions as a row policy
# ---------------------------------------------------------------------------
#
# The core profile's upgrade over the hosted one: the management-only
# compensation policy is not retrieved-then-hidden, it is never returned. See
# the header for why this section may run against fixtures.

head2 'chunk-level RLS -- the management-only document'

MGMT_CHUNKS="$(ground <<'SQL'
SELECT count(*) FROM core.chunks WHERE acl = 'management';
SQL
)"
PUBLIC_CHUNKS="$(ground <<'SQL'
SELECT count(*) FROM core.chunks WHERE acl = 'public';
SQL
)"

if [[ "$TOTAL_CHUNKS" -gt 0 && "$MGMT_CHUNKS" -gt 0 ]]; then
    sup_chunks="$(value support <<'SQL'
SELECT count(*) FROM chunks;
SQL
)"
    ana_chunks="$(value analyst <<'SQL'
SELECT count(*) FROM chunks;
SQL
)"
    printf '        SELECT count(*) FROM chunks     ->  support %s | analyst %s | superuser %s\n' \
        "$sup_chunks" "$ana_chunks" "$TOTAL_CHUNKS"
    eq "support sees the public chunks and no others" "$PUBLIC_CHUNKS" "$sup_chunks"
    eq "analyst sees every chunk" "$TOTAL_CHUNKS" "$ana_chunks"

    got="$(value support <<'SQL'
SELECT count(*) FROM chunks WHERE acl = 'management';
SQL
)"
    eq "the management-only document is invisible to support, even when named" "0" "$got"

    got="$(value analyst <<'SQL'
SELECT count(*) FROM chunks WHERE acl = 'management';
SQL
)"
    eq "the management-only document is visible to analyst" "$MGMT_CHUNKS" "$got"
else
    if [[ -n "${RLS_CHECK_REQUIRE_CORPUS:-}" ]]; then
        bad "core.chunks holds an ingested corpus with a management-only document" \
            "chunks with acl='management' present" \
            "total=$TOTAL_CHUNKS management=$MGMT_CHUNKS (run scripts/ingest.ts)"
    else
        PARTIAL="chunk policy proven against fixtures, not the ingested corpus"
        note "core.chunks has $TOTAL_CHUNKS rows and $MGMT_CHUNKS management rows."
        note "Expected before scripts/ingest.ts has run -- ingestion is the next"
        note "checklist item. Falling back to two fixture rows in a rolled-back"
        note "transaction, which tests the policy without touching your data."
        note "Set RLS_CHECK_REQUIRE_CORPUS=1 to require the real corpus instead."

        # One transaction, rolled back: insert the fixtures as superuser (which
        # is also why FORCE ROW LEVEL SECURITY does not block the insert), then
        # put the hat on and read them back through the policy. `tsv` is a
        # generated column and must not be inserted. The embedding is a real
        # vector(384) built with array_fill, not a 384-element literal.
        fixture_out="$(run_psql <<'SQL'
BEGIN;
INSERT INTO core.chunks (id, doc_id, title, section, acl, content, embedding) VALUES
  (-1001, 'rls_check_fixture', 'Public fixture', 'body', 'public',
   'A public fixture row inserted by rls_check.sh and rolled back.',
   array_fill(0::real, ARRAY[384])::vector),
  (-1002, 'rls_check_fixture', 'Management fixture', 'body', 'management',
   'A management-only fixture row inserted by rls_check.sh and rolled back.',
   array_fill(0::real, ARRAY[384])::vector);
SET LOCAL ROLE demo_readonly;
SET LOCAL app.persona = 'support';
SELECT 'support=' || count(*) FROM chunks WHERE doc_id = 'rls_check_fixture';
SET LOCAL app.persona = 'analyst';
SELECT 'analyst=' || count(*) FROM chunks WHERE doc_id = 'rls_check_fixture';
SET LOCAL app.persona = 'support';
SELECT 'support_mgmt=' || count(*) FROM chunks
 WHERE doc_id = 'rls_check_fixture' AND acl = 'management';
RESET ROLE;
ROLLBACK;
SQL
)"
        f_support="$(printf '%s' "$fixture_out" | sed -n 's/^support=//p' | tr -d '[:space:]')"
        f_analyst="$(printf '%s' "$fixture_out" | sed -n 's/^analyst=//p' | tr -d '[:space:]')"
        f_sup_mgmt="$(printf '%s' "$fixture_out" | sed -n 's/^support_mgmt=//p' | tr -d '[:space:]')"

        eq "fixtures: support sees the public row only" "1" "$f_support"
        eq "fixtures: analyst sees both rows" "2" "$f_analyst"
        eq "fixtures: the management row is invisible to support" "0" "$f_sup_mgmt"

        left="$(ground <<'SQL'
SELECT count(*) FROM core.chunks WHERE doc_id = 'rls_check_fixture';
SQL
)"
        eq "fixtures left no trace (the transaction rolled back)" "0" "$left"
    fi
fi

# ---------------------------------------------------------------------------
# 7. The known limit, demonstrated rather than described
# ---------------------------------------------------------------------------
#
# Not scored. This is why the app must send exactly one statement over the
# extended protocol: `SET LOCAL ROLE` is undone by `RESET ROLE`, so any path
# that lets generated SQL carry a semicolon can take the hat off. Showing it
# working is more convincing than a comment claiming it would.

head2 'known limit, shown working (informational -- not an assertion)'

escaped="$(run_psql <<'SQL'
BEGIN READ ONLY;
SET LOCAL ROLE demo_readonly;
SET LOCAL app.persona = 'support';
RESET ROLE;
SELECT count(*) FROM core.customers;
COMMIT;
SQL
)"
escaped="$(printf '%s' "$escaped" | tr -d '[:space:]')"
if [[ "$escaped" == "$TOTAL_CUSTOMERS" ]]; then
    note "appending 'RESET ROLE' to the batch took the hat back off and returned all"
    note "$escaped customers. This is expected, and it is exactly why the SQL lane must"
    note "send ONE statement over the extended protocol. Nothing above is weakened;"
    note "everything above is bypassable if that rule is not enforced in the app."
else
    note "RESET ROLE in the same batch did not restore superuser visibility (got"
    note "'$escaped', all rows would be $TOTAL_CUSTOMERS). Server config may differ"
    note "from the assumption; re-read the single-statement rule before relying on it."
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------

printf '\n'
if [[ $FAILED -eq 0 ]]; then
    if [[ -n "$PARTIAL" ]]; then
        printf 'PARTIAL: %d assertions passed, 0 failed.\n' "$PASSED"
        printf '         %s.\n' "$PARTIAL"
        printf '         Re-run after scripts/ingest.ts for the full check.\n'
    else
        printf 'PASS: %d assertions passed, 0 failed.\n' "$PASSED"
        printf '      Personas are separated by Postgres, on rows and on columns.\n'
    fi
    exit 0
fi

printf 'FAIL: %d assertions passed, %d failed.\n' "$PASSED" "$FAILED"
printf '      A failure here means the demo is claiming a guarantee it does not have.\n'
exit 1
