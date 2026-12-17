# shellcheck shell=bash
# Shared settings for Vivara operations scripts. Sourced, not run.
# Run the scripts from anywhere; they work in the deploy folder (where docker-compose.yml is).

set -euo pipefail
umask 077 # backups and secrets readable by the operator only

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DEPLOY_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

BACKUP_DIR="${BACKUP_DIR:-/var/backups/vivara}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
# The passphrase file encrypts database dumps and secrets. Keep a copy OFF this server
# (printed in the safe, or on the operator's encrypted drive): without it no backup can be restored.
BACKUP_PASSPHRASE_FILE="${BACKUP_PASSPHRASE_FILE:-$DEPLOY_DIR/secrets/backup_passphrase}"

# How to reach PostgreSQL tools. Normally inside the postgres container; tests point
# these at a local PostgreSQL instead (PG_EXEC="" with PGHOST/PGUSER set).
PG_EXEC="${PG_EXEC-docker compose exec -T postgres}"
PG_USER="${PG_USER:-vivara}"
PG_DB="${PG_DB:-vivara}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }

pg() { # pg <tool> [args...]: runs a PostgreSQL client tool
  local tool="$1"; shift
  # shellcheck disable=SC2086
  $PG_EXEC "$tool" -U "$PG_USER" "$@"
}

encrypt() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$BACKUP_PASSPHRASE_FILE"; }
decrypt() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$BACKUP_PASSPHRASE_FILE"; }

# MinIO client in a throwaway container on the compose network (image shipped in the bundle).
mc() {
  local project network
  project="$(docker compose ls -q 2>/dev/null | head -n1)"
  network="${COMPOSE_NETWORK:-${project:-deploy}_default}"
  docker run --rm --network "$network" \
    -e MC_HOST_vivara="http://${MINIO_USER}:${MINIO_PASSWORD}@minio:9000" \
    -v "$BACKUP_DIR:/backup" \
    "${MC_IMAGE:-minio/mc:latest}" "$@"
}
