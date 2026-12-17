#!/usr/bin/env bash
# Builds the offline install bundle. Run on a computer WITH internet and Docker, from the
# repository root or anywhere:
#   deploy/bundle/build-bundle.sh [version]        e.g. 0.5.0 (default: server package version)
# Output: dist/vivara-<version>.tar (copy it to the server on the private network with a USB
# drive or scp), plus a .sha256 file to check the copy.

set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$REPO"

VERSION="${1:-$(node -p "require('./server/package.json').version")}"
OUT="$REPO/dist/vivara-$VERSION"
MINIO_TAG="${MINIO_TAG:-latest}"
WITH_MONITORING="${WITH_MONITORING:-true}"

THIRD_PARTY=(
  "postgres:16"
  "minio/minio:$MINIO_TAG"
  "minio/mc:latest"
  "nginx:1.27-alpine"
)
MONITORING=(
  "prom/prometheus:v2.54.1"
  "grafana/grafana:11.2.0"
  "prom/node-exporter:v1.8.2"
  "quay.io/prometheuscommunity/postgres-exporter:v0.15.0"
)
[[ "$WITH_MONITORING" == true ]] && THIRD_PARTY+=("${MONITORING[@]}")

echo "== Building Vivara $VERSION"
rm -rf "$OUT" && mkdir -p "$OUT/images"
docker build --pull -t "vivara/server:$VERSION" server
docker build --pull -t "vivara/admin:$VERSION" admin

echo "== Pulling third-party images"
for image in "${THIRD_PARTY[@]}"; do docker pull "$image"; done

echo "== Saving images (this takes a few minutes)"
ALL=("vivara/server:$VERSION" "vivara/admin:$VERSION" "${THIRD_PARTY[@]}")
if command -v zstd > /dev/null; then
  docker save "${ALL[@]}" | zstd -T0 -10 -q -o "$OUT/images/images.tar.zst"
else
  docker save "${ALL[@]}" | gzip -6 > "$OUT/images/images.tar.gz"
fi
{
  echo "Vivara $VERSION, built $(date -u +%Y-%m-%dT%H:%M:%SZ) from commit $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo
  echo "Images (exact digests, so every install of this bundle runs the same software):"
  for image in "${ALL[@]}"; do
    printf '  %-60s %s\n' "$image" "$(docker image inspect --format '{{.Id}}' "$image")"
  done
} > "$OUT/MANIFEST.txt"

echo "== Copying deployment files"
mkdir -p "$OUT/deploy" "$OUT/docs"
cp -R deploy/docker-compose.yml deploy/.env.example deploy/nginx deploy/monitoring deploy/scripts "$OUT/deploy/"
cp deploy/bundle/install.sh deploy/bundle/upgrade.sh "$OUT/"
cp docs/operations.md "$OUT/docs/"
cp -R server/src/db/migrations "$OUT/deploy/migrations"   # lets verify-backup.sh check the migration count
echo "$VERSION" > "$OUT/VERSION"
echo "MINIO_TAG=$MINIO_TAG" > "$OUT/deploy/images.env"
(cd "$OUT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)

tar -C "$REPO/dist" -cf "$OUT.tar" "vivara-$VERSION"
sha256sum "$OUT.tar" > "$OUT.tar.sha256"
rm -rf "$OUT"
echo "== Done: dist/vivara-$VERSION.tar ($(du -h "$OUT.tar" | cut -f1))"
