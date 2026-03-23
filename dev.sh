#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIDS=()
DOCKER_SOCK="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/docker.sock"

ensure_rootless_docker() {
  if [ -S "$DOCKER_SOCK" ]; then
    export DOCKER_HOST="unix://$DOCKER_SOCK"
    return
  fi

  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user start docker.service >/dev/null 2>&1 || true
  fi

  if [ -S "$DOCKER_SOCK" ]; then
    export DOCKER_HOST="unix://$DOCKER_SOCK"
  fi
}

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM

  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done

  wait 2>/dev/null || true
  exit "$exit_code"
}

trap cleanup EXIT INT TERM

ensure_rootless_docker

(
  cd "$ROOT_DIR"
  npm run dev:web
) &
PIDS+=($!)

(
  cd "$ROOT_DIR"
  npm run dev:server
) &
PIDS+=($!)

wait -n "${PIDS[@]}"
