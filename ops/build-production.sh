#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SITE_CONFIG_FILE=${ARG_SITE_CONFIG_FILE:-/opt/arg/site-config.json}
STORE_DIR=${ARG_BUILD_STORE_DIR:-/var/cache/arg-build/store}
# 国内自有生产 Web 必须配置真实备案号；缺失、空白、非法或占位值在构建前直接失败。
SITE_ICP=$(node "$SCRIPT_DIR/site-config.mjs" "$SITE_CONFIG_FILE")
cd "$REPO_ROOT"
mkdir -p ../output/apps/server
cp -R packages package.json pnpm-workspace.yaml pnpm-lock.yaml ../output/
cp -R apps/server/{migrations,package.json} ../output/apps/server/
pnpm install --store-dir="$STORE_DIR" --frozen-lockfile --ignore-scripts --network-concurrency=6
pnpm --filter @arg/server build
ARG_RELEASE=1 VITE_ARG_API_BASE_URL=/api VITE_ARG_SITE_ICP="$SITE_ICP" pnpm --filter @arg/workbench build
node "$SCRIPT_DIR/site-config.mjs" --verify-dist apps/workbench/dist "$SITE_ICP"
node "$SCRIPT_DIR/verify-filing.mjs" apps/workbench/dist "$SITE_ICP"
cp -R apps/server/dist ../output/apps/server/
cp -R apps/workbench/dist ../output/web
cd ../output
pnpm --filter '@arg/server...' install --store-dir="$STORE_DIR" --offline --prod --ignore-scripts --frozen-lockfile
rm -f node_modules/.modules.yaml
flags=(--exclude=.bin)
if [[ $(uname) == Linux ]]; then flags+=(--hard-dereference); fi
COPYFILE_DISABLE=1 tar "${flags[@]}" -czf ../production.tar.gz apps packages node_modules web
