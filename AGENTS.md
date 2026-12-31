# ARG 贡献者与 Agent 指引

ARG（Argument Studio）是法律论证标注与教学支持工具。开始贡献前请阅读：

- [README](README.md)：架构、从零启动、演示角色、测试、构建与自托管。
- [CONTRIBUTING](CONTRIBUTING.md)：开发流程、提交规范、契约与迁移规则。
- [设计基线](docs/design/design-baseline.md) 与 [SDD](docs/design/sdd/README.md)：已确认的产品与领域决策。
- [SECURITY](SECURITY.md)：漏洞与隐私问题的私密披露方式。

## 工程约束

- **可修改性优先**：优先让一次调整只影响一处实现，用测试保护已有行为；不要为假想需求预建抽象层或插件系统。
- **公共契约唯一来源**：`packages/contracts` 由后端牵头维护，客户端类型通过 `pnpm contracts:generate` 生成，禁止手改生成类型或另立冲突模型/权限规则。
- **权限只在服务端判定**：`apps/server` 统一校验资源、操作与分派，客户端只根据授权结果控制入口。
- **不要修改已执行迁移**：`apps/server/migrations` 只追加新迁移，并补充旧库升级测试。
- **不提交真实个人数据**：示例必须为合成且可重现数据；禁止提交真实备案号、个人域名、AppID、令牌、密钥、本机路径或真实文书/成绩。运行 `pnpm run privacy:check` 验证；合成哨兵测试在 `tests/privacy-check.test.ts`。
- **备案号隔离**：生产 Web 备案号只由私有发布配置注入；公开仓库、默认构建、测试与桌面/小程序不得硬编码真实备案号或域名。
- **提交格式**：`type: English imperative summary`（如 `fix: ...`、`docs: ...`）；提交前运行 `pnpm check` 并检查改动范围。

## 各端说明

- 后端：[apps/server/README.md](apps/server/README.md)
- 工作台与桌面：[apps/workbench/README.md](apps/workbench/README.md)、[apps/desktop/README.md](apps/desktop/README.md)
- 小程序：[apps/miniprogram/README.md](apps/miniprogram/README.md)
- 共享契约：[packages/contracts/README.md](packages/contracts/README.md)
- 发布脚本与服务器私有配置：[ops/README.md](ops/README.md)
