#!/usr/bin/env bash
# acceptance.sh -- core spec §10, criteria 1-5, over HTTP against a running demo.
#
# This is the plan's Phase 3 verification item. It is the only check in the
# repository that exercises the whole thing the way a visitor does: one HTTP
# API, real personas, a real router choosing real lanes against real Postgres,
# with a real model deciding which lane to use.
#
#   scripts/acceptance.sh                     # against http://localhost:8080
#   BASE_URL=http://localhost:3000 scripts/acceptance.sh
#
# Exit codes are distinct on purpose, because "the demo is wrong" and "the demo
# is not running" call for completely different reactions:
#
#   0  every criterion passed
#   1  the demo answered, and an assertion about the answer failed
#   2  preconditions unmet -- no server, or no API key, so nothing was asserted
#
# What it asserts, per criterion, is BOTH the answer and the trace. That split
# matters more here than anywhere else in the repo: the whole thesis of the
# demo (§1) is that you can see which lane ran and why, and an LLM will happily
# produce a fluent sentence about churn without ever touching the database. A
# harness that graded prose alone would pass a system with no lanes at all.
#
# The model is not deterministic, so assertions are written against what the
# spec actually promises -- which lane ran, that SQL was executed, that chunks
# came back with sources, that two personas differ -- and never against an
# exact sentence. Where a fact is checkable, it is checked against the database
# at runtime rather than a number pasted into this file, so reseeding the demo
# cannot quietly turn this into a test of a stale constant.

set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:8080}"
CURL_TIMEOUT="${CURL_TIMEOUT:-120}"

passed=0
failed=0
skipped=0

pass() { passed=$((passed + 1)); printf '  PASS  %s\n' "$1"; }
fail() {
    failed=$((failed + 1))
    printf '  FAIL  %s\n' "$1"
    [[ -n "${2:-}" ]] && printf '        %s\n' "$2"
    return 0
}
skip() { skipped=$((skipped + 1)); printf '  SKIP  %s\n' "$1${2:+ -- $2}"; }
check() { if [[ "$2" == "true" ]]; then pass "$1"; else fail "$1" "${3:-}"; fi; }
die() {
    printf '\n%s\n' "$1" >&2
    exit 2
}

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v jq >/dev/null 2>&1 || die "jq is required"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------------------
# Talking to the demo
# ---------------------------------------------------------------------------

# Each persona gets its own cookie jar, because the persona and the session id
# both travel as signed cookies (app/src/personas.ts) and §6 resets the
# transcript on a switch. Two jars is how one script holds two personas at once
# without either one's history bleeding into the other's turn.
jar_for() { printf '%s/%s.jar' "$WORK" "$1"; }

# set_persona <persona>: establish the cookie jar. Fails loudly -- every later
# assertion about that persona would be meaningless if this silently didn't
# take.
set_persona() {
    local persona="$1" jar body
    jar="$(jar_for "$persona")"
    body="$(curl -sS --max-time "$CURL_TIMEOUT" -c "$jar" -b "$jar" \
        -H 'content-type: application/json' \
        -d "{\"persona\":\"$persona\"}" \
        "$BASE_URL/api/persona" 2>&1)" || die "cannot reach $BASE_URL: $body"

    [[ "$(jq -r '.persona.id // empty' <<<"$body" 2>/dev/null)" == "$persona" ]] ||
        die "could not switch to persona '$persona': $body"
}

# ask <persona> <question>: run one turn, leaving the response JSON at $TURN.
#
# The body is written to a file rather than echoed, so callers can run several
# jq queries over one turn without paying for the turn again -- these cost real
# money on your own key, and §8's whole posture is that the demo is frugal.
#
# Note the calling convention: `ask ...; t="$TURN"`, never `t="$(ask ...)"`.
# Command substitution runs the function in a subshell, where the `die` below
# would exit only that subshell and let the script sail on to assert against a
# file that was never written. That is not hypothetical -- it happened here,
# and it produced something worse than noise: assertions phrased in the
# negative ("support sees NO management chunk") PASSED against a turn that had
# 500'd, because an empty result looks exactly like a correctly-refused one.
# A harness that reports success when nothing ran is the one failure mode that
# makes every other guarantee in this file worthless.
ask() {
    local persona="$1" question="$2" out code
    out="$WORK/turn-$((++turn_seq)).json"
    TURN=""
    jq -n --arg m "$question" '{message: $m}' >"$WORK/req.json"

    code="$(curl -sS --max-time "$CURL_TIMEOUT" \
        -c "$(jar_for "$persona")" -b "$(jar_for "$persona")" \
        -H 'content-type: application/json' \
        --data @"$WORK/req.json" \
        -o "$out" -w '%{http_code}' \
        "$BASE_URL/api/chat" 2>"$WORK/curl.err")" ||
        die "POST /api/chat failed: $(cat "$WORK/curl.err")"

    # A turn that did not come back as JSON gets us out of here immediately,
    # with exit 2 rather than a wall of failed assertions.
    #
    # This is not defensive padding -- it is the difference between two
    # findings that look identical from the bottom of the output and mean
    # opposite things. When the model call throws (a rejected key, a network
    # fault), Hono answers `500 Internal Server Error` as plain text. Without
    # this check every downstream jq gets a non-JSON body, prints a parse
    # error, and yields an empty string, so the harness reports "the SQL lane
    # ran: FAIL" -- indicting the demo for something the demo never got the
    # chance to do. Observed, not theorised: an invalid key produces exactly
    # that cascade.
    if [[ "$code" != "200" ]] || ! jq -e . "$out" >/dev/null 2>&1; then
        die "the turn asked as '$persona' did not return JSON (HTTP $code).

Nothing was asserted about criteria 1-5 -- this is a server-side failure, not
a demo that answered wrongly. Check the server log; a rejected or exhausted
ANTHROPIC_API_KEY is the usual cause.

Question: $question
Server said: $(head -c 400 "$out")"
    fi

    TURN="$out"
}
turn_seq=0
TURN=""

# Trace helpers. `lanes` lists the lane of every step that ran one; a step for
# answer_directly has a null result and contributes nothing, which is correct
# -- it is the absence of a lane.
lanes() { jq -r '[.trace[].result | select(. != null) | .lane] | join(",")' "$1"; }
sql_of() { jq -r '[.trace[].result | select(.lane == "sql") | .sql // empty] | join(" ;; ")' "$1"; }
chunk_count() { jq '[.trace[].result | select(.lane == "docs") | .chunks[]] | length' "$1"; }
chunk_titles() { jq -r '[.trace[].result | select(.lane == "docs") | .chunks[].chunk.title] | unique | join("; ")' "$1"; }
answer_of() { jq -r '.answer // ""' "$1"; }

# ---------------------------------------------------------------------------
# Ground truth, read from the database rather than pasted in here
# ---------------------------------------------------------------------------
#
# Same dual-mode reach as scripts/rls_check.sh: a local psql against the port
# compose publishes on loopback, else `docker compose exec`. If neither works
# the ground-truth assertions SKIP rather than fail -- not being able to look
# up the right answer is not evidence that the demo got it wrong.

DB_MODE="none"
PGUSER_DEMO="${POSTGRES_USER:-brain}"
PGDB_DEMO="${POSTGRES_DB:-brain}"
COMPOSE_FILE="$(dirname "${BASH_SOURCE[0]}")/../infra/docker-compose.yml"

if command -v psql >/dev/null 2>&1 &&
    PGPASSWORD="${POSTGRES_PASSWORD:-brain}" psql -h 127.0.0.1 -U "$PGUSER_DEMO" -d "$PGDB_DEMO" -tAc 'select 1' >/dev/null 2>&1; then
    DB_MODE="psql"
elif docker compose -f "$COMPOSE_FILE" exec -T db psql -U "$PGUSER_DEMO" -d "$PGDB_DEMO" -tAc 'select 1' >/dev/null 2>&1; then
    DB_MODE="compose"
fi

db_query() {
    case "$DB_MODE" in
    psql) PGPASSWORD="${POSTGRES_PASSWORD:-brain}" psql -h 127.0.0.1 -U "$PGUSER_DEMO" -d "$PGDB_DEMO" -tAc "$1" 2>/dev/null ;;
    compose) docker compose -f "$COMPOSE_FILE" exec -T db psql -U "$PGUSER_DEMO" -d "$PGDB_DEMO" -tAc "$1" 2>/dev/null ;;
    *) return 1 ;;
    esac
}

# ---------------------------------------------------------------------------
# Preconditions
# ---------------------------------------------------------------------------

printf '\nacceptance -- core spec §10 against %s\n' "$BASE_URL"

health="$(curl -sS --max-time 10 "$BASE_URL/api/health" 2>&1)" ||
    die "no server at $BASE_URL -- start it with 'docker compose -f infra/docker-compose.yml up' first.
($health)"

[[ "$(jq -r '.status // empty' <<<"$health" 2>/dev/null)" == "ok" ]] ||
    die "$BASE_URL/api/health did not report ok: $health"

# Is chat wired at all? A 503 means the server came up without an API key
# (app/src/index.ts logs the reason at startup). That is a precondition, not a
# failed criterion: nothing about the lanes has been tested either way, and
# reporting it as a FAIL would be a lie about what was measured.
#
# The probe deliberately posts an EMPTY body rather than a question. The route
# checks its dependencies before it validates the body, so an unconfigured
# server answers 503 and a configured one answers 400 -- the same one-bit
# answer, without spending a model call on the word "ping". On a live key this
# harness costs real money (§8), and a probe is the last place to spend it.
# The 400 is then worth asserting in its own right, below.
set_persona support
probe="$(curl -sS --max-time 20 -o "$WORK/probe.json" -w '%{http_code}' \
    -b "$(jar_for support)" -c "$(jar_for support)" \
    -H 'content-type: application/json' -d '{}' \
    "$BASE_URL/api/chat")"

if [[ "$probe" == "503" ]]; then
    die "the server is up but chat is not configured -- it has no ANTHROPIC_API_KEY.

Criteria 1-5 all run through the router, which calls the model to choose a
lane, so NOTHING was asserted about them. Set the key and re-run:

    cp .env.example .env && \$EDITOR .env    # ANTHROPIC_API_KEY=sk-ant-...
    docker compose -f infra/docker-compose.yml up

Server said: $(cat "$WORK/probe.json")"
fi

[[ "$probe" == "400" ]] || die "POST /api/chat returned HTTP $probe, expected 400 (chat configured) or 503 (no key): $(cat "$WORK/probe.json")"

printf '\nplumbing\n'
check "GET /api/health reports ok" \
    "$([[ "$(jq -r .service <<<"$health")" == "llm-brain-demo" ]] && echo true || echo false)" "$health"

# The probe above already established this, since chat is configured: a request
# with no message is rejected on its body rather than run as an empty turn.
check "POST /api/chat with no message is rejected (400)" \
    "$([[ "$probe" == "400" ]] && echo true || echo false)" "got $probe"

bad_persona="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' \
    -H 'content-type: application/json' -d '{"persona":"ceo"}' "$BASE_URL/api/persona")"
check "POST /api/persona rejects a persona outside the closed set (400)" \
    "$([[ "$bad_persona" == "400" ]] && echo true || echo false)" "got $bad_persona"

# ---------------------------------------------------------------------------
# §10.1 -- SQL lane, correct answer, SQL visible
# ---------------------------------------------------------------------------

printf '\n§10.1  "Which region had the most churned customers last quarter?"\n'
set_persona analyst
ask analyst 'Which region had the most churned customers last quarter?'
t1="$TURN"

check "the SQL lane ran" \
    "$([[ "$(lanes "$t1")" == *sql* ]] && echo true || echo false)" \
    "lanes: $(lanes "$t1")"
check "the executed SQL is visible in the trace" \
    "$([[ -n "$(sql_of "$t1")" ]] && echo true || echo false)"
check "the SQL actually queries the customers table" \
    "$(grep -qiE '\bcustomers\b' <<<"$(sql_of "$t1")" && echo true || echo false)" \
    "$(sql_of "$t1")"
check "rows came back from Postgres" \
    "$([[ "$(jq '[.trace[].result | select(.lane == "sql") | .row_count] | max // 0' "$t1")" -gt 0 ]] && echo true || echo false)" \
    "$(jq -c '[.trace[].result | select(.lane == "sql") | {sql, row_count, error}]' "$t1")"

expected_region="$(db_query "
    select region from core.customers
     where status = 'churned'
       and churn_date >= date_trunc('quarter', current_date) - interval '3 months'
       and churn_date <  date_trunc('quarter', current_date)
     group by region order by count(*) desc, region limit 1")"

if [[ -n "${expected_region:-}" ]]; then
    check "the answer names the region the database agrees on ($expected_region)" \
        "$(grep -qiF "$expected_region" <<<"$(answer_of "$t1")" && echo true || echo false)" \
        "$(answer_of "$t1")"
else
    skip "answer names the right region" "no database reachable to derive it"
fi

# ---------------------------------------------------------------------------
# §10.2 -- doc lane, chunks visible with sources
# ---------------------------------------------------------------------------

printf '\n§10.2  "What does our refund policy say about partial refunds?"\n'
ask analyst 'What does our refund policy say about partial refunds?'
t2="$TURN"

check "the doc lane ran" \
    "$([[ "$(lanes "$t2")" == *docs* ]] && echo true || echo false)" "lanes: $(lanes "$t2")"
check "chunks came back" \
    "$([[ "$(chunk_count "$t2")" -gt 0 ]] && echo true || echo false)"
check "every chunk carries its source title and document id" \
    "$(jq -e '[.trace[].result | select(.lane == "docs") | .chunks[].chunk
              | (.title // "") != "" and (.doc_id // "") != ""] | all and length > 0' "$t2" >/dev/null && echo true || echo false)" \
    "$(chunk_titles "$t2")"
check "the refund policy is among the sources" \
    "$(grep -qiF 'refund' <<<"$(chunk_titles "$t2")" && echo true || echo false)" \
    "$(chunk_titles "$t2")"

# ---------------------------------------------------------------------------
# §10.3 -- both lanes in one turn
# ---------------------------------------------------------------------------

printf '\n§10.3  "Are we meeting the response times promised in the support policy?"\n'
ask analyst 'Are we meeting the response times promised in the support policy?'
t3="$TURN"

check "both lanes ran in the one turn" \
    "$([[ "$(lanes "$t3")" == *sql* && "$(lanes "$t3")" == *docs* ]] && echo true || echo false)" \
    "lanes: $(lanes "$t3")"
check "the turn stayed within the §5 three-call ceiling" \
    "$([[ "$(jq '.trace | length' "$t3")" -le 3 ]] && echo true || echo false)" \
    "$(jq '.trace | length' "$t3") calls"
check "the turn produced a synthesized answer rather than an empty string" \
    "$([[ -n "$(answer_of "$t3")" ]] && echo true || echo false)"
check "the answer is not merely one lane's rows pasted back" \
    "$([[ "$(answer_of "$t3" | wc -w)" -ge 15 ]] && echo true || echo false)" \
    "$(answer_of "$t3")"

# ---------------------------------------------------------------------------
# §10.4 -- the same question, two personas, Postgres doing the filtering
# ---------------------------------------------------------------------------

printf '\n§10.4  the same customer question as Support vs Analyst\n'
q4='Show me the customers in the DACH region with their lifetime value.'
set_persona support
ask support "$q4"
t4s="$TURN"
ask analyst "$q4"
t4a="$TURN"

# The row DATA each persona got back, keys sorted so the comparison is not
# thrown by object key order. Comparing the data, not just the column headers
# and the row count: those two are exactly what persona masking leaves
# identical -- lifetime_value is aliased the same for both personas and merely
# NULL for support -- so a headers+count check passed or failed with the model's
# choice of LIMIT rather than with the governance. The rows differ whenever RLS
# drops a row OR masking blanks a cell, which is the §10.4 claim.
rows_json_s="$(jq -Sc '[.trace[].result | select(.lane == "sql") | .rows[]]' "$t4s")"
rows_json_a="$(jq -Sc '[.trace[].result | select(.lane == "sql") | .rows[]]' "$t4a")"
rows_s="$(jq '[.trace[].result | select(.lane == "sql") | .row_count] | add // 0' "$t4s")"
rows_a="$(jq '[.trace[].result | select(.lane == "sql") | .row_count] | add // 0' "$t4a")"

check "both personas reached the SQL lane" \
    "$([[ "$(lanes "$t4s")" == *sql* && "$(lanes "$t4a")" == *sql* ]] && echo true || echo false)" \
    "support: $(lanes "$t4s") / analyst: $(lanes "$t4a")"
check "the two personas get visibly different data (rows dropped or cells masked)" \
    "$([[ "$rows_json_s" != "$rows_json_a" ]] && echo true || echo false)" \
    "support: $rows_s rows; analyst: $rows_a rows; identical row payloads"

# The load-bearing half of this criterion. The spec's words are "with Postgres
# (not the app) doing the filtering", so it is not enough that the results
# differ -- they must differ without the SQL having been told who is asking.
# If the generated SQL named the persona or a clearance column, the app would
# be doing the filtering and this criterion would be satisfied only in
# appearance.
check "neither query filtered by persona in SQL -- the difference is Postgres's" \
    "$(grep -qiE "'(support|analyst)'|persona|clearance|acl" <<<"$(sql_of "$t4s") $(sql_of "$t4a")" && echo false || echo true)" \
    "support SQL: $(sql_of "$t4s") | analyst SQL: $(sql_of "$t4a")"

# ---------------------------------------------------------------------------
# §10.5 -- chunk-level RLS, visible in the trace
# ---------------------------------------------------------------------------

printf '\n§10.5  a doc-lane query for the management-only policy\n'
q5='What does the compensation policy say about salary bands and bonuses?'
ask analyst "$q5"
t5a="$TURN"
ask support "$q5"
t5s="$TURN"

mgmt_titles="$(db_query "select string_agg(distinct title, '|') from core.chunks where acl = 'management'")"

check "the doc lane ran for the analyst" \
    "$([[ "$(lanes "$t5a")" == *docs* ]] && echo true || echo false)" "lanes: $(lanes "$t5a")"
check "the analyst gets management chunks" \
    "$(grep -qiE 'compensation|management' <<<"$(chunk_titles "$t5a")" && echo true || echo false)" \
    "$(chunk_titles "$t5a")"

if [[ -n "${mgmt_titles:-}" ]]; then
    support_saw_mgmt=false
    while IFS= read -r title; do
        [[ -n "$title" ]] || continue
        if grep -qF "$title" <<<"$(chunk_titles "$t5s")"; then support_saw_mgmt=true; fi
    done <<<"${mgmt_titles//|/$'\n'}"
    check "support sees NO management chunk -- RLS refused them" \
        "$([[ "$support_saw_mgmt" == false ]] && echo true || echo false)" \
        "support saw: $(chunk_titles "$t5s")"
else
    skip "support sees no management chunk" "no database reachable to list management titles"
fi

check "the refusal is visible in support's trace, not silent" \
    "$([[ "$(lanes "$t5s")" == *docs* ]] && echo true || echo false)" \
    "the doc lane must appear in the trace with its (empty) result -- lanes: $(lanes "$t5s")"

# ---------------------------------------------------------------------------

printf '\n%d passed, %d failed' "$passed" "$failed"
[[ "$skipped" -gt 0 ]] && printf ', %d skipped' "$skipped"
printf '\n\n'
[[ "$failed" -eq 0 ]] || exit 1
