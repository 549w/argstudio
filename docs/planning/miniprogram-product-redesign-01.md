# ARG 微信小程序产品设计修订与原型重构交付报告

- 编号：miniprogram-product-redesign-01
- 日期：2026-12-25
- 依据：设计基线 v0.61（DD-071–DD-074、DD-068、DD-070、DD-063）、SDD v0.2.5、契约 0.12.0（`POST /invitations/{id}/decline`，迁移 019）
- 参考前序只读审计：[miniprogram-product-audit-01.md](miniprogram-product-audit-01.md)
- 工作区说明：本轮开始前工作区已有负责人/其他成员的 v0.59、v0.60 设计文档未提交改动；执行期间工作台与服务端存在并行进行中的改动（`apps/workbench`、`apps/server` 其他文件与迁移 020）。本报告只统计本轮小程序任务范围内的改动与验证，不将并行改动视为本轮成果或已验收。

---

## 1. 修改前的小程序现状审查

对照前序审计与重构前实际代码（分支 `fix/miniprogram-engineering-hardening`，HEAD `c4c67af`）：

| 维度 | 修改前实际状态 | 主要问题 |
|---|---|---|
| 导航与路由 | 7 个普通页面，无 `tabBar`：`index`（欢迎/身份/服务地址/邀请/按钮栈）、`assignments`、`assignment`、`invitation`、`notifications`、`device-login`、`share` | 首屏是品牌与诊断信息；通知藏于按钮；接受邀请后回到冷启动聊天卡片无任务出口；“我管理的任务”混在“我参与的任务”且只进分享页 |
| 任务与详情 | 只有参与者视角；创建者/教师看不到参与者、提交状态与截止；进度页是 8 行字段表 | 展示“分派 `<id>` / 任务文书 `<id>` / 当前保存版本 `<uuid>` / 电脑端可用操作”；无法表达“已提交 V7，之后又编辑 V8”；无“我创建的”任务与任务级详情；无拒绝邀请；接受后无“放入我的文书库”入口；无任务说明/可读文书信息 |
| 通知 | 通知页混入“提醒偏好/总偏好/关闭全部提醒”；只映射 6 种 kind；行内容为“任务 `<taskId>`”；创建者通知（accepted/submitted）无 assignmentId/invitationId，点击先标已读再显示“没有对应的任务或邀请” | 7 类真实服务端事件退化为“任务更新”；无未读角标/未读视觉层级；无可达目标时仍有标记已读与死路；暴露服务端订阅模型 |
| 我的 | 无独立“我的”；退出按钮在首页主按钮上方且无确认；首页显示“当前身份（内部 ID）”“服务地址（ARG 测试服务）” | 无可发现账号归属；内部标识/环境信息进入正式界面；无关于/隐私政策/用户协议/电脑登录说明 |
| 邀请与分享 | 邀请页“转发给他人”对任意打开者可见；受限邀请从首页列表进入仍显示接受按钮，提交后因缺 `shareTicket` 失败且提示“核对账号/请求无效”；多份分派显示原始 `taskDocumentId`/分派 ID；分享页显示任务 ID、文书 ID、定向 actor ID；进入返回即清空已准备私密分享 | 受限邀请无上下文无法完成核验；对象不可读；已准备状态易丢；邀请页越权转发 |
| 设备登录 | 安全逻辑完整，但文案出现“内部 ID”“演示账号”，设备类型重复展示，登录态无返回 | 工程语境进入用户界面 |
| 状态与体验 | 各页 `onShow` 无条件清空重载；无下拉刷新；401/403/410 部分复用不准确文案；缺 ID 时“重试”无动作；`assignment/index.json` 漏注册 `t-tag` 导致状态标签不渲染 | 闪烁、死路与错误提示误导 |
| 用户可见标识 | 首页身份 ID、服务地址、分派/任务/文书/版本 ID、分享/通知/设备文案中的 ID 与内部枚举、环境名 | 违反 DD-068 与 DD-057；集中在 `services/view.ts` 拼接原始契约字段 |

---

## 2. 新的信息架构

```
底部原生 tabBar（三个一级入口，无“文书”一级菜单）
├── 任务（pages/index/index，保留 ?notice={id} 订阅消息落地）
│   ├── 我参与的
│   │   ├── 待接受的邀请（置顶、强调样式、受限提示“需从聊天卡片打开”）
│   │   ├── 进行中的任务（按任务分组；待分派状态；每份任务文书阶段/截止/提交状态）
│   │   └── 已结束（分组在底部）
│   └── 我创建的
│       └── 每任务卡片：参与者头像/昵称与各自提交状态、截止日期与相对状态、查看详情/分享邀请
├── 通知（pages/notifications/index，未读角标）
│   └── 时间倒序；未读点+“未读”文字；点击重查→标已读→进入任务详情/邀请；失效移除并有“查看我的任务”；全部标为已读；无订阅总偏好
└── 我的（pages/me/index）
    ├── 账号显示名 + 首字头像 + 已通过微信登录
    ├── 电脑端登录步骤说明
    ├── 关于 ARG / 隐私政策 / 用户协议（pages/about/index）
    └── 退出登录（确认弹窗）

非 Tab 详情页
├── 任务详情（pages/task/index?task= | ?assignment=）
│   ├── 创建者/受托管理视角：参与者列表、提交状态、关联文书（阶段/截止/已分派/已提交/裁定者/定稿）、分享邀请、电脑端管理提示
│   ├── 参与者视角：任务信息、任务文书基本信息（类型/案号/法院/案由/规范/命题关系数）、自身状态、放入我的文书库、按副本截止提醒、到电脑继续
│   ├── 双身份：创建者视角下增加“我也参与了这个任务”区块
│   └── 无编辑/提交/裁定入口
├── 邀请（pages/invitation/index?id=）：接受/拒绝、受限卡片上下文、登录保留、过期/已接受/关闭/无权、放入我的文书库
├── 分享（pages/share/index?task=&title=）：可读角色/范围/受众/有效期、普通转发、受限私密分享两步且失败不降级、保留有效准备状态
├── 电脑登录确认（pages/device-login/index?scene=）：设备类型、六位确认码（保留前导零）、到期时间、显式同意/拒绝
└── 旧入口兼容（pages/assignment/index?id=）：重定向到任务详情
```

---

## 3. 页面与交互改造清单

| 页面/模块 | 改造内容 |
|---|---|
| 全局 `app.json` / `app.scss` | 原生三 Tab 与 6 个 PNG 图标（任务/通知/我的）；暖白底 `#f4f3ef`、墨色字、墨蓝强调 `#2d4a77`、克制细线卡片、统一 SVG 图标；集中字号/间距/圆角/语义色 tokens；TDesign 按钮宽度与描边修正（微信原生 button 默认 184px 覆盖问题）；安全区底部留白；统一状态卡、banner、chip、avatar、空态与加载样式 |
| 任务 Tab（`pages/index`） | 两分区（我参与的/我创建的）；待接受邀请置顶卡片；按任务分组、待分派、进行中/已结束；我创建任务每卡展示参与者、提交状态、截止/逾期/未设截止；进度单卡失败显示“提交状态暂时无法读取”并重试；下拉刷新；静默刷新失败保留旧数据并提示；旧账号响应隔离；通知落地 `?notice=` 登录保留并跳转任务详情/邀请 |
| 通知 Tab（`pages/notifications`） | 独立入口 + 未读角标；完整映射 13 类服务端事件 + 未知兜底“任务通知”；任务名由 `/tasks` 与待接受邀请解析（无原始 ID）；倒序/未读点/“未读”文字；点击重查、标记已读、目标跳转；失效移除并给返回任务出口；全部标为已读（逐条调用既有接口，部分失败提示）；移除提醒偏好/总偏好卡片 |
| 我的（`pages/me`） | 账号显示名/首字头像（不展示内部 ID）；登录/失败态；电脑端登录说明展开；关于/隐私政策/用户协议页面；退出登录确认、清除本机令牌/数据/角标与 Toast；仅同步未读角标 |
| 关于（`pages/about`） | 关于 ARG、隐私政策、用户协议三段自包含文案（文案草稿，待 T-40 审定）；文档切换与导航标题；无外部链接 |
| 任务详情（`pages/task`） | 创建者/参与者/双身份视角；创建者读取 `/tasks/{task}/progress` 与 `/participants`，展示参与者与每人状态、文书阶段/截止/已分派/已提交/裁定者/定稿；读取失败可重试；参与者读取每份分派的 `Workspace` 展示文书基本信息与自身状态；放入我的文书库（判重+独立副本）；截止前提醒我（仅用户 accept 才登记；拒绝/异常不登记；409 重新读取并提示）；到电脑继续说明；权限失效清空本地详情；登录恢复；无编辑/提交/裁定控件 |
| 邀请（`pages/invitation`） | 接受/拒绝（确认弹窗）；`acceptWithRecheck` 保留；拒绝调用 `POST /invitations/{id}/decline` 并处理 409/410/401；受限邀请缺原卡片上下文时隐藏接受按钮并说明；验证不可用保留入口；登录保留定位且不自动接受；接受后加载文书标签、放入我的文书库并显示已放入；过期/已接受/关闭/无权/缺链接分别说明并给出口；移除转发按钮；支持等待/多文书标签 |
| 分享（`pages/share`） | 可读角色/范围/受众/有效期；任务标题来自 query 或 `/tasks`；范围映射由 `/tasks/{task}/progress` 生成；普通转发；受限先准备私密分享再转发；保留仍有效的已准备状态、过期提示重备；清理竞态/失败不降级；403 清列表并说明；空态与返回 |
| 电脑登录确认（`pages/device-login`） | 清理“内部 ID/演示账号/重复设备类型”；展示设备类型、六位码、到期时间；显式同意/拒绝；登录失败保持可重试；失效/无权给出返回出口；旧响应隔离 |
| 旧分派页（`pages/assignment`） | 保留路由兼容并重定向任务详情；删除已合并的 `pages/assignments` |
| 服务层 | `api.ts` 增加任务进度/参与者/文书库列表/save-as/拒绝邀请；新增 `library.ts`、`ui.ts`；`wechat.ts` 新增 `hasPrivateEntry`；重写 `view.ts` 为纯视图模型（期限、提交状态、通知、分享、文档信息、任务分组、创建者汇总、错误文案），页面与展示字段不包含内部标识 |
| 契约/服务端/Mock | `POST /invitations/{id}/decline`（契约 0.12.0，迁移 019 `acceptances.declined`）；拒绝后重新邀请不复用旧链接；Mock 增加拒绝、`GET /documents`、`POST /assignments/{id}/save-as`、`GET /tasks/t9/progress|participants` 夹具；`packages/contracts/README.md` 增补 0.12.0 说明 |
| 测试 | 重写 `tests/miniprogram.test.ts` 52 项（服务层、视图模型、页面状态机、静态组件声明、可见文本标识/工程词扫描、无编辑提交控件）；`tests/server.test.ts` 增加拒绝邀请 PostgreSQL 用例（pg 条件执行）；重写 `e2e/flow.mts` 为 11 项新界面流程 |

---

## 4. 修改文件列表（本轮小程序任务范围）

**新增**

- `apps/miniprogram/miniprogram/pages/me/`（`index.ts/json/wxml/scss`）
- `apps/miniprogram/miniprogram/pages/task/`（`index.ts/json/wxml/scss`）
- `apps/miniprogram/miniprogram/pages/about/`（`index.ts/json/wxml/scss`）
- `apps/miniprogram/miniprogram/services/library.ts`、`services/ui.ts`
- `apps/miniprogram/miniprogram/assets/icons/*.svg`（28 个）
- `apps/miniprogram/miniprogram/assets/tab/*.png`（6 个）
- `apps/server/migrations/019.sql`
- `docs/planning/miniprogram-product-redesign-01.md`（本报告）
- `docs/planning/miniprogram-product-audit-01.md`（前序只读审计，工作区既有未跟踪文件，保留）

**修改**

- `apps/miniprogram/miniprogram/app.json`、`app.scss`
- `apps/miniprogram/miniprogram/pages/index/index.{ts,json,wxml,scss}`
- `apps/miniprogram/miniprogram/pages/notifications/index.{ts,json,wxml,scss}`
- `apps/miniprogram/miniprogram/pages/invitation/index.{ts,json,wxml,scss}`
- `apps/miniprogram/miniprogram/pages/share/index.{ts,json,wxml,scss}`
- `apps/miniprogram/miniprogram/pages/device-login/index.{ts,json,wxml,scss}`
- `apps/miniprogram/miniprogram/pages/assignment/index.{ts,json,wxml,scss}`（旧入口重定向）
- `apps/miniprogram/miniprogram/services/api.ts`、`view.ts`、`wechat.ts`
- `apps/miniprogram/e2e/flow.mts`、`apps/miniprogram/README.md`
- `apps/miniprogram/project.config.json`（工作区既有开发者工具格式/Sass 配置改动；本轮仅经 Prettier 格式化，保留内容）
- `apps/server/src/invitations.ts`、`scripts/mock.mts`
- `packages/contracts/openapi.json`、`api.d.ts`、`README.md`
- `tests/miniprogram.test.ts`、`tests/server.test.ts`
- `docs/design/design-baseline.md`（v0.59→v0.61；含负责人/其他成员既有 v0.60 改动，本轮追加 DD-071–DD-074、T-40、§17）
- `docs/design/ARG-SDD-v0.2.md`（v0.2.4→v0.2.5；含既有 v0.60 改动，本轮更新 §4.5、§4.16、§8、§10、§11 与修订记录）

**删除**

- `apps/miniprogram/miniprogram/pages/assignments/`（已并入任务 Tab）

**工作区存在但不属于本轮的并行改动（未触碰）**

- `apps/workbench/**`（工作台 v0.60 改造进行中）
- `apps/server/src/app.ts`、`contracts.ts`、`documents.ts`、`http.ts` 与 `apps/server/migrations/020.sql`、`packages/contracts/openapi.json` 中 `deleteDocument` 等并行改动
- `prototypes/` 等既有未跟踪目录

---

## 5. 自动化测试结果

| 检查 | 结果 | 说明 |
|---|---|---|
| `pnpm --filter @arg/miniprogram typecheck` | 通过 | — |
| `pnpm --filter @arg/miniprogram test` | 通过：52 tests | 服务层、视图模型、页面状态机、静态 WXML 组件声明、可见标识/工程词扫描、无编辑提交控件 |
| `pnpm typecheck`（根） | 通过 | 含测试、服务端、并行工作台源码（当时状态） |
| `pnpm run lint` | 通过 | 0 errors |
| `pnpm contracts:check` | 通过 | 生成类型与 OpenAPI 一致（含 0.12.0） |
| `pnpm check:deps` | 通过 | 157 modules，无依赖边界违规 |
| `pnpm run format:check` | 本轮文件通过；全仓当时因并行 `apps/workbench/src/App.vue` 未格式化失败 | 未修改不属于本轮的 workbench 文件 |
| `pnpm test`（全仓） | 31 个文件 207 项通过，1 个文件（postgres）跳过；`tests/server.test.ts` 中 80 个 pg 用例跳过 | 含并行工作台新增测试；pg 未配置 `ARG_TEST_PG=1`，服务端拒绝邀请 PostgreSQL 用例未执行 |
| `pnpm --filter @arg/miniprogram test:e2e` | 通过：11 项开发者工具模拟器界面流程（多次运行，含连续 2 次通过） | 微信开发者工具 Stable 2.01.2510290 / 基础库 2.32.3 + 根目录 Mock（`MOCK_MANAGER=1`、订阅模板、`MOCK_DUE=1`）；截图输出 `tmp/miniprogram-e2e/`（已忽略） |

---

## 6. 真实业务验证结果（按证据类型区分）

1. **Mock/单元测试（已通过）**：上述 52 项；包括登录/会话恢复、邀请接受与超时重查、拒绝邀请、受限卡片上下文、错误映射、旧响应隔离、创建者/参与者任务详情、放入文书库、提醒订阅接受/拒绝/409、通知映射与已读、分享私密清理与不降级、设备登录显式同意/拒绝与失效。
2. **契约/服务端编译与边界（已通过）**：OpenAPI 0.12.0 生成类型、边界检查、`tests/server-boundaries.test.ts`；服务端 `declineInvitation` 实现与迁移 019 已写入；`tests/server.test.ts` 新增拒绝邀请与重新邀请的 PostgreSQL 集成用例。**未执行**：本机没有配置 `arg_test` PostgreSQL（`ARG_TEST_PG=1`），拒绝邀请的真实数据库行为未实测；不宣称服务端端到端通过。
3. **微信开发者工具模拟器（已通过，Mock 数据）**：11 项 `test:e2e` 界面流程在模拟器 + 本机 Mock 下通过，覆盖：任务 Tab 两分区与创建任务参与者/状态、打开邀请并接受、放入我的文书库、参与者任务详情、创建者任务详情与分享入口、分享页可读标签与受限私密分享准备/不降级、通知 Tab 未读→打开→已读、接受后任务 Tab、`?notice=n1` 订阅落地、受限邀请缺原卡片、设备登录不可用不降级、我的与隐私政策。模拟器不支持 `isPrivateMessage` 时先验证不降级，再临时替换 `wx.updateShareMenu` 验证成功参数与转发按钮；这不代表真机平台行为。
4. **真实微信真机 / 测试服务（尚未验证）**：未执行真实 `wx.login` + 测试服务登录、两个微信账号转发/私密消息送达、订阅消息真实送达、真实扫码电脑登录确认、弱网/断网、换号隔离、双端同一分派交接。真机验收需按 `apps/miniprogram/README.md` 清单由负责人/成员另行记录，不能将 Mock/模拟器结果写成真机通过。
5. **视觉验证**：已通过模拟器截图人工检查 01–12 及创建分区截图（`tmp/miniprogram-e2e/`）：发现并修复 TDesign 按钮被微信原生 `button` 默认 184px 宽度覆盖、描边按钮在 Skyline 下无可见边框、邀请页截止时间换行、任务详情分享入口在首屏之外等问题；最终截图确认按钮全宽、层级清晰。具体色值/字号/图标仍待负责人视觉评审（T-18、T-38）。

---

## 7. 尚未解决的问题

1. **任务说明与要求**：契约无自由文本说明字段，当前仅展示任务名、职责、阶段、截止、创建者等已有信息，未伪造说明（T-40）。
2. **多文书可读名称**：`Assignment` / 任务页 `/tasks` / 分享邀请列表不直接带文书可读名称；任务详情通过 `Workspace.document.metadata` 读取（类型/案号/法院/案由），任务列表与邀请卡片在多文书时以“任务文书 N”兜底；分享页通过 `/tasks/{task}/progress` 的 `kind` 映射（匹配不到时为“指定文书”）；指定成员显示名无法从现有接口可靠取得（显示“指定成员”）（T-40）。
3. **通知人物与摘要**：Notification 仅有 kind/taskId/assignmentId/invitationId/read/createdAt；客户端已映射全部既有事件并用 `/tasks`、待接受邀请解析任务名，但没有触发者昵称与内容摘要（T-40）。
4. **微信头像/昵称**：`GET /me` 仅提供 displayName（默认“微信用户”），当前使用显示名 + 首字头像占位；真实微信头像昵称获取、授权与隐私边界未实现（T-40）。
5. **隐私政策/用户协议**：`pages/about` 文案为符合当前产品事实的草稿，正式法律文本、主体与联系方式待负责人/合规审定（T-40）。
6. **生产环境配置**：`services/env.ts` 仍将 `trial`/`release` 指向测试服务 `https://arg.imjhy.com/api`，未建立生产环境档位与构建校验（T-40 / 既有 D-09）；界面已不展示环境名。
7. **拒绝邀请的通知语义**：目前拒绝不产生服务端通知事件；是否告知邀请方、如何呈现未定（本轮未擅自新增事件）。
8. **放入我的文书库的版本与去重**：当前固定使用客户端已知的当前保存版 `versionId` 调用既有 `save-as`，放入前用 `/documents` 的 `origin.assignment` 判重并禁止重复点击；更细的版本选择、并发重复放入与正式去重规则仍属 T-37。
9. **任务列表兜底文案与角色**：多份任务文书在任务 Tab 仅以“文书 N · 阶段”区分；创建者/参与者视角之外，受托管理（canManage 且非 created）显示“受托管理”；需要进一步产品确认展示字段。
10. **Web 工作台并行改造与标识清理**：见 §9；小程序未改动工作台。
11. **视觉细节**：具体色值、字号下限、图标造型、动效与安全区在多个机型/大字号下的表现仍待视觉评审（T-18、T-38）。

---

## 8. 需要负责人决策的事项

| 编号 | 事项 | 建议与影响 |
|---|---|---|
| D-01 | T-40 展示字段补齐（任务说明与要求、多文书可读名称、通知人物/摘要） | 建议前端/后端协商在契约中补充只读展示字段或批量摘要接口，保持权限与身份键不变；补齐前客户端使用可读兜底，不展示内部 ID。涉及契约版本与工作台/小程序同步。 |
| D-02 | 真实微信头像/昵称与账号资料 | 建议明确是否需要用户授权头像/昵称及服务端存储/展示边界；当前仅显示 `GET /me` 的显示名 + 首字头像。若采集需隐私政策同步与后端字段。 |
| D-03 | 拒绝邀请是否通知邀请方 | 当前仅写入拒绝记录并阻止接受，不产生通知；如需告知可新增事件类型（需契约/服务端/三端文案评估），不建议客户端伪造。 |
| D-04 | 放入我的文书库的固定版本与重复放入语义（T-37） | 当前放当前保存版本并按来源分派判重；建议确认是否固定当前保存版/最新提交版、是否合并去重与并发保护。 |
| D-05 | 正式隐私政策与用户协议文本、生产环境地址/发布配置（T-40） | 建议负责人/合规审定法律文本并给出正式 API 域名与发布检查；当前界面已去除环境文案，但构建仍指向测试服务。 |
| D-06 | 小程序是否未来支持创建邀请/移动端管理 | 本轮严格按 DD-026/DD-060 保持创建与分享准备在工作台、小程序只承接分享传播与接收；如后续需要需单独立项。 |
| D-07 | Web 工作台内部标识剩余项（DocumentEditor 兜底） | 建议工作台负责人确认并清理 `DocumentEditor.vue` 中 `names.get(id) ?? id` 等兜底展示，确保孤立/导入对象也不展示原始 ID；本轮仅报告，未修改工作台。 |

---

## 9. Web 工作台中与小程序相关的用户可见页面技术标识检查

检查时间：2026-12-25 约 16:00（工作区工作台正处于并行改造中，结论按当时快照记录，不代表最终状态）。

- 当前快照中，任务页（`TaskCenter.vue`、`TaskDetailDialog.vue`）、任务管理（`CloudTaskManagement.vue`）、通知（`App.vue` 通知列表 fallback 已为“任务通知”）、设备登录、版本历史、云端导出等与小程序相关的主要页面已基本移除分派/任务/文书/版本 ID 的直接展示；任务卡片、参与者、进度进度与邀请列表改用标题、参与者名称、角色、阶段、时间、中文状态（例如 `TaskCenter.vue`、`CloudTaskManagement.vue:219` 使用“文书 N · 阶段”）。
- **仍发现的问题**：`apps/workbench/src/DocumentEditor.vue` 在名称映射缺失时直接把内部对象 ID 作为可见文案兜底：
  - 模板展示：`DocumentEditor.vue:2358`（多选标签 `names.get(id) ?? id`）、`:2751`（同类多选列表）、`:3325`（关系菜单操作数）、`:3423`（关系操作数选择器 `code-badge`）。
  - 脚本中的同名兜底还会进入菜单/反馈文案：`DocumentEditor.vue:488`、`:643`、`:865`、`:1541`（`names.value.get(...) ?? id/arg`）。
  - 触发条件：孤立引用、旧/导入数据或尚未生成显示名的对象；正常已命名对象显示为“P…”或可读表达式。建议统一改为“未命名命题/未命名关系/未知对象”等业务兜底，不展示原始 ID。
- `CloudReview.vue` 的 `displayElement` 已兜底为“标注对象”，`DocumentSnapshot.vue` 兜底为“命题/关系”，未发现原样 ID；但若后续新增显示名映射仍需沿用该原则。
- `VersionHistory.vue:329` 在个人文书路径仍显示“另存为独立副本”文案（非标识泄露）；与 v0.60 纯云端模型的关系由工作台并行改造继续收敛，本报告仅记录。

---

## 10. Git 状态与提交信息

- 当前分支：`fix/miniprogram-engineering-hardening`（未推送）。
- 工作区同时存在：本轮小程序任务范围内的修改/新增/删除文件（见 §4）、并行进行中的 `apps/workbench/**` 修改与新增、服务端并行接口/迁移 020、既有未跟踪 `prototypes/` 与 `docs/planning/` 历史文件；以及 `apps/miniprogram/project.config.json` 的既有本地配置改动。
- 因工作区存在他人未提交/并行改动，且 `docs/design/design-baseline.md` 与 `ARG-SDD-v0.2.md` 同时承载并行的 v0.60 文档改动，**本轮未创建 Git 提交**，以免混入不属于本轮的改动。建议由负责人/模块成员按范围拆分提交，例如：
  - `feat(miniprogram): redesign tabs, task detail and invitation flow`
  - `feat(server): support declining pending invitations`
  - `docs: record miniprogram product redesign and decline contract`
- 复测命令：`pnpm --filter @arg/miniprogram test`、`pnpm --filter @arg/miniprogram test:e2e`（需先关闭开发者工具合法域名校验并打开服务端口）、`pnpm contracts:check`、`pnpm typecheck`、`pnpm run lint`。
