#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node "$ROOT_DIR/scripts/render-config.mjs"
mkdir -p "$HOME/.config/systemd/user"
ln -sf "$ROOT_DIR/deploy/home-access-hub.service" "$HOME/.config/systemd/user/home-access-hub.service"
systemctl --user daemon-reload
systemctl --user enable --now home-access-hub.service
echo "Installed user service: home-access-hub.service"
