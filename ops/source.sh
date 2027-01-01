#!/usr/bin/env bash
set -euo pipefail
git archive --format=tar.gz -o "$1" "${2:-HEAD}" \
  LICENSE NOTICE TRADEMARKS.md ops/notices.mjs ops/licenses \
  package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json packages \
  apps/server/{src,migrations,package.json,tsconfig.json} \
  apps/workbench/{src,index.html,vite.config.ts,package.json,tsconfig.json} \
  ops/build-production.sh ops/site-config.mjs ops/verify-filing.mjs
