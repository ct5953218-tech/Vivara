#!/usr/bin/env bash
# Restores a database dump into a scratch database, checks it, and drops it again.
# Run weekly (cron) and after any change to the backup set-up. Production is not touched.
#   verify-backup.sh                 checks the newest dump
#   verify-backup.sh <file.dump.enc> checks that dump

source "$(dirname "$0")/common.sh"

dump="${1:-$(ls -1t "$BACKUP_DIR"/db/vivara-*.dump.enc 2>/dev/null | head -n1 || true)}"
[[ -n "$dump" && -f "$dump" ]] || die "no dump found in $BACKUP_DIR/db"
scratch="vivara_verify"

log "verifying $dump in scratch database $scratch"
pg psql -d postgres -qc "DROP DATABASE IF EXISTS $scratch"
pg psql -d postgres -qc "CREATE DATABASE $scratch"
trap 'pg psql -d postgres -qc "DROP DATABASE IF EXISTS $scratch" >/dev/null 2>&1 || true' EXIT

decrypt < "$dump" | pg pg_restore -d "$scratch" --no-owner --exit-on-error

# The restored database must have the schema, every migration and real rows.
report="$(pg psql -d "$scratch" -tAF '|' -c "
  SELECT 'migrations', count(*) FROM schema_migration
  UNION ALL SELECT 'accounts', count(*) FROM account
  UNION ALL SELECT 'gifts', count(*) FROM gift
  UNION ALL SELECT 'memories', count(*) FROM memory
  UNION ALL SELECT 'items', count(*) FROM memory_item
  UNION ALL SELECT 'staff', count(*) FROM staff")"
echo "$report" | sed 's/|/: /'
migrations="$(echo "$report" | awk -F'|' '$1=="migrations"{print $2}')"
expected="$(ls -1 "${MIGRATIONS_DIR:-$DEPLOY_DIR/../server/src/db/migrations}"/*.sql 2>/dev/null | wc -l || echo 0)"
if [[ "$expected" -gt 0 && "$migrations" -lt "$expected" ]]; then
  die "dump has $migrations migrations, the code has $expected"
fi
staff="$(echo "$report" | awk -F'|' '$1=="staff"{print $2}')"
[[ "$staff" -ge 1 ]] || die "no staff accounts in the dump: it looks empty"
log "backup verified"
