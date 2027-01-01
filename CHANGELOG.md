# 变更记录

本文件记录面向使用者和贡献者的重要变更。版本号以各包 `package.json` 与桌面端版本为准（当前桌面 `1.2.0`）。

## [未发布]

### 许可与分发

- 原创软件和随附文档采用 [Apache License 2.0](LICENSE)，新增 [NOTICE](NOTICE) 与[品牌使用说明](TRADEMARKS.md)。
- 工作台和服务端构建时生成第三方许可声明，桌面端随包附带，小程序从「关于 ARG」查看。依赖声明的复核方式见[许可说明](docs/licensing.md)。

### 隐私、安全与部署分离

- 工作树移除真实 ICP 备案号与个人域名/账号/AppID；生产 Web 备案号改为私有发布配置注入 (`/opt/arg/site-config.json` → `ops/build-production.sh` → `VITE_ARG_SITE_ICP`)，`ARG_RELEASE=1` 直接构建也强制校验；默认构建与第三方自托管不显示备案项；桌面端与小程序不继承站点配置。
- 新增 `ops/site-config.mjs` 结构化产物校验：解析 `index.html` 要求挂载点与入口脚本，仅跟踪实际引用的 JS/CSS 模块（含动态导入与 `@import`），剥离注释后校验可执行脚本恰好包含配置备案号，拒绝空白首页、仅注释、未引用/陈旧脚本、混合或错误备案号、缺失资源与路径逃逸；无备案默认构建校验所有文本资产不含备案号。
- `ops/release.py` 移除硬编码仓库/域名，改读服务器私有 `release-config.json`；切换前结构校验新 Web 产物，探针逐字节核对线上首页与全部递归引用资源并确认可执行脚本含配置备案号，缓存旧资源或缺失备案会失败并恢复旧版本；新增服务器侧 `deploy-local` 流程、`/opt/arg/approved-commit` 审批门禁、严格递增运行号与 `/opt/arg/deploy.log` 审计记录。
- 公开 CI 移除部署任务、SSH 主机公钥、上传密钥与个人域名，只保留只读 `pnpm check`；同一源码仓库的发布改由受控环境/服务器侧通过 `ops/deploy-from-checkout.sh` 与 `arg-release deploy-local` 按已核验提交执行，生产配置位于仓库外。旧提交工作流重跑受审批与运行号门禁阻断；旧上传密钥撤销待负责人执行。
- 重构 `scripts/privacy-check.mjs` 与测试：删除所有个人专属硬编码规则；通用检测器覆盖 Git HEAD/暂存/未暂存/未跟踪/历史对象、忽略项列出、超长行与 >2 MiB 文件、拆分/编码哨兵、二进制/图片/PDF/Office/压缩包/视频分类、安全解包与人工复核哈希清单、禁止路径与 CI 权限；个人专属规则改由仓库外权限受限文件通过 `--local-rules` / `--require-local-rules`（`ARG_PRIVACY_LOCAL_RULES`）加载，缺失或权限过宽即阻断，公开 CI 不读取。
- 新增 `.github/privacy-review.json` 人工复核清单（对象哈希、类别、理由与 `reviewed` 状态），当前工作树内公共页面/图标/设计说明已核对登记；修改后哈希失效即阻断。
- 内置劳务案示例改为完全虚构的法院、案号与当事人（保持长度、Unicode 跨度与预期关系不变）；过时验收截图/录屏与内部过程稿从工作树移除，但仍保留在同一仓库 Git 历史中，公开前由负责人决定历史信息处置。
- 桌面端打包默认 API 地址改为占位示例，自托管通过 `ARG_DESKTOP_API_BASE` 或私有 `api-base.txt` 配置；小程序云端地址与 AppID 改为示例占位，自托管自行配置。
- 移除原型页面中的装饰性径向渐变背景；分享图保持纯色扁平渲染。

### 文档与工程

- 重写根 README，补齐用途、脱敏示意、支持范围、架构、先决条件、启动、演示角色、测试、构建、自托管、配置、MCP、限制与排障；明确沿用同一原仓库与历史，不另建“干净快照”仓库。
- 新增 CONTRIBUTING、SECURITY、行为规范、变更记录、Issue/PR 模板、[许可证与来源清单](docs/licensing.md) 与 [NOTICE](NOTICE)；保留根包 `private: true`，未选择或添加 `LICENSE`。
- 修复打开云文书时文库异步刷新替换条目导致编辑锁停在“正在准备编辑…”的竞态（按条目 ID 重新解析，并补充回归测试）。
- `scripts/privacy-check.mjs` 在无 Git 元数据的源码归档中回退为文件系统扫描，保证从源码包运行 `pnpm check` 可复现。
- 离线盘点本地锁文件依赖许可（直接 50 项；传递树 889 个包实例，含 2 个缺少许可字段的传递包与需特别核对的宽松/copyleft 组合），未联网上传私有清单，后续补齐来源记录和构建声明。

## [1.2.0] 早期交付版本

- 提供 Web/桌面 React 工作台、NestJS + PostgreSQL 后端（迁移 001–034）、微信小程序、共享契约/领域/标注引擎/UI 包。
- 支持个人文书与版本、任务协作与角色权限、分配与均衡分配、分享（含私密卡片与定向邀请）、通知、教学学情/批阅/反馈/回放、导出与 SVG 论证图、远程 MCP（工具能力见 [MCP 能力矩阵](docs/design/mcp-capability-matrix.md)）。
- 1.2.0 及更早历史详见 Git 历史与 [设计基线](docs/design/design-baseline.md)、[SDD](docs/design/sdd/README.md)。
