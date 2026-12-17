#!/usr/bin/env bash
# Installs Vivara on a Linux server WITHOUT internet. Run as root from the unpacked bundle:
#   tar -xf vivara-<version>.tar && cd vivara-<version>
#   sudo ./install.sh --host <name-or-ip-phones-use> [--host <another>] [--monitoring] [--no-cron]
#
# Needs: Docker Engine 24+ with the compose plugin, openssl, 20 GB free disk.
# Installs to /opt/vivara (INSTALL_DIR to change). Safe to run again: existing secrets,
# certificates and data are kept.

set -euo pipefail
BUNDLE="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="${INSTALL_DIR:-/opt/vivara}"
VERSION="$(cat "$BUNDLE/VERSION")"
HOSTS=()
MONITORING=false
CRON=true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOSTS+=("$2"); shift 2 ;;
    --monitoring) MONITORING=true; shift ;;
    --no-cron) CRON=false; shift ;;
    *) echo "Unknown option $1"; exit 1 ;;
  esac
done

say() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

say "Checking this server"
[[ $EUID -eq 0 ]] || die "run as root (sudo)"
command -v docker > /dev/null || die "Docker is not installed"
docker compose version > /dev/null 2>&1 || die "the Docker compose plugin is not installed"
command -v openssl > /dev/null || die "openssl is not installed"
command -v curl > /dev/null || die "curl is not installed"
free_gb=$(df -BG --output=avail "$(dirname "$INSTALL_DIR")" | tail -1 | tr -dc 0-9)
[[ "$free_gb" -ge 20 ]] || die "only ${free_gb} GB free; at least 20 GB needed"
(cd "$BUNDLE" && sha256sum --quiet -c SHA256SUMS) || die "bundle files are damaged: copy the bundle again"
if [[ ! -f "$INSTALL_DIR/deploy/.env" && ${#HOSTS[@]} -eq 0 ]]; then
  die "give the address phones will use: --host vivara.company.lan (or --host 10.0.0.5)"
fi

say "Loading images (a few minutes)"
if [[ -f "$BUNDLE/images/images.tar.zst" ]]; then
  command -v zstd > /dev/null || die "zstd is needed to unpack the images (apt install zstd)"
  zstd -dc "$BUNDLE/images/images.tar.zst" | docker load
else
  gzip -dc "$BUNDLE/images/images.tar.gz" | docker load
fi

say "Copying files to $INSTALL_DIR"
mkdir -p "$INSTALL_DIR/deploy"
cp -R "$BUNDLE/deploy/." "$INSTALL_DIR/deploy/"
mkdir -p "$INSTALL_DIR/docs" && cp -R "$BUNDLE/docs/." "$INSTALL_DIR/docs/"
cp "$BUNDLE/VERSION" "$BUNDLE/MANIFEST.txt" "$INSTALL_DIR/"
cd "$INSTALL_DIR/deploy"
umask 077
mkdir -p secrets certs metrics

rand() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-"${1:-48}"; }

if [[ ! -f .env ]]; then
  say "Creating secrets"
  cat > .env <<ENV
# Created by install.sh on $(date -u +%Y-%m-%d). Back this file up with the secrets folder
# (backup.sh does, encrypted). Losing CODE_KEYS means printed gift codes can no longer be checked.
VIVARA_VERSION=$VERSION
POSTGRES_PASSWORD=$(rand 40)
SESSION_SECRET=$(rand)
ACTIVATION_PEPPER=$(rand)
EXPORT_KEY=$(rand)
CODE_KEYS=A:$(rand)
MINIO_USER=vivara
MINIO_PASSWORD=$(rand 40)
S3_BUCKET=vivara
METRICS_TOKEN=$(rand 32)
GRAFANA_PASSWORD=$(rand 20)
ADMIN_BIND=0.0.0.0
VIVARA_HOSTS=${HOSTS[*]}
ENV
  rand 64 > secrets/backup_passphrase
fi
# The bundle decides which version runs.
sed -i "s/^VIVARA_VERSION=.*/VIVARA_VERSION=$VERSION/" .env
# shellcheck disable=SC1091
source images.env
grep -q '^MINIO_TAG=' .env && sed -i "s/^MINIO_TAG=.*/MINIO_TAG=$MINIO_TAG/" .env || echo "MINIO_TAG=$MINIO_TAG" >> .env
# Prometheus reads the metrics token from a file.
grep '^METRICS_TOKEN=' .env | cut -d= -f2- | tr -d '\n' > secrets/metrics_token
chmod 644 secrets/metrics_token
chmod 755 secrets  # Prometheus (another user in its container) must reach metrics_token; other files stay 600

if [[ ! -s certs/server.crt ]]; then
  say "Creating TLS certificates"
  ./scripts/make-certs.sh "${HOSTS[@]}"
fi

say "Starting Vivara $VERSION"
PROFILE=()
$MONITORING && PROFILE=(--profile monitoring)
docker compose "${PROFILE[@]}" up -d

say "Waiting for the server to be ready"
for _ in $(seq 1 60); do
  if curl -fsS --cacert certs/ca.crt --resolve "vivara-check:443:127.0.0.1" https://vivara-check/health > /dev/null 2>&1 ||
     curl -fsSk https://127.0.0.1/health > /dev/null 2>&1; then
    ready=true; break
  fi
  sleep 5
done
[[ "${ready:-false}" == true ]] || die "the server did not become ready; see: docker compose logs api"

staff_count=$(docker compose exec -T postgres psql -U vivara -d vivara -tAc "SELECT count(*) FROM staff" | tr -dc 0-9)
if [[ "$staff_count" == "0" ]]; then
  say "Creating the first admin (username: admin)"
  docker compose exec -T api npm run --silent staff:create -- --username admin --name "Administrator" --roles admin
fi

if $CRON; then
  say "Scheduling backups"
  cat > /etc/cron.d/vivara <<CRON
# Vivara: daily backup at 02:30, weekly restore test on Sunday at 04:00
SHELL=/bin/bash
30 2 * * * root $INSTALL_DIR/deploy/scripts/backup.sh >> /var/log/vivara-backup.log 2>&1
0 4 * * 0 root MIGRATIONS_DIR=$INSTALL_DIR/deploy/migrations $INSTALL_DIR/deploy/scripts/verify-backup.sh >> /var/log/vivara-backup.log 2>&1
CRON
fi

host="$(grep '^VIVARA_HOSTS=' .env | cut -d= -f2 | cut -d' ' -f1)"
cat <<DONE

Vivara $VERSION is running.

  App server address (set in the app):  https://$host
  Admin console (staff network only):   https://$host:8443
$($MONITORING && echo "  Grafana:                              https://$host:8443/grafana/  (user admin, password in $INSTALL_DIR/deploy/.env)")

Next steps (docs/operations.md has the details):
  1. Sign in to the admin console with the temporary password above and set up the authenticator.
  2. Build the CA certificate into the Android app: $INSTALL_DIR/deploy/certs/ca.crt
  3. Copy $INSTALL_DIR/deploy/secrets/backup_passphrase to a safe place OFF this server.
  4. Set BACKUP_DIR / BACKUP_REMOTE in .env if backups should go to another disk or server.
DONE
