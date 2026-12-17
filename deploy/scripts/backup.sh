#!/usr/bin/env bash
# Daily backup of Vivara. Run from cron, e.g. at 02:30:
#   30 2 * * * /opt/vivara/deploy/scripts/backup.sh >> /var/log/vivara-backup.log 2>&1
#
# Makes, in $BACKUP_DIR:
#   db/vivara-<time>.dump.enc      encrypted database dump (custom format), one per run
#   secrets/vivara-<time>.tar.enc  encrypted .env, signing keys and certificates
#   media/                         mirror of media storage (incremental; deleted media is removed,
#                                  so deleted memories leave the backup too). Put $BACKUP_DIR on an
#                                  encrypted disk.
# Keeps $BACKUP_KEEP_DAYS days of dumps. With BACKUP_REMOTE set (rsync target, e.g.
# backup@10.0.0.9:/srv/vivara), copies everything there afterwards.
# Options: --skip-media (database and secrets only, e.g. for an hourly extra dump)

source "$(dirname "$0")/common.sh"

SKIP_MEDIA=false
[[ "${1:-}" == "--skip-media" ]] && SKIP_MEDIA=true

[[ -s "$BACKUP_PASSPHRASE_FILE" ]] || die "No backup passphrase at $BACKUP_PASSPHRASE_FILE (install.sh creates it)"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"/{db,secrets,media}
chmod 700 "$BACKUP_DIR"

log "database dump"
tmp="$BACKUP_DIR/db/.vivara-$stamp.partial"
pg pg_dump -d "$PG_DB" -Fc --no-owner | encrypt > "$tmp"
# A dump that decrypts and lists is a dump we can restore.
decrypt < "$tmp" | pg pg_restore --list > /dev/null || die "the new dump could not be read back"
mv "$tmp" "$BACKUP_DIR/db/vivara-$stamp.dump.enc"

log "secrets"
secret_files=()
for f in .env secrets certs; do [[ -e "$f" ]] && secret_files+=("$f"); done
if ((${#secret_files[@]})); then
  tar -C "$DEPLOY_DIR" -cf - "${secret_files[@]}" | encrypt > "$BACKUP_DIR/secrets/vivara-$stamp.tar.enc"
fi

if ! $SKIP_MEDIA; then
  log "media mirror"
  mc mirror --overwrite --remove --quiet "vivara/${S3_BUCKET:-vivara}" /backup/media
fi

log "removing dumps older than $BACKUP_KEEP_DAYS days"
find "$BACKUP_DIR/db" "$BACKUP_DIR/secrets" -type f -name 'vivara-*' -mtime +"$BACKUP_KEEP_DAYS" -delete

if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  log "copying to $BACKUP_REMOTE"
  rsync -a --delete "$BACKUP_DIR/" "$BACKUP_REMOTE/"
fi

# For monitoring (node-exporter textfile collector): the VivaraBackupMissing alert reads this.
mkdir -p "$DEPLOY_DIR/metrics"
size=$(stat -c %s "$BACKUP_DIR/db/vivara-$stamp.dump.enc")
cat > "$DEPLOY_DIR/metrics/.vivara_backup.prom" <<METRICS
# HELP vivara_backup_last_success_timestamp_seconds Time of the last successful backup
# TYPE vivara_backup_last_success_timestamp_seconds gauge
vivara_backup_last_success_timestamp_seconds $(date +%s)
# HELP vivara_backup_last_dump_bytes Size of the last database dump
# TYPE vivara_backup_last_dump_bytes gauge
vivara_backup_last_dump_bytes $size
METRICS
mv "$DEPLOY_DIR/metrics/.vivara_backup.prom" "$DEPLOY_DIR/metrics/vivara_backup.prom"

log "backup done: db/vivara-$stamp.dump.enc ($size bytes)"
