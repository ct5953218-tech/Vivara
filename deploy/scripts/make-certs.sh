#!/usr/bin/env bash
# Creates Vivara's internal certificate authority (once) and a server certificate for the
# given names/addresses. Phones must trust the CA: it is built into the Android app
# (see docs/operations.md, "TLS and the app").
#   make-certs.sh <host-or-ip> [more names or IPs...]
# Writes certs/server.crt, certs/server.key, certs/ca.crt and keeps the CA key in secrets/ca.key.

# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"

[[ $# -ge 1 ]] || die "usage: make-certs.sh <host-or-ip> [more...]"
mkdir -p certs secrets

if [[ ! -s secrets/ca.key ]]; then
  log "creating the internal certificate authority (valid 20 years)"
  openssl genrsa -out secrets/ca.key 4096 2>/dev/null
  openssl req -x509 -new -key secrets/ca.key -sha256 -days 7300 -subj "/CN=Vivara Internal CA" -out certs/ca.crt
fi

san=""
for name in "$@"; do
  if [[ "$name" =~ ^[0-9.]+$ || "$name" == *:* ]]; then san+="IP:$name,"; else san+="DNS:$name,"; fi
done
san="${san%,}"

log "server certificate for $san (valid 2 years; run again before it expires)"
openssl genrsa -out certs/server.key 2048 2>/dev/null
openssl req -new -key certs/server.key -subj "/CN=$1" -out certs/server.csr
openssl x509 -req -in certs/server.csr -CA certs/ca.crt -CAkey secrets/ca.key -CAcreateserial -CAserial secrets/ca.srl \
  -days 730 -sha256 -extfile <(printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' "$san") \
  -out certs/server.crt 2>/dev/null
rm -f certs/server.csr
# nginx runs as a different user inside its container.
chmod 755 certs
chmod 644 certs/server.crt certs/ca.crt
chmod 640 certs/server.key
log "CA fingerprint (compare when installing on phones or the app build): $(openssl x509 -in certs/ca.crt -noout -fingerprint -sha256 | cut -d= -f2)"
