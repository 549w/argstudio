#!/usr/bin/env bash
set -euo pipefail
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
pnpm --filter @arg/server build
VITE_ARG_API_BASE_URL=/api pnpm --filter @arg/workbench build
mkdir -p "$out/apps/server"
cp package.json pnpm-{workspace.yaml,lock.yaml} "$out/"
cp -R apps/server/{dist,migrations,package.json} "$out/apps/server/"
git archive HEAD packages | tar -xf - -C "$out"
cp -R apps/workbench/dist "$out/web"
git ls-files -s -- pnpm-lock.yaml pnpm-workspace.yaml package.json apps/server/package.json 'packages/*/package.json' | git hash-object --stdin > "$out/apps/server/deps.id"
cp "$out/apps/server/deps.id" "$(dirname "$1")/deps.id"
(
  cd "$out"
  COPYFILE_DISABLE=1 tar -czf "$(dirname "$1")/slim.tar.gz" apps packages web
  pnpm --filter '@arg/server...' install --prod --ignore-scripts --frozen-lockfile
  flags=(--exclude=.bin)
  if [[ $(uname) == Linux ]]; then flags+=(--hard-dereference); fi
  COPYFILE_DISABLE=1 tar "${flags[@]}" -czf "$1" apps packages node_modules web
)
