#!/usr/bin/env bash
# Generate the release notes body for a tagged build.
#
# Deliberate design: the notes state what the artefact IS (version, signature, checksums)
# and what remains unverified, in the same breath. A release that only lists fixes reads
# like a guarantee.
#
# Usage:
#   ./scripts/release-notes.sh --tag v16.23 --apk dist/x.apk [--signed 0|1] [--signer <text>]
#
# Output: markdown on stdout. Diagnostics on stderr.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAG=""
APK=""
SIGNED="0"
SIGNER=""

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    --apk) APK="${2:-}"; shift 2 ;;
    --signed) SIGNED="${2:-}"; shift 2 ;;
    --signer) SIGNER="${2:-}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$TAG" ] || [ -z "$APK" ]; then
  echo "usage: $0 --tag v16.23 --apk dist/x.apk [--signed 0|1] [--signer <text>]" >&2
  exit 2
fi
if [ ! -f "$APK" ]; then
  echo "apk not found: $APK" >&2
  exit 1
fi

SIZE_KIB=$(( $(wc -c < "$APK") / 1024 ))
BASENAME="$(basename "$APK")"
COMMIT="$(git -C "$REPO" rev-parse --short HEAD)"

# Previous tag, if any, so the change list is real history rather than a full log dump.
PREV_TAG="$(git -C "$REPO" tag --list 'v*' --sort=-v:refname | grep -v "^$TAG\$" | head -1 || true)"
if [ -n "$PREV_TAG" ]; then
  RANGE="$PREV_TAG..$TAG"
  RANGE_LABEL="since $PREV_TAG"
else
  RANGE="$TAG"
  RANGE_LABEL="in the first release tagged here"
fi

CHANGELOG="$(git -C "$REPO" log --no-merges --format='%H%x09%s' "$RANGE" -- src/ru/animelib 2>/dev/null || true)"

cat <<EOF
**Animelib (RU)** source for Aniyomi / Animiru / Anikku and forks — $TAG, built by GitHub Actions from commit \`$COMMIT\`.

Package \`eu.kanade.tachiyomi.animeextension.ru.animelib\`. Derived from
[\`yuzono/anime-extensions\`](https://github.com/yuzono/anime-extensions) \`src/ru/animelib\`
under Apache-2.0 — provenance and change notice in [NOTICE.md](https://github.com/${GH_REPO:?set GH_REPO to owner/repo}/blob/main/NOTICE.md).
EOF

if [ "$SIGNED" = "1" ]; then
  cat <<EOF

## Signature

Released with a **dedicated signing key** (\`SIGNING_KEY_B64\` repository secret), so later
builds signed with the same key install as updates.

\`\`\`
$SIGNER
\`\`\`

Record this fingerprint. If the key is ever lost, the only recovery is uninstall + reinstall,
which clears the source preferences — including the \`animelib.org\` bearer token the user pasted.
EOF
else
  cat <<EOF

## Signature

> ⚠️ **Debug-signed.** No signing key was configured for this build
> (\`SIGNING_KEY_B64\` secret absent), so the upstream plugin fell back to the debug
> keystore. This artefact works, but it **cannot be updated** by a later build signed with
> any other key: installing one over the other requires uninstalling first, which clears
> the source preferences (including the bearer token).
>
> Generate and upload a key with \`./scripts/make-keystore.sh\`, then re-run the release.
EOF
fi

cat <<EOF

## Install

1. Download \`$BASENAME\` ($SIZE_KIB KiB) below.
2. Open it with the host app (Anikku / Aniyomi / Animiru) — Android Studio or \`adb\` is not required.
   Command line equivalent: \`adb install -r $BASENAME\`.
3. If a store-built or previously published Animelib extension is already installed, it must be
   uninstalled first: different signatures make an in-place update impossible
   (\`INSTALL_FAILED_UPDATE_INCOMPATIBLE\`).
4. In the app: **Sources → Animelib (RU) → settings → paste the bearer token** of your
   \`animelib.org\` account. Without it the private \`Animelib\` player does not appear —
   anonymously \`/api/episodes/{id}\` returns only Kodik tracks.

## Checksums

\`\`\`
$(cd "$(dirname "$APK")" && if command -v sha256sum >/dev/null 2>&1; then sha256sum "$(basename "$APK")"; else shasum -a 256 "$(basename "$APK")"; fi)
\`\`\`
EOF

if [ -n "$CHANGELOG" ]; then
  cat <<EOF

## Changes ($RANGE_LABEL)

\`\`\`
$CHANGELOG
\`\`\`

Full rationale, per-claim evidence and the maintainer-decision items are in the commit
message of the module commit and in [\`docs/PR_BODY.md\`](https://github.com/${GH_REPO:?set GH_REPO to owner/repo}/blob/main/docs/PR_BODY.md).
EOF
else
  cat <<EOF

## Changes

No commits touching \`src/ru/animelib\` $RANGE_LABEL — this release republishes the
previous module state.
EOF
fi

cat <<EOF

## What is verified, and what is not

Verified for this code base: compilation with forced recompile, offline regression guards
(URL construction 18 cases, token revision-epoch 14 cases), and a live run on a real device
(Android 15, arm64) covering catalogue, search, episode list, track list, playback of an
\`Animelib\` track under a token, subtitles, and token-state honesty.

Not verified, and not claimed here:

* installation from a repository index (this release ships the APK only, no \`repo.json\`);
* \`/api/auth/me\` with a **valid** bearer token — the endpoint answers 401 JSON anonymously,
  but the real token lives only inside the app;
* \`video_domain\` from the API response: the module picks the server from its own setting and
  ignores the per-track hint (see \`docs/GAPS.md\`, row 46);
* age-restriction labels still disagree with the live \`ageRestriction\` enum (row 42) — only
  the value that broke search outright (\`caution[]=0\` → 422) was removed;
* the token race condition was verified by the offline guard and by absence of the symptom in
  the UI, not by instrumented runtime measurement.

The full status table with the evidence kind for each claim is in
[\`README.md\`](https://github.com/${GH_REPO:?set GH_REPO to owner/repo}#readme).
EOF
