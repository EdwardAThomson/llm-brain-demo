#!/usr/bin/env bash
#
# doc_lane_check.sh -- run the doc lane against a live database.
#
# Companion to sql_lane_check.sh, for the other lane. It proves what unit tests
# structurally cannot: that hybrid retrieval works against real embeddings and a
# real tsvector index, and that chunk-level RLS holds through it -- core spec
# §4's "retrieval cannot leak what the role cannot see, because the row never
# leaves Postgres".
#
# Usage:
#
#     scripts/doc_lane_check.sh                    # against a running compose stack
#     DATABASE_URL=postgres://... scripts/doc_lane_check.sh
#
# Requires an ingested corpus: run the compose `ingest` service first. The check
# exits 2 rather than passing vacuously if core.chunks is empty, because every
# assertion about what a persona cannot see is trivially true when the table is
# empty.
#
# Exit status: 0 all assertions passed, 1 at least one failed, 2 the check
# could not be run at all. A 2 is not a pass -- it means nothing was proven.
#
# Nothing here is stubbed. No ANTHROPIC_API_KEY is needed either: the doc lane
# ends at the top-4 envelope, and embedding runs locally via ONNX. The first run
# downloads ~130MB of model weights.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"

die() {
    printf 'doc_lane_check: %s\n' "$1" >&2
    exit 2
}

# The compose file's own DATABASE_URL names host `db`, which only resolves
# inside the compose network. From the host, the published loopback port is the
# way in -- same defaulting rls_check.sh uses, and overridable for the same
# reasons.
PG_USER="${POSTGRES_USER:-brain}"
PG_PASSWORD="${POSTGRES_PASSWORD:-brain}"
PG_DB="${POSTGRES_DB:-brain}"
PG_HOST="${POSTGRES_HOST:-127.0.0.1}"
PG_PORT="${POSTGRES_PORT:-5432}"

if [[ -z "${DATABASE_URL:-}" || "$DATABASE_URL" == *"@db:"* ]]; then
    DATABASE_URL="postgres://${PG_USER}:${PG_PASSWORD}@${PG_HOST}:${PG_PORT}/${PG_DB}"
fi
export DATABASE_URL

command -v npx >/dev/null 2>&1 || die "npx not found -- Node is required to run the lane's own code"
[[ -d "$ROOT_DIR/node_modules" ]] || die "node_modules missing -- run 'npm install' first"

printf 'connection: %s\n' "${DATABASE_URL//:$PG_PASSWORD@/:***@}"

npx --yes tsx "$SCRIPT_DIR/doc_lane_check.ts"
status=$?

# tsx exits non-zero for a connection failure as readily as for a failed
# assertion, and the two mean different things. The script itself only ever
# sets exit code 1, so anything else is "could not run".
if [[ $status -gt 1 ]]; then
    exit 2
fi
exit $status
