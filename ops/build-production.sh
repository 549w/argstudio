#!/usr/bin/env bash
set -euo pipefail
cd source
mkdir -p ../output/apps/server
cp -R packages package.json pnpm-workspace.yaml pnpm-lock.yaml ../output/
cp -R apps/server/{migrations,package.json} ../output/apps/server/
pnpm install --store-dir=/var/cache/arg-build/store --frozen-lockfile --ignore-scripts --network-concurrency=6
pnpm --filter @arg/server build
ARG_RELEASE=1 VITE_ARG_API_BASE_URL=/api pnpm --filter @arg/workbench build
cp -R apps/server/dist ../output/apps/server/
cp -R apps/workbench/dist ../output/web
cd ../output
pnpm --filter '@arg/server...' install --store-dir=/var/cache/arg-build/store --offline --prod --ignore-scripts --frozen-lockfile
tar --exclude=.bin --hard-dereference -czf ../production.tar.gz apps packages node_modules web
