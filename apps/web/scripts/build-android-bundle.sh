#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ANDROID_DIST_DIR="${WEB_DIR}/../android/dist"

export VEIL_STATIC_EXPORT=1
export NEXT_PUBLIC_SERVER_BASE_URL="${NEXT_PUBLIC_SERVER_BASE_URL:-https://hushlink.tech}"
export NEXT_PUBLIC_APP_BASE_URL="${NEXT_PUBLIC_APP_BASE_URL:-https://hushlink.tech}"

cd "${WEB_DIR}"
npx next build

rm -rf "${ANDROID_DIST_DIR}"
mkdir -p "${ANDROID_DIST_DIR}"
cp -R out/. "${ANDROID_DIST_DIR}/"
