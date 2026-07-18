#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
set -a
. "$ROOT_DIR/.env"
set +a
node "$ROOT_DIR/gateway/sync-endpoints.mjs"
