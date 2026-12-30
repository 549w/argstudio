# ARG — Argument Studio

[三端开发任务书与交接](docs/onboarding/README.md) · 按当前分工阅读对应任务书全文，联调样例只用于自测。

## 工程初始化

当前提供 pnpm 工作区、基础检查和设计资料。Web 与桌面共用工作台已接入首轮分派、保存和提交契约。后端和小程序可按各自任务书接续，共用[首轮联调契约与演示步骤](packages/contracts/README.md)。

使用 Node.js 24（至少 24.14）或 26，pnpm 12.4.2。在仓库根目录运行

```sh
pnpm install --frozen-lockfile
pnpm check
```

另开终端运行 `pnpm mock`。它只监听本机 4310 端口。各端用相同的演示身份和分派。Web 使用 `pnpm --filter @arg/workbench dev` 启动，见 [Web 自测指南](apps/workbench/README.md)和 [桌面启动与打包](apps/desktop/README.md)。

`pnpm check` 检查契约生成结果、格式、Lint、类型、依赖边界和测试。默认跳过 PostgreSQL 探测。仅在独立测试实例上配置 PGHOST、PGUSER 和必要凭据，使用已建好的空库运行 `ARG_TEST_PG=1 PGDATABASE=arg_test pnpm check`。CI 使用临时 PostgreSQL 17。参见[验收清单](docs/collaboration.md#协作仓库初始化验收清单)。

| 目录 | 职责 |
|---|---|
| apps/server | NestJS 业务服务 |
| apps/workbench | React 网页与桌面共用工作台 |
| packages/ui | 共享基础界面组件（图标、品牌字形、头像、用户名、模态框与焦点管理） |
| packages/workbench-ui | 可复用的业务展示组件与静态论证图表现层 |
| apps/desktop | Electron 宿主与本机能力 |
| apps/miniprogram | 微信小程序 |
| packages/contracts | 跨端接口、文书结构与交换格式 |
| packages/domain | 各端共用的领域定义 |
| packages/annotation-engine | 独立于画布的标注和论证规则 |

## 协作入口

先阅读 [AGENTS.md](AGENTS.md) 和 [SDD](docs/design/sdd/README.md)。按岗位查看[后端](docs/onboarding/server.md)、[工作台](docs/onboarding/workbench.md)、[小程序](docs/onboarding/miniprogram.md)指南。首个联调场景为手机接受邀请，电脑打开同一分派。
