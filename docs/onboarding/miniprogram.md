# 微信小程序成员开工指南

给 Agent 的首条指令

> 阅读根目录 AGENTS.md、docs/collaboration.md 和本文件，按本次分工直接做到可运行、可验收。代表小程序参与公共 API 设计，一次汇总邀请、接受、进度与失败反馈需求交后端协调。用 Mock 连续完成移动端，服务可用后复测。把下方场景作为自测起点，跑通后继续其余已分配功能。只暂停确实受阻的部分，最后集中报告验证结果和遗留项。未经授权不上传、不申请发布或接触正式密钥。

**本地准备**　从最新主线新建个人工作分支。在根目录用 Node 24.14+（24 系列）或 26、pnpm 12.4.2 运行 `pnpm install --frozen-lockfile`、`pnpm check`，再运行 `pnpm mock`，按[联调样例](../../packages/contracts/README.md)验证。初始化微信原生 TypeScript 与 TDesign，在开发者工具中预览邀请并接受。当前应用只有包清单，首个 PR 补充所选依赖版本、启动命令及验证步骤。

**开工前**　按[决策复用与职责边界](../collaboration.md#决策复用与职责边界)核对已有决策和在途工作。在 `apps/miniprogram` 沿用 DD-025、026、033。自主设计微信端交互，复用后端身份、分派及授权结果。与工作台共用同一邀请样例和预期状态，不复制 Vue 组件、完整编辑模型或角色权限表。

**范围**　[SDD §4.5](../design/sdd/workbench.md)、[微信技术评审](../design/sdd/miniprogram-options.md)。原生 TypeScript、WXML、WXSS、TDesign，接入统一 NestJS。小程序不做复杂任务创建和管理、完整论证图编辑、标注规范管理、复杂裁定工作台。

**联调样例**　查看邀请、确认接受、列表显示、进度刷新。用 Mock 覆盖过期、错账号、重复点击、请求超时后重查及拒绝订阅。转发明确设置中性封面。身份关联待负责人定案，不能默认创建第二个账号。

**自动化与交接**

1. Agent 检查类型、构建 npm、验证无浏览器或服务端专属依赖。依据 [miniprogram-ci](https://developers.weixin.qq.com/miniprogram/dev/devtools/ci.html) 配置可复现构建。预览和上传涉及凭据时交负责人。
2. 在装有微信开发者工具的环境，用 [miniprogram-automator](https://developers.weixin.qq.com/miniprogram/dev/devtools/auto/quick-start.html) 驱动页面导航与列表断言。记录工具版本、测试账号类型、失败步骤及脱敏截图。环境不具备时明确未运行。
3. 队友用真机和两个身份在聊天里转发，检查封面、错误接收者、同人电脑续接、拒绝提醒、关闭调试后联网。PR 分列模拟器与真机证据，标记待组长核验的项目。

**视觉交接**　按[前端开发规范](../collaboration.md#前端开发与视觉交接)，优先使用 TDesign 默认组件和微信原生交互，在小程序内集中维护主题覆盖。用长任务名、同名组织和失效邀请验证窄屏可读性。调整主题后，确认仍能辨认目标空间、接受状态和下一步操作。
