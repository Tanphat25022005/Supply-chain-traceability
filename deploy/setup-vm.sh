#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu VM, then (re)deploy of TraceChain from `main`.
# Run as a sudo-capable user:  bash setup-vm.sh
# Re-running is safe: it pulls the latest `main` and rebuilds.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/Tanphat25022005/Supply-chain-traceability.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-$HOME/tracechain}"

if ! command -v docker >/dev/null 2>&1; then
  echo "==> Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi

# A little swap so the image builds never run out of memory.
if ! swapon --show | grep -q /swapfile; then
  echo "==> Adding 2 GB swap"
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

if [ -d "$APP_DIR/.git" ]; then
  echo "==> Updating $APP_DIR to origin/$BRANCH"
  git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  git -C "$APP_DIR" checkout --quiet "$BRANCH"
  git -C "$APP_DIR" reset --quiet --hard "origin/$BRANCH"
else
  echo "==> Cloning $REPO_URL ($BRANCH)"
  git clone --quiet --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi

if [ ! -f "$APP_DIR/deploy/.env" ]; then
  echo "Missing $APP_DIR/deploy/.env — copy deploy/.env.example and fill it in." >&2
  exit 1
fi

echo "==> Building and starting the stack"
cd "$APP_DIR"
sudo docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
sudo docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env ps
