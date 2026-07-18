#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
set -a
. "$ROOT_DIR/.env"
set +a

docker run --rm \
  --env-file "$ROOT_DIR/.env" \
  -v "$ROOT_DIR/gateway/certs:/certs" \
  goacme/lego:v5.2.2 run \
  --path /certs \
  --email "$ACME_EMAIL" \
  --accept-tos \
  --dns cloudflare \
  --dns.propagation.wait 25s \
  --domains "*.${DIRECT6_BASE}" \
  --domains "*.${DIRECT4_BASE}"

CERT_NAME="_.${DIRECT6_BASE}"
cp "$ROOT_DIR/gateway/certs/certificates/${CERT_NAME}.crt" "$ROOT_DIR/gateway/certs/direct.crt"
cp "$ROOT_DIR/gateway/certs/certificates/${CERT_NAME}.key" "$ROOT_DIR/gateway/certs/direct.key"
chmod 600 "$ROOT_DIR/gateway/certs/direct.key"
docker exec home-access-gateway nginx -s reload 2>/dev/null || true
