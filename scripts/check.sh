#!/usr/bin/env bash
# Offline verification: source-level regression guards + secret/PII scan.
# Needs no network, no Gradle, no device. See BUILDING.md.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

if ! command -v deno >/dev/null 2>&1; then
  echo "deno not found — the guards run under deno (https://deno.land)" >&2
  exit 127
fi

echo "==> url_guard.mjs (video URL construction, 18 cases)"
deno run --allow-read tools/url_guard.mjs

echo
echo "==> token_epoch.mjs (token revision-epoch mechanism, 14 cases)"
deno run --allow-read tools/token_epoch.mjs

echo
echo "==> check-secrets.mjs (credentials and personal identifiers)"
deno run --allow-read scripts/check-secrets.mjs

echo
echo "all offline checks passed"
