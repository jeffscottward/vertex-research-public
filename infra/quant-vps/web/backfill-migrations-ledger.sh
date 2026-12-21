#!/usr/bin/env bash
# Backfills missing rows in drizzle.__drizzle_migrations on QuantVPS Postgres
# (vertex-postgres, database vertex_research_development) for migrations already verified as
# structurally applied. Never touches ibkr-nautilus-exec-node-postgres-1, never runs DDL on
# public tables, and never restarts vertex-web or any trading unit.
#
# Usage:
#   infra/quant-vps/web/backfill-migrations-ledger.sh [--dry-run] [--sha <commit>]
#
# Modes:
#   default     Enforces the fail-closed weekday 08:30-16:00 ET market-hours guard before any SSH
#               call, validates every journal migration is structurally applied and vertex_web
#               privileges match vertex_research, inserts missing (hash, created_at) rows in one
#               transaction (`psql -X -v ON_ERROR_STOP=1 --single-transaction`), and re-verifies
#               that 100% of journal hashes are recorded.
#   --dry-run   Read-only: checks what the market-hours guard would decide, snapshots
#               vertex-postgres, validates structural + role parity, and prints the SQL that would
#               execute without writing anything.
#
# Exit codes:
#   0  Backfilled and verified, already complete (no-op), or --dry-run succeeded
#   2  Usage, git, or checker invocation error
#   3  Market-hours guard refused (weekday 08:30-16:00 ET or unknown time)
#   4  Preflight refused (structurally unapplied migration or vertex_web role drift; nothing changed)
#   5  SSH or psql error
#   6  Post-backfill verification failed
#
# Environment (test hooks):
#   VERTEX_MIGRATE_SSH          remote SSH command prefix (default: ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps)
#   VERTEX_DEPLOY_GIT_DIR       git checkout containing <sha> (default: repository root)
#   VERTEX_DEPLOY_NY_TIME       clock override for market-hours-guard ("<day 1-7> <HHMM> <EST|EDT>")
#   VERTEX_MIGRATIONS_CHECKER   path to scripts/db-migrations-check.ts
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GIT_DIR="${VERTEX_DEPLOY_GIT_DIR:-$(cd "$SCRIPT_DIR/../../.." && pwd)}"
CHECKER="${VERTEX_MIGRATIONS_CHECKER:-$SCRIPT_DIR/../../../scripts/db-migrations-check.ts}"

usage() {
  echo "usage: infra/quant-vps/web/backfill-migrations-ledger.sh [--dry-run] [--sha <commit>]" >&2
  exit 2
}

dry_run=0
sha=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      dry_run=1
      shift
      ;;
    --sha)
      [ $# -ge 2 ] && [ -n "$2" ] || usage
      sha="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

if [ -z "$sha" ]; then
  sha="$(git -C "$GIT_DIR" rev-parse HEAD 2>/dev/null)" || {
    echo "backfill-migrations-ledger: cannot read HEAD in $GIT_DIR" >&2
    exit 2
  }
fi
sha="$(git -C "$GIT_DIR" rev-parse --verify "${sha}^{commit}" 2>/dev/null)" || {
  echo "backfill-migrations-ledger: commit $sha not found in $GIT_DIR" >&2
  exit 2
}

if [ "$dry_run" -eq 1 ]; then
  guard_out=""
  guard_rc=0
  guard_out="$(
    # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
    source "$SCRIPT_DIR/../lib/market-hours-guard.sh"
  )" || guard_rc=$?
  if [ "$guard_rc" -ne 0 ]; then
    echo "dry-run: market hours guard would refuse (exit $guard_rc): $guard_out"
  else
    echo "dry-run: market hours guard would allow"
  fi
else
  # Fail closed during weekday market hours (08:30-16:00 ET) before any SSH call.
  # shellcheck source=infra/quant-vps/lib/market-hours-guard.sh
  source "$SCRIPT_DIR/../lib/market-hours-guard.sh"
fi

run_checker() {
  if [ -x "$CHECKER" ]; then
    "$CHECKER" "$@"
  elif command -v bun >/dev/null 2>&1; then
    bun "$CHECKER" "$@"
  elif command -v node >/dev/null 2>&1; then
    node "$CHECKER" "$@"
  else
    echo "backfill-migrations-ledger: neither bun nor node is on PATH" >&2
    return 2
  fi
}

read -r -a ssh_cmd <<<"${VERTEX_MIGRATE_SSH:-ssh -o BatchMode=yes -o ConnectTimeout=15 quantvps}"

err_file="$(mktemp)"
trap 'rm -f "$err_file"' EXIT

fetch_snapshot() {
  local query="$1"
  printf '%s\n' "$query" | "${ssh_cmd[@]}" \
    'docker exec -i vertex-postgres psql -U postgres -d vertex_research_development -X -A -t -F "$(printf '\''\t'\'')" -v ON_ERROR_STOP=1'
}

snap_sql="$(run_checker --print-sql 2>"$err_file")" || {
  echo "backfill-migrations-ledger: cannot print snapshot SQL: $snap_sql $(cat "$err_file")" >&2
  exit 2
}

snap="$(fetch_snapshot "$snap_sql" 2>"$err_file")" || {
  echo "backfill-migrations-ledger: cannot read migration snapshot from vertex-postgres: $snap $(cat "$err_file")" >&2
  exit 5
}
if [ -z "$snap" ]; then
  echo "backfill-migrations-ledger: empty snapshot from vertex-postgres: $(cat "$err_file")" >&2
  exit 5
fi

backfill_out=""
backfill_rc=0
backfill_out="$(printf '%s\n' "$snap" | run_checker --backfill-sql --git-dir "$GIT_DIR" --sha "$sha" 2>"$err_file")" || backfill_rc=$?
case "$backfill_rc" in
  0) ;;
  3 | 4)
    echo "backfill-migrations-ledger: preflight refused (nothing changed):" >&2
    printf '%s\n' "$backfill_out" >&2
    [ ! -s "$err_file" ] || cat "$err_file" >&2
    exit 4
    ;;
  *)
    echo "backfill-migrations-ledger: checker error (exit $backfill_rc): $backfill_out $(cat "$err_file")" >&2
    exit 2
    ;;
esac

if [ -z "$backfill_out" ]; then
  echo "ledger already complete for $sha; nothing to backfill"
  exit 0
fi

row_count="$(printf '%s\n' "$backfill_out" | grep -c '^INSERT INTO ' || true)"
if [ "$dry_run" -eq 1 ]; then
  echo "dry-run: would backfill $row_count missing drizzle.__drizzle_migrations row(s) for $sha"
  printf '%s\n' "$backfill_out"
  exit 0
fi

apply_out=""
apply_out="$(
  printf '%s\n' "$backfill_out" | "${ssh_cmd[@]}" \
    'docker exec -i vertex-postgres psql -U postgres -d vertex_research_development -X -v ON_ERROR_STOP=1 --single-transaction' 2>&1
)" || {
  echo "backfill-migrations-ledger: psql apply failed: $apply_out" >&2
  exit 5
}

fresh_snap="$(fetch_snapshot "$snap_sql" 2>"$err_file")" || {
  echo "backfill-migrations-ledger: post-backfill snapshot read failed: $fresh_snap $(cat "$err_file")" >&2
  exit 6
}
verify_out="$(printf '%s\n' "$fresh_snap" | run_checker --git-dir "$GIT_DIR" --sha "$sha" 2>"$err_file")" || {
  echo "backfill-migrations-ledger: post-backfill verification failed: $verify_out $(cat "$err_file")" >&2
  exit 6
}
remaining_sql="$(printf '%s\n' "$fresh_snap" | run_checker --backfill-sql --git-dir "$GIT_DIR" --sha "$sha" 2>"$err_file")" || {
  echo "backfill-migrations-ledger: post-backfill ledger check failed: $remaining_sql $(cat "$err_file")" >&2
  exit 6
}
if [ -n "$remaining_sql" ]; then
  echo "backfill-migrations-ledger: post-backfill verification found unrecorded hashes remaining" >&2
  exit 6
fi

echo "backfilled $row_count drizzle.__drizzle_migrations row(s) for $sha: $verify_out"
