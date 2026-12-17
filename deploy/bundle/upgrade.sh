#!/usr/bin/env bash
# Upgrades an installed Vivara to the version in this bundle. Run as root from the unpacked bundle:
#   sudo ./upgrade.sh
# Takes a database backup first. Database changes run automatically when the new API starts.
# If anything goes wrong, the script prints the exact commands to go back.

set -euo pipefail
BUNDLE="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="${INSTALL_DIR:-/opt/vivara}"
NEW="$(cat "$BUNDLE/VERSION")"

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo)"
[[ -f "$INSTALL_DIR/deploy/.env" ]] || die "Vivara is not installed in $INSTALL_DIR (use install.sh)"
(cd "$BUNDLE" && sha256sum --quiet -c SHA256SUMS) || die "bundle files are damaged: copy the bundle again"
cd "$INSTALL_DIR/deploy"
OLD="$(grep '^VIVARA_VERSION=' .env | cut -d= -f2)"
[[ "$OLD" != "$NEW" ]] || die "version $NEW is already installed"
echo "Upgrading Vivara $OLD -> $NEW"

say "Backing up the database"
./scripts/backup.sh --skip-media
DUMP="$(ls -1t "${BACKUP_DIR:-/var/backups/vivara}"/db/vivara-*.dump.enc | head -n1)"

say "Loading new images"
if [[ -f "$BUNDLE/images/images.tar.zst" ]]; then zstd -dc "$BUNDLE/images/images.tar.zst" | docker load
else gzip -dc "$BUNDLE/images/images.tar.gz" | docker load; fi

say "Updating files (your .env, secrets, certificates and data are kept)"
cp -R "$BUNDLE/deploy/docker-compose.yml" "$BUNDLE/deploy/nginx" "$BUNDLE/deploy/monitoring" "$BUNDLE/deploy/scripts" "$BUNDLE/deploy/migrations" "$BUNDLE/deploy/images.env" .
cp -R "$BUNDLE/docs/." "$INSTALL_DIR/docs/"
cp "$BUNDLE/VERSION" "$BUNDLE/MANIFEST.txt" "$INSTALL_DIR/"
sed -i "s/^VIVARA_VERSION=.*/VIVARA_VERSION=$NEW/" .env
# shellcheck disable=SC1091
source images.env
sed -i "s/^MINIO_TAG=.*/MINIO_TAG=$MINIO_TAG/" .env

say "Starting $NEW"
PROFILE=()
grep -q prometheus <<< "$(docker compose ps --services 2>/dev/null)" && PROFILE=(--profile monitoring)
docker compose "${PROFILE[@]}" up -d

for _ in $(seq 1 60); do
  curl -fsSk https://127.0.0.1/health > /dev/null 2>&1 && { ready=true; break; }
  sleep 5
done

if [[ "${ready:-false}" != true ]]; then
  cat >&2 <<BACK
The new version did not become ready. See: docker compose logs api
To go back to $OLD (the database may already have been changed, so it is restored too):
  cd $INSTALL_DIR/deploy
  sed -i 's/^VIVARA_VERSION=.*/VIVARA_VERSION=$OLD/' .env
  ./scripts/restore.sh $DUMP --yes
  docker compose up -d
BACK
  exit 1
fi
docker image prune -f > /dev/null
echo
echo "Vivara $NEW is running. Database backup taken before the upgrade: $DUMP"
