#!/usr/bin/env bash
# Run only on a controlled release host or controlled private environment.
# Public CI never invokes this script and holds no deployment credentials.
set -euo pipefail
umask 077

if [[ $# -ne 2 ]]; then
  echo "usage: ops/deploy-from-checkout.sh <verified-commit-sha> <output-bundle.tar.gz>" >&2
  exit 2
fi

EXPECTED_SHA=$1
OUTPUT=$2
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)

if [[ ! $EXPECTED_SHA =~ ^[0-9a-f]{40}$ ]]; then
  echo "verified commit sha must be 40 lowercase hex characters" >&2
  exit 1
fi

cd "$REPO_ROOT"
CURRENT_SHA=$(git rev-parse HEAD)
if [[ $CURRENT_SHA != "$EXPECTED_SHA" ]]; then
  echo "checkout HEAD does not match the verified commit" >&2
  exit 1
fi
if [[ -n $(git status --porcelain) ]]; then
  echo "refusing to package a dirty checkout" >&2
  exit 1
fi

# Use an explicitly trusted repository, never the checkout's remote URL.
REPO=${ARG_RELEASE_REPOSITORY:?Set ARG_RELEASE_REPOSITORY to owner/repo}
[[ $REPO =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$ ]] || exit 1
[[ ! -e $OUTPUT && ! -L $OUTPUT ]] || { echo "Output already exists" >&2; exit 1; }
api() { gh api --hostname github.com "repos/$REPO/$1" --jq "$2"; }
verify_main() {
  [[ $(api commits/main '.sha') == "$EXPECTED_SHA" ]] || {
    echo "Commit is not the current main revision" >&2; exit 1;
  }
  local result
  result=$(api "actions/workflows/check.yml/runs?branch=main&event=push&head_sha=$EXPECTED_SHA&per_page=1"     '.workflow_runs[0] | [.head_sha,.head_branch,.event,.status,.conclusion,.path] | join(" ")')
  [[ $result == "$EXPECTED_SHA main push completed success .github/workflows/check.yml" ]] || {
    echo "A successful main push check is required" >&2; exit 1;
  }
}
verify_main
staging=$(mktemp -d "$(dirname "$OUTPUT")/.arg-release.XXXXXXXX")
trap 'rm -f "$staging/source.tar.gz"; rmdir "$staging"' EXIT
node scripts/privacy-check.mjs --repo "$REPO_ROOT" --require-local-rules
bash ops/source.sh "$staging/source.tar.gz" "$EXPECTED_SHA"
node scripts/privacy-check.mjs --archive "$staging/source.tar.gz" --require-local-rules
verify_main
digest=$(shasum -a 256 < "$staging/source.tar.gz" | awk '{print $1}')
ln "$staging/source.tar.gz" "$OUTPUT"
printf 'Verified revision and SHA-256 for independent approval:\n%s %s\n' "$EXPECTED_SHA" "$digest"
