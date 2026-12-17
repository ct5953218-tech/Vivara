#!/usr/bin/env bash
# Restores Vivara from a backup. This REPLACES the current database and media.
#   restore.sh <db/vivara-<time>.dump.enc> [--with-media] [--yes]
#
#  --with-media  also copies the media mirror back into MinIO (new server or lost storage)
#  --yes         do not ask for confirmation
#
# On a new server: run install.sh first (same .env and secrets, from the secrets backup:
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:<passphrase> < secrets/vivara-<time>.tar.enc | tar -x
# ), then this script with --with-media.

source "$(dirname "$0")/common.sh"

dump="${1:-}"
[[ -n "$dump" && -f "$dump" ]] || die "usage: restore.sh <dump.enc> [--with-media] [--yes]"
shift
WITH_MEDIA=false
YES=false
for arg in "$@"; do
  case "$arg" in
    --with-media) WITH_MEDIA=true ;;
    --yes) YES=true ;;
    *) die "unknown option $arg" ;;
  esac
done

if ! $YES; then
  what="database"
  $WITH_MEDIA && what="database and media"
  read -r -p "This replaces the live $what with $dump. Type RESTORE to continue: " answer
  [[ "$answer" == "RESTORE" ]] || die "cancelled"
fi

# Check the dump before stopping anything.
decrypt < "$dump" | pg pg_restore --list > /dev/null || die "the dump cannot be read (wrong passphrase or damaged file)"

COMPOSE="${COMPOSE:-docker compose}"
if [[ -n "$PG_EXEC" ]]; then
  log "stopping app services"
  $COMPOSE stop api worker push admin
fi

log "restoring database"
pg psql -d postgres -qc "DROP DATABASE IF EXISTS ${PG_DB}_restoring"
pg psql -d postgres -qc "CREATE DATABASE ${PG_DB}_restoring"
decrypt < "$dump" | pg pg_restore -d "${PG_DB}_restoring" --no-owner --exit-on-error
# Swap only once the restore fully succeeded; the old database is kept as <db>_before_restore.
pg psql -d postgres -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$PG_DB' AND pid <> pg_backend_pid()" > /dev/null
pg psql -d postgres -qc "DROP DATABASE IF EXISTS ${PG_DB}_before_restore"
pg psql -d postgres -qc "ALTER DATABASE $PG_DB RENAME TO ${PG_DB}_before_restore"
pg psql -d postgres -qc "ALTER DATABASE ${PG_DB}_restoring RENAME TO $PG_DB"

if $WITH_MEDIA; then
  log "restoring media"
  mc mb --ignore-existing "vivara/${S3_BUCKET:-vivara}"
  mc mirror --overwrite --quiet /backup/media "vivara/${S3_BUCKET:-vivara}"
fi

if [[ -n "$PG_EXEC" ]]; then
  log "starting app services"
  $COMPOSE up -d api worker push admin
fi
log "restore done. The previous database is kept as ${PG_DB}_before_restore; drop it once everything is checked:"
log "  docker compose exec postgres psql -U $PG_USER -d postgres -c 'DROP DATABASE ${PG_DB}_before_restore'"
