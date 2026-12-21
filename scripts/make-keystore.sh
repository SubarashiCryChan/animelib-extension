#!/usr/bin/env bash
# Create an APK signing key and upload it to this repository's Actions secrets.
#
# WHY THIS IS YOUR DECISION, NOT THE SCRIPT'S DEFAULT ASSUMPTION
#   The key decides which future builds the host app will accept as updates of this one.
#   Lose it → every later APK has a different signature and users must uninstall + reinstall,
#   losing the source's preferences (including the token you pasted). So:
#     * the keystore is written OUTSIDE the repo and never committed;
#     * the script refuses to overwrite an existing keystore without --force;
#     * you are told to back it up before anything else.
#
# What upstream expects (gradle/build-logic/src/main/kotlin/ExtensionPlugin.kt:76-81):
#   storeFile            = <monorepo root>/signingkey.jks
#   KEY_STORE_PASSWORD, ALIAS, KEY_PASSWORD from the environment
# Our scripts/build.sh feeds it exactly the same way from SIGNING_KEY_B64 + the three
# password env vars, so a release built here is signed by the same key upstream would use.
#
# Usage:
#   ./scripts/make-keystore.sh                 # generate, store, set 4 secrets, print fingerprint
#   ./scripts/make-keystore.sh --dry-run       # generate and report, touch no secrets
#   ./scripts/make-keystore.sh --force         # replace an existing keystore (DANGEROUS)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEYDIR="${KEYDIR:-$HOME/.config/animelib-extension}"
KEYFILE="$KEYDIR/signingkey.jks"
DRY_RUN=0
FORCE=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    *) echo "unknown option: $arg (supported: --dry-run, --force)" >&2; exit 2 ;;
  esac
done

# ---------------------------------------------------------------- toolchain
KEYTOOL=""
for candidate in "${JAVA_HOME:-}/bin/keytool" "$HOME/jvm/jdk-25.0.5.1+2/Contents/Home/bin/keytool" "$(command -v keytool || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then KEYTOOL="$candidate"; break; fi
done
if [ -z "$KEYTOOL" ]; then
  echo "keytool not found — set JAVA_HOME to a JDK (this project uses Temurin 25)" >&2
  exit 1
fi
GH="$(command -v gh || true)"
if [ -z "$GH" ]; then
  echo "gh not found — install GitHub CLI to upload secrets, or set the four secrets manually" >&2
fi

# Repo slug from the origin remote, computed once.
SLUG="$(git -C "$REPO" remote get-url origin | sed 's#.*github.com[:/]##; s#\.git$##')"
if ! printf '%s' "$SLUG" | grep -q '^[^/]*/[^/]*$'; then
  echo "cannot derive owner/repo from origin remote: $(git -C "$REPO" remote get-url origin)" >&2
  exit 1
fi

if [ -f "$KEYFILE" ] && [ "$FORCE" -eq 0 ]; then
  cat >&2 <<EOF
Keystore already exists: $KEYFILE
Refusing to overwrite it: replacing the key permanently breaks update compatibility for
every installed user. If you really mean to rotate the key, pass --force and expect users
to uninstall first.
EOF
  exit 1
fi

# ---------------------------------------------------------------- generate
mkdir -p "$KEYDIR"
chmod 700 "$KEYDIR"

STORE_PASS="$(openssl rand -base64 24 | tr -d '/+=' | head -c 28)"
ALIAS="animelib"
# PKCS12 (the JDK 9+ default) does not support a key password different from the store
# password — keytool prints "Ignoring user-specified -keypass value" and silently forces
# them equal. Upstream's ExtensionPlugin reads KEY_STORE_PASSWORD and KEY_PASSWORD as two
# separate env vars, so the honest thing is to set -storetype explicitly and give both the
# same real value rather than print a key password that does not exist.
KEY_PASS="$STORE_PASS"

"$KEYTOOL" -genkeypair -v \
  -keystore "$KEYFILE" \
  -storetype PKCS12 \
  -storepass "$STORE_PASS" \
  -keypass "$KEY_PASS" \
  -alias "$ALIAS" \
  -keyalg RSA -keysize 2048 \
  -validity 10000 \
  -dname "CN=Animelib Extension, OU=extension, O=SubarashiCryChan" \
  2>&1 | sed 's/^/   /'

chmod 600 "$KEYFILE"
B64="$(base64 -i "$KEYFILE" | tr -d '\n')"

# ---------------------------------------------------------------- report fingerprint
# keytool reads the certificate out of the keystore directly. apksigner is the wrong tool
# here — it verifies signed APKs, not keystores — so the signer identity of the *artefact*
# is checked in the release workflow, after a build exists.
SIGNER_INFO="$("$KEYTOOL" -list -v -keystore "$KEYFILE" -storepass "$STORE_PASS" -alias "$ALIAS" 2>/dev/null | sed -n '/Owner:/,$p' | grep -E 'Owner:|Issuer:|SerialNumber:|Valid from|SHA256:|Signature algorithm:' | head -8)"

cat <<EOF

Keystore:   $KEYFILE ($(wc -c < "$KEYFILE" | tr -d ' ') bytes, base64 length ${#B64})
Format:     PKCS12 (explicit — a separate key password does not exist in this format)
Alias:      $ALIAS
Password:   $STORE_PASS   (used for BOTH KEY_STORE_PASSWORD and KEY_PASSWORD)

Signer certificate:
$(printf '%s\n' "$SIGNER_INFO" | sed 's/^/   /')
EOF

if [ "$DRY_RUN" -eq 1 ]; then
  cat <<EOF

--dry-run: nothing uploaded, secrets untouched.
Passwords above are the only copy — write them down, then delete them from the terminal
scrollback. To actually publish, re-run without --dry-run (remove the generated keystore
first, or pass --force).
EOF
  exit 0
fi

# ---------------------------------------------------------------- upload secrets
if [ -z "$GH" ]; then
  echo "gh missing — set these four secrets manually in Settings → Secrets and variables → Actions" >&2
  exit 1
fi

echo "==> uploading secrets to $SLUG"
printf '%s' "$B64"        | "$GH" secret set SIGNING_KEY_B64  -R "$SLUG"
printf '%s' "$ALIAS"      | "$GH" secret set ALIAS            -R "$SLUG"
printf '%s' "$STORE_PASS" | "$GH" secret set KEY_STORE_PASSWORD -R "$SLUG"
printf '%s' "$KEY_PASS"   | "$GH" secret set KEY_PASSWORD     -R "$SLUG"

cat <<EOF

Done. BACK UP NOW — before anything else:
  cp $KEYFILE <your backup>
  record alias + both passwords with it

Without the keystore and passwords this key cannot be recovered, and the next signed
build will be rejected as an update by every installed user.

Verify the pipeline end to end:
  TASK=assembleRelease SIGNING_KEY_B64="\$(printf '%s' "\$B64")" ./scripts/build.sh
  gh workflow run release.yml        # or push a tag: git tag v\$(./scripts/version.sh) && git push --tags
EOF
