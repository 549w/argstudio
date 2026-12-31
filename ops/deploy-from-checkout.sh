#!/usr/bin/env bash
# Run only on a controlled release host or controlled private environment.
# Public CI never invokes this script and holds no deployment credentials.
set -euo pipefail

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

node scripts/privacy-check.mjs --repo "$REPO_ROOT" --require-local-rules
bash ops/source.sh "$OUTPUT"
node scripts/privacy-check.mjs --archive "$OUTPUT"
echo "Prepared bundle for verified commit $EXPECTED_SHA"
