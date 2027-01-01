# 贡献指南

感谢你关注 ARG。除非你明确另作说明，提交给项目并有意纳入的贡献按 [Apache License 2.0 第 5 条](LICENSE) 处理。请仅提交你有权贡献的内容，第三方代码保留原始声明并记录来源。如发现署名、授权或素材问题，请联系项目维护者，涉及隐私时请参照 [安全策略](SECURITY.md)。

## 开始之前

1. 阅读 [README](README.md)、[设计基线](docs/design/design-baseline.md) 与 [SDD](docs/design/sdd/README.md)，沿用已确认的产品与领域规则。
2. 使用 Node 24.14+/26 与 pnpm 12.31.0，运行 `pnpm install --frozen-lockfile` 与 `pnpm check`。
3. 只使用合成数据、本机隔离 PostgreSQL（`arg_test` 与独立 schema）与虚构账号；不要使用真实文书、真实微信账号、线上令牌或生产数据库。

## 开发约束

- **可修改性优先**：让一次调整只影响一处实现，用测试保护已有行为；避免为假想需求预建抽象层、插件系统或重写。
- **公共契约唯一来源**：`packages/contracts/openapi.json` 与 `document.schema.json` 是公共契约来源，客户端类型通过 `pnpm contracts:generate` 生成；不要手改 `packages/contracts/api.d.ts`。修改契约时同步更新测试、样例、Mock 与相关端，并在 PR 说明兼容性。
- **权限在服务端判定**：`apps/server` 统一校验资源、操作与分派权限；客户端只依据服务端返回的授权结果控制入口，不自行复制权限表。新增或修改权限逻辑必须补充正例与反例测试（跨用户文书/版本/导出/分享/邀请/教学开放时间/裁定/撤销授权/只读写入等）。
- **迁移只追加**：`apps/server/migrations/*.sql` 已执行迁移不可改写；新增迁移需要覆盖新库初始化与旧库升级测试。
- **隐私与脱敏**：
  - 示例、fixture、断言与文档只能使用合成且可重现数据，保留领域结构、Unicode 跨度、引用与预期结果。
  - 禁止提交真实备案号、个人域名、AppID/AppSecret、令牌、密钥、`.env` 文件、数据库、日志、截图中的真实信息、本机绝对路径或真实文书/成绩。
  - `pnpm run privacy:check` 会扫描当前候选内容（HEAD、暂存、未暂存、未跟踪与禁止路径）并返回脱敏结果（`路径:行 [类别]`），同时检查 workflow 是否引用 secrets/写权限/SSH；`--archive` 可检查源码/产物压缩包，`--history` 检查可达历史对象。不要为通过检查而添加整目录宽泛豁免；合成哨兵测试见 `tests/privacy-check.test.ts`。
  - 国内生产 Web 的 ICP 备案号只能由部署侧私有配置注入，公开源码、默认构建、测试与桌面/小程序不得硬编码真实值。
- **禁止装饰渐变**：CSS、内联样式、SVG、Canvas、WXSS、导出模板与静态资源使用纯色、清晰描边和克制的状态色；不要添加装饰渐变背景、按钮、骨架屏或分享图渐变。
- **界面规范**：遵循共享 UI 样式源与设计令牌，避免用负边距、绝对定位或 `!important` 叠加补丁；修改公共样式需列明受影响页面与复现路径，并在真实浏览器验证（含 1440/1280/1024、窄窗口、100% 与 125% 缩放、键盘焦点、长文本与空态）。
- **文案**：简洁说明用户可执行的操作与结果，不写开发过程自述；保留必要的隐私告知、错误恢复与不可逆操作提示。

## 分支、提交与 PR

- 每个目的一个聚焦提交；标题使用 `type: English imperative summary`（如 `fix: block stale decision confirmations`、`docs: document self-hosting`），句末不加句号。
- 不在提交中混入无关格式化或全库改写；提交前检查 `git diff` 范围。
- 提交前运行与本次改动相关的验证，至少 `pnpm check`；涉及数据库/界面/客户端时按 README 运行对应集成/验收脚本，并在 PR 记录真实通过、失败、跳过、环境与原因。不要删除断言、缩小测试范围或把 SDK/模拟器结果说成真实平台通过。
- 使用 [PR 模板](.github/pull_request_template.md) 描述：用户能做什么、改动入口、验证证据、隐私/兼容性影响与未验证项。视觉变更附**脱敏**截图。
- 不要提交任何密钥或部署配置；CI 对 pull request 不提供 secrets 或写权限。

## 报告问题

- 功能/文档问题可使用仓库 Issue 模板（含复现步骤、预期/实际结果、环境与合成样例）。
- 安全与隐私问题不要在公开 issue 中描述可利用细节或粘贴真实数据，请按 [SECURITY.md](SECURITY.md) 私密披露。
- 行为交流遵循 [行为规范](CODE_OF_CONDUCT.md)。

### 提交身份与历史检查

首次贡献前用 `git var GIT_AUTHOR_IDENT` 和 `git var GIT_COMMITTER_IDENT` 在本机核对两个身份。希望隐藏邮箱时，在 GitHub 的 Emails 设置复制本人完整的 noreply 地址，再用 `git config --local user.email "<地址>"` 配置。配置只影响后续提交。不要把身份输出贴到 issue。

提交前运行 `pnpm run privacy:check`。推送前运行 `node scripts/privacy-check.mjs --since "$(git merge-base origin/main HEAD)"`，检查当前文件、增量提交署名、消息及中间版本，包括添加后又删除的文件。手机号格式的邮箱会阻止通过。旧版同一路径已有的备案号只在增量历史中提示复核，当前文件和完整历史检查仍会阻断。首次公开前另做全历史和远端审查，不能用增量通过代替。已推送的历史请与维护者协调处理。
