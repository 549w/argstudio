# ARG — Argument Studio

## 工程初始化

当前提供 pnpm 工作区、基础检查和设计资料。各应用只有私有包清单，尚无启动命令。公共契约由负责人主导评审，团队不要自行约定跨端字段。

使用 Node.js 24（至少 24.14）或 26，pnpm 12.4.2。在仓库根目录运行

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 依次运行 Prettier、ESLint、TypeScript 和 Vitest。可单独运行 `pnpm test`。当前测试检查包名、私有标记及内部直接依赖。应用不能作为其他包的依赖。引用共享包使用 `workspace:` 协议。源码跨目录导入、间接依赖、接口兼容性与数据库边界仍待验证，见[协作验收清单](docs/collaboration.md#协作仓库初始化验收清单)。

| 目录 | 职责 |
|---|---|
| apps/server | NestJS 业务服务 |
| apps/workbench | Vue 网页与桌面共用工作台 |
| apps/desktop | Electron 宿主与本机能力 |
| apps/miniprogram | 微信小程序 |
| packages/contracts | 跨端接口、文书结构与交换格式 |
| packages/domain | 各端共用的领域定义 |
| packages/annotation-engine | 独立于画布的标注和论证规则 |

## 协作入口

先阅读 [AGENTS.md](AGENTS.md) 和 [SDD](docs/design/sdd/README.md)。按岗位查看[后端](docs/onboarding/server.md)、[工作台](docs/onboarding/workbench.md)、[小程序](docs/onboarding/miniprogram.md)指南。首个联调场景为手机接受邀请，电脑打开同一分派。
