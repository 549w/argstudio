# ARG — Argument Studio

ARG 是面向裁判文书说理分析与法律论证教学的开源审查候选项目：把一份判决书拆解为**命题**与**论证关系**（组合 J、匹配 M、支持 S、反对 A），支持个人整理、多人协作任务（标注、裁定、定稿、导出）与教学练习/批阅/反馈。Web 与 Electron 共用 React 19 工作台，后端为 NestJS + PostgreSQL，另含微信小程序端与共享契约/领域/标注引擎包。

> **当前状态**：公开审查准备版（`feature/public-release` 分支，基于 1.2.0 之后的整改）。尚未选定并添加开源许可证，仓库当前保留所有权利；公开前请先阅读 [许可证与来源清单](docs/licensing.md) 与 [安全策略](SECURITY.md)。整改沿用同一个原 GitHub 仓库与同一条开发历史，不另建公开仓库、不压平或重写历史；仓库历史含早期个人部署痕迹，**在负责人确认历史信息处置、许可授权并通过独立验收前，保持仓库 Private**（见下文“已知限制”）。

## 脱敏示意

内置示例 [`packages/contracts/examples/labor.json`](packages/contracts/examples/labor.json) 为**完全虚构**的劳务合同纠纷案（虚构法院/案号/当事人，例如“甲某、乙某劳务合同纠纷案”，`(2025)云9001民初00001号`），保留真实领域结构：

- 原文：`P4 双方系劳务合同关系`、`P5 原告已依约提供劳务`、`P2 当事人应当按照约定全面履行自己的义务`、`P6 被告应按照约定给付劳务报酬`
- 关系示例：`R1 = J(P4, P5)`（组合）、`R2 = M(R1, P2)`（匹配）、`R3 = S(R2, P6)`（支持）、`R4 = S(P7, P8)`
- 标注与关系区间按 **Unicode 码点**从零计、左闭右开；示例同时包含预期诊断与布局快照，可在测试与本地演示中稳定复现。

所有测试、演示与文档只使用合成身份、虚构文书与本地隔离数据；不要用真实文书、真实当事人、真实微信账号/OpenID、线上令牌或生产数据库做开发或验收。

## 支持范围

- **工作台（Web / 桌面共用）**：`apps/workbench`（React 19 + Vite + AntV X6 + elkjs），含概览、我的文书、我的任务、通知、标注工作台、论证图与 SVG 导出、裁定、教师学情/批阅工作区、学生反馈、MCP 连接向导等。
- **桌面端**：`apps/desktop`（Electron 宿主，仅云端文书，微信扫码登录保持在线；`arg://workbench` 本地协议与受限 IPC）。
- **微信小程序**：`apps/miniprogram`（原生 TypeScript + TDesign；登录/接受邀请/任务跟进/分享卡片；开发者工具模拟器使用本机 Mock，真机与正式版使用真实会话）。
- **后端**：`apps/server`（NestJS HTTP API、PostgreSQL 17、迁移 001–034 只追加不改写、远程 MCP `/mcp` 与 OAuth 2.1、分享/通知/教学/导出等）。
- **共享包**：`packages/contracts`（OpenAPI/JSON Schema 与生成类型）、`packages/domain`（领域规则与进度/就绪计算）、`packages/annotation-engine`（与画布无关的标注/关系/诊断规则）、`packages/ui`、`packages/workbench-ui`。
- **界面语言**：当前仅简体中文。

未在仓库内验证的真实平台项：微信真机登录/私密分享卡片/小程序码、第三方真实 MCP 客户端（仓库提供协议与 SDK 测试及 Inspector 验收脚本，不代表真实客户端接入）、Electron 签名与公证分发。详见 [已知限制与排障](#已知限制与排障)。

## 架构与目录

```
apps/
  server/         NestJS API、PostgreSQL 迁移、远程 MCP/OAuth、分享与导出
  workbench/      React 19 Web 工作台（桌面复用同一构建，不含开发画廊的发布构建）
  desktop/        Electron 宿主：本地协议、IPC 边界、安全存储与云端会话
  miniprogram/    微信小程序（原生 TS、TDesign、分享卡片）
packages/
  contracts/      OpenAPI、文书 JSON Schema、示例与生成类型（唯一公共契约来源）
  domain/         命题/关系/进度/就绪等共享领域规则
  annotation-engine/ 标注、关系校验与诊断（独立于画布）
  ui/             基础界面组件与品牌字形、样式令牌
  workbench-ui/   业务展示组件与静态论证图/SVG 表现层
assets/brand/     自有 ARG 品牌图标与字标探索
ops/              源码打包、生产构建（备案配置注入/校验）、发布与回滚脚本、服务器参考说明
scripts/          Mock/本地演示环境、浏览器/多标签/Electron/MCP Inspector 验收脚本
tests/            跨包单测、服务端/权限/迁移/契约/脱敏与回归测试
docs/             设计基线、SDD、MCP 能力矩阵、许可证与来源清单
prototypes/       交互原型（独立于正式工作台）
.github/          CI（仅检查，无部署密钥/部署任务；不推送制品）
```

模块入口文档：[后端](apps/server/README.md) · [工作台](apps/workbench/README.md) · [桌面](apps/desktop/README.md) · [小程序](apps/miniprogram/README.md) · [契约](packages/contracts/README.md) · [运维脚本](ops/README.md) · [设计基线](docs/design/design-baseline.md) · [SDD](docs/design/sdd/README.md) · [MCP 能力矩阵](docs/design/mcp-capability-matrix.md)。

## 先决条件

- Node.js `^24.14.0 || ^26.0.0`（CI 使用 24，本机验证使用 26.8.2）
- pnpm `12.4.2`（`packageManager` 已固定；使用锁文件 `pnpm-lock.yaml`）
- PostgreSQL 17（后端与测试需要；测试只用隔离的 `arg_test` 库与随机/独立 schema）
- 可选：Google Chrome（浏览器验收脚本，`CHROME_PATH` 可覆盖）、微信开发者工具（小程序 E2E）、Xvfb/显示会话（Electron 验收）
- 根目录 `package.json` 保持 `"private": true`，所有子包同样为私有 meta 包；不要误发布到 npm。

## 从零启动

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 依次运行：契约生成校验、Prettier 格式、ESLint、根与工作台类型检查、依赖边界检查（dependency-cruiser）、**隐私脱敏检查**（`scripts/privacy-check.mjs`）与 Vitest 单元测试。默认跳过 PostgreSQL 用例（显示为 skipped，不应误报为通过）。公开 CI 仅运行通用检查；私有发布门禁另行使用仓库外 `ARG_PRIVACY_LOCAL_RULES`（权限 `0600`）执行 `node scripts/privacy-check.mjs --require-local-rules --history`，缺少或权限不合规的规则文件会使检查失败，详见 [ops/README.md](ops/README.md)。

### 最小联调（Mock，无需数据库）

```sh
pnpm mock                         # 仅监听 127.0.0.1:4310，固定演示身份与分派
pnpm --filter @arg/workbench dev  # 默认 127.0.0.1:5173，代理 /api → 4310
```

Mock 仅用于界面开发，不持久化；真实业务请使用隔离 PostgreSQL 与后端。

### 真实后端（空库）

```sh
# 1. 准备独立 PostgreSQL 空库与账号（例如本地 arg_test），按 apps/server/.env.example 配置环境变量
pnpm --filter @arg/server build
pnpm --filter @arg/server migrate
pnpm --filter @arg/server start   # 默认 127.0.0.1:4311
```

开发模式可用 `pnpm --filter @arg/server dev`；浏览器开发代理通过 `ARG_DEV_API_TARGET` 指向 4311。环境变量（数据库、`PORT`/`HOST`、`ARG_PUBLIC_ORIGIN`、`ARG_ALLOWED_ORIGINS`、`WECHAT_*`、MCP 限额等）见 [`apps/server/.env.example`](apps/server/.env.example)。启动不会自动读取 `.env` 文件，请通过进程环境或 `node --env-file` 注入；示例文件只含公共配置名，无真实密钥。

### 本地演示环境（隔离 schema + 虚构账号）

演示脚本仅允许连接本机 `arg_test`，使用独立 `arg_demo_*` schema，绝不接触生产数据：

```sh
pnpm --filter @arg/workbench build
# 默认端口 4320，schema arg_demo_polish；可用 ARG_DEMO_PORT / ARG_DEMO_SCHEMA 覆盖
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
  node scripts/demo-server.mts [--reset]
```

打开脚本输出的 `http://127.0.0.1:4320/demo.html` 或按角色入口 `demo-login.html?role=...`：

| 角色 key | 演示身份（虚构） | 用途 |
|---|---|---|
| `creator` | 陈老师 | 科研任务创建者/管理者：管理任务、文书、参与者、进度与定稿 |
| `reviewer` | 赵老师 | 科研裁定者：比较差异、逐处采用、原文批注、定稿 |
| `teacher` | 王老师 | 教学教师：学情、批阅工作区、回放、发布反馈 |
| `student` | 李同学 | 学生：查看已发布反馈、提交练习 |
| `annotator` / `annotator2` | 周同学 / 林同学 | 科研标注者与学生 |
| `personal` | 吴同学 | 仅个人文书，无任务 |

这些 token（`demo-token-*`）仅用于本地演示脚本，不得进入生产构建或真实环境。真实浏览器冒烟：`node scripts/demo-smoke.mts`（需演示服务运行于 4320，使用本机 Chrome）。

## 测试

```sh
pnpm check
```

### PostgreSQL 与集成测试（仅隔离本地库）

先在独立本地 PostgreSQL 17 实例创建空的 `arg_test` 数据库与账号；测试会创建随机 schema 并在结束时清理。**禁止**指向生产数据库或使用真实用户凭据：

```sh
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=5432 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=local-test \
  pnpm exec vitest run tests/postgres.test.ts tests/server.test.ts tests/mcp.test.ts tests/mcp-sdk.test.ts
```

`pnpm check` 带 `ARG_TEST_PG=1` 时会跑完整套件（CI 使用临时 PostgreSQL 17 服务容器）。迁移测试覆盖全新初始化与旧库升级（001–034 不可改写）。

### 浏览器 / 桌面 / 小程序 / MCP 验收脚本

所有脚本只应针对本机隔离服务与合成数据；先阅读脚本副作用再运行（不部署、不上传、不请求真实凭据）：

```sh
pnpm --filter @arg/workbench build
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
  node scripts/browser-acceptance.mts          # 真实 Chrome 多角色/多视口验收
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
  node scripts/browser-multitab-acceptance.mts # 多标签页共享存储/会话隔离
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
  node scripts/electron-acceptance.mts         # Electron 宿主 IPC/会话/导入导出
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGPORT=55480 PGDATABASE=arg_test PGUSER=arg PGPASSWORD=arg \
  node scripts/mcp-inspector-acceptance.mts    # 官方 MCP Inspector CLI（协议/SDK）
pnpm --filter @arg/miniprogram typecheck
pnpm --filter @arg/miniprogram test
```

小程序 E2E（`pnpm --filter @arg/miniprogram test:e2e`）需要微信开发者工具与真实基础库环境；仓库不把模拟器结果表述为真机通过。

## 构建

```sh
pnpm --filter @arg/workbench build     # 输出 apps/workbench/dist（含开发画廊需不带 ARG_RELEASE）
pnpm --filter @arg/server build        # 输出 apps/server/dist
pnpm --filter @arg/desktop pack        # Electron 未签名目录包（需本机 Electron 二进制）
pnpm --filter @arg/miniprogram typecheck
```

- **Web 构建与备案号**：默认构建不显示任何 ICP 备案项，也不读取站点配置。国内自有生产 Web 必须按 [ops/README.md](ops/README.md) 的私有发布流程，由服务器私有 `/opt/arg/site-config.json`（仅 `{"icp": "..."}` 公共字段）注入并严格校验；第三方自托管如需展示自管站点备案号，可执行 `ARG_RELEASE=1 VITE_ARG_SITE_ICP=<你的备案号> pnpm --filter @arg/workbench build`。公开仓库、默认构建、测试和发布物均不得包含真实备案号。桌面端与小程序不继承站点备案配置。
- **桌面端 API 地址**：打包后默认 API 为占位示例 `https://arg.example.com/api`，需在运行环境设置 `ARG_DESKTOP_API_BASE=https://<你的域名>/api`，或在打包资源目录放置私有 `api-base.txt`（一行地址；不提交到仓库）。桌面端仅使用云端文书。
- **小程序服务地址**：`apps/miniprogram/miniprogram/services/env.ts` 的云端地址为占位示例 `https://arg.example.com/api`，自托管请改为自己的 HTTPS 地址，并在微信公众平台配置合法域名；`project.config.json` 的 `appid` 为占位 `touristappid`，发布前替换为自有 AppID（不要提交个人配置）。

## 配置概要

| 位置 | 用途 | 是否可含真实值 |
|---|---|---|
| `apps/server/.env.example` | 后端数据库、端口、公共来源、微信、MCP 限额的配置名清单 | 否（仅示例名/空值） |
| `apps/workbench/.env.example` | 开发代理与构建变量名（含 `VITE_ARG_SITE_ICP` 空示例） | 否 |
| `apps/miniprogram/miniprogram/services/env.ts` | 小程序 Mock/云端地址占位 | 占位示例，自托管替换 |
| `apps/desktop/main.cjs` + `api-base.txt`/`ARG_DESKTOP_API_BASE` | 桌面端云端 API 地址 | 私有配置，不入库 |
| 服务器 `/opt/arg/site-config.json`、`release-config.json` | 生产备案号与私有发布参数 | 仓库外私有配置（见 ops/README.md） |

所有真实密钥（`WECHAT_APP_SECRET`、`WECHAT_ACCESS_TOKEN`、`WECHAT_SESSION_WRAP_KEY`、数据库密码、OAuth/发布令牌等）只通过部署环境注入，不入库、不进前端包。

## 自托管（参考部署）

公开仓库只包含可审计源码与参考脚本；生产发布权限与配置由部署者在仓库外维护，公开 CI 不持有密钥、不上传制品、不部署。参考拓扑：Nginx 静态托管 `web/` 并把 `/api/` 转发到后端，`/mcp`、`/oauth/`、`/.well-known/` 原样转发到 Nest；PostgreSQL 独立实例；`ops/source.sh` 打包构建输入，`ops/build-production.sh` 校验并注入站点备案号后构建，服务器私有 `release.py` 校验获批提交、产物/探针并支持自动与手动回滚；受控构建主机可用 `ops/deploy-from-checkout.sh` 从核验提交生成发布包并由服务器执行 `deploy-local`。完整步骤、配置格式、迁移路径、审计与回滚说明见 [`ops/README.md`](ops/README.md)。

## 远程 MCP

后端提供 HTTPS `/mcp` 与 OAuth 发现/授权/令牌端点，支持 MCP 协议 `2026-07-28` 与 `2025-11-25`/`2025-06-18` 握手，工具覆盖任务、文书、标注、裁定、教学反馈、学情与通知等（完整清单与权限边界见 [MCP 能力矩阵](docs/design/mcp-capability-matrix.md)）。部署时设置 `ARG_PUBLIC_ORIGIN` 与可选的 `ARG_ALLOWED_ORIGINS`；工作台“连接智能体”页提供 Codex、WorkBuddy、豆包等客户端接入向导，但仓库不宣称已在真实第三方客户端逐项验证。MCP 工具的权限与幂等校验由服务端统一执行，测试见 `tests/mcp.test.ts`、`tests/mcp-sdk.test.ts`、`scripts/mcp-inspector-acceptance.mts`。

## 已知限制与排障

- **许可证未就绪**：仓库未附 `LICENSE`，也未代权利人选择许可证；在权利人确认前不得视为开源许可完成，不应直接对外宣称“已开源”。
- **Git 历史隐私**：早期提交含真实备案号、个人域名与部署配置，已删除的旧验收图/录屏与内部过程稿仍存在于历史对象；仅清理工作树不能解除历史中的隐私风险。公开前须由负责人逐项决定历史公共信息的保留或处置、撤销旧发布凭据并确认许可授权；未解决前保持 Private。若确需在同一仓库定向改写历史，须另行提交影响评估与授权，本轮不执行历史改写，也不另建“干净快照”仓库替代原历史。
- **未真实验证的平台**：微信真机登录/私密分享卡片/小程序码、真实第三方 MCP 客户端、Electron 签名/公证与自动更新、生产服务器部署均未在本仓库内验证；生产备案强制注入机制仅以虚构值与本地测试验证，不代表线上已验证。
- **示例数据**：所有示例（劳务案、合成支付纠纷文本、演示角色）均为虚构且可重现；若发现真实个人信息请立即通过 [SECURITY](SECURITY.md) 所述私密渠道报告。
- **常见排障**：
  - `pnpm check` 的格式/隐私检查失败：运行 `pnpm exec prettier --write <文件>` 后重试；隐私检查失败会输出脱敏的 `路径:行 [类别]`，不要在 issue 中粘贴可能的敏感值。
  - 数据库用例全部 skipped：未设置 `ARG_TEST_PG=1` 或未提供隔离 `arg_test` 连接信息；确认指向本机测试库，勿指向生产库。
  - 端口占用：Mock 4310、后端 4311、演示 4320、Vite 5173 均可通过配置/参数调整。
  - 浏览器验收失败：确认已先构建工作台 `pnpm --filter @arg/workbench build`，并设置可用的 `CHROME_PATH`。
  - 小程序或 Electron 依赖缺失：按各自 README 安装工具链；不要在 CI 中下载或上传凭据。

## 贡献与许可证

- 贡献流程、分支/提交规范、契约与迁移要求、隐私规则见 [CONTRIBUTING.md](CONTRIBUTING.md)；Agent 协作说明见 [AGENTS.md](AGENTS.md)。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私密披露，不要在公开 issue 中附带真实文书、凭据或个人信息。
- 许可证与来源清单：[docs/licensing.md](docs/licensing.md)。当前**未选定许可证**；候选许可证、兼容性与权利人待确认项均列在该文档中。
