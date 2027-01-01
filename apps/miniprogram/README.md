# ARG 微信小程序

微信内的轻量协作入口：接收好友或群聊发来的任务邀请，接受或拒绝邀请，查看我参与与我创建的任务、截止时间、提交状态与通知，从任务进入关联文书的基本信息，并在需要时回到电脑端工作台完成标注、提交与裁定。小程序不编辑文书、不提交成果，不建立好友、群组或组织体系。设计依据见[设计基线](../../docs/design/design-baseline.md)（DD-071–DD-074）与 [SDD §4.5](../../docs/design/ARG-SDD-v0.2.md)；开发约束见根 [CONTRIBUTING](../../CONTRIBUTING.md)。

## 目录结构

```
apps/miniprogram
├── miniprogram/
│   ├── app.ts / app.json / app.scss   入口、底部三 Tab 与集中主题变量
│   ├── assets/tab/                    底部 Tab 图标
│   ├── assets/icons/                  SVG 功能图标
│   ├── assets/share-cover.png         转发卡片的静态封面（动态绘制失败时回退）
│   ├── pages/index                    任务 Tab：待接受邀请、我参与的、我创建的、订阅消息落地
│   ├── pages/notifications            通知 Tab：倒序、未读/已读、全部已读与目标跳转
│   ├── pages/me                       我的 Tab：微信头像与昵称首次确认及只读展示、电脑登录说明、关于入口、账号信息内确认退出
│   ├── pages/task                     任务详情：创建者/参与者双视角、放入我的文书库、截止提醒
│   ├── pages/invitation               邀请详情：接受/拒绝、受限卡片上下文、登录保留与放入我的文书库
│   ├── pages/share                    创建者分享页：任务信息、动态封面、微信私密卡片转发（受限邀请 + private activity）
│   ├── pages/device-login             电脑登录确认：明确同意/拒绝
│   ├── pages/about                    关于 ARG（集中包含隐私政策与用户协议）
│   ├── pages/assignment               旧入口兼容：重定向到任务详情
│   └── services/
│       ├── transport.ts   wx.request 适配，可替换为其他传输
│       ├── client.ts      Bearer 注入、状态码到契约错误的映射
│       ├── session.ts     会话令牌的本地存储
│       ├── auth.ts        微信登录与退出会话
│       ├── env.ts         开发者工具 Mock / 真机测试服务环境选择
│       ├── api.ts         契约接口、接受重查、拒绝、任务进度、文书库保存独立副本
│       ├── view.ts        面向用户的视图模型、文案、期限与状态映射（不展示内部标识）
│       ├── library.ts     将任务文书放入我的文书库（独立副本）
│       ├── ui.ts          Toast、确认弹窗、Tab 跳转与未读角标
│       └── wechat.ts      私密消息凭据、私密分享菜单、订阅消息请求
├── e2e/flow.mts          开发者工具自动化界面流程（miniprogram-automator）
├── project.config.json   开发者工具配置（含 pnpm 的 npm 构建关系）
└── tsconfig.json
```

网络请求、会话、分享和订阅相关的平台调用集中在 `services/`，页面只调用服务层，便于替换传输或调整界面。页面 JSON 逐一声明 WXML 使用的 TDesign 组件（`t-button`、`t-loading`），上架静态测试会检查组件声明与用户可见文本。

## 安装与检查

在仓库根目录使用 Node 24.14+（24 系列）或 26、pnpm 12.31.0：

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/miniprogram typecheck
pnpm --filter @arg/miniprogram test
pnpm check
```

`pnpm check` 在 Windows 若因 `core.autocrlf=true` 在 `contracts:check`/`format:check` 报错，先运行 `pnpm contracts:generate`，格式检查可加 `--end-of-line auto` 核对，与小程序改动无关。

## 启动

1. 根目录运行 `pnpm mock`，Mock 只监听 `http://127.0.0.1:4310`，重启后数据清空。需要额外联调数据时用环境变量开启：`MOCK_MANAGER=1`（可管理任务 `t9`、分享列表与创建者进度）、`MOCK_DUE=1`（有截止时间的副本）、`MOCK_TEMPLATE_ID=...` 与 `MOCK_TEMPLATE_FIELD=thing1`（订阅消息配置，需同时设置，字段须为 `thing1`，与后端模板配置一致）。
2. 微信开发者工具导入 `apps/miniprogram`，点“工具 → 构建 npm”。命令行需先在工具中打开“设置 → 安全设置 → 服务端口”，再运行 `cli build-npm --project <apps/miniprogram 的绝对路径>`。
3. 详情 → 本地设置勾选“不校验合法域名”（仅 Mock 调试需要）。模拟器中编译即可打开任务 Tab。

环境切换在 `miniprogram/services/env.ts`：开发者工具模拟器（`envVersion=develop` 且 `platform=devtools`）使用 `mock`，指向本机 `http://127.0.0.1:4310` 并使用固定演示身份 `demo-student`（仅开发者工具调试，不在任何用户界面展示环境名或演示身份）。无法读取宿主版本时、真机预览（开发版但非 devtools 平台）、体验版与正式版（`trial`/`release`）自动使用 `test`，即 `https://arg.example.com/api（示例占位，自托管请改为自己的服务地址）` 且 `mockToken` 为 `null`，请求携带本人微信登录会话令牌。`test` 为云端环境标识，指向部署者配置的服务地址；正式发布需在微信公众平台配置 request 合法域名，AppID/Secret、模板与设备登录开关由管理员核对。

## 产品与交互约定

- **底部导航**：任务 / 通知 / 我的。不设文书一级菜单；`pages/index/index` 保留 `?notice={id}` 订阅消息落地入口。
- **任务页**：只有“我参与的”“我创建的”两个分区。待接受邀请置顶突出；我参与的按任务分组并区分进行中/已结束与待分派；我创建的每个任务显示参与者头像昵称、各自提交状态与截止/逾期，进度读取失败显示“提交状态暂时无法读取”并可重试。
- **通知页**：按时间倒序、未读点与“未读”文字双提示、Tab 未读角标；展示真实发起人、聚合数量、可读描述与截止时间（`Notification.initiator/count/taskTitle/updatedAt/deadline/target`），已处理或失效待办（`resolved`）自动隐藏；点击先重查通知，仍可见才标记已读并进入对应任务详情或邀请；失效通知从列表移除并提供“查看我的任务”出口；全部已读调用 `POST /notifications/read-all`。不展示服务端总订阅偏好，不虚构通知事件。
- **我的**：账号显示名与头像占位（不展示内部 ID）、登录状态、电脑端登录步骤说明、关于 ARG、隐私政策、用户协议、需确认的退出登录。真实微信头像/昵称与正式法律文本待 T-40。
- **任务详情**：创建者看参与者、提交状态、关联文书阶段/截止/已分派/已提交/裁定者/定稿与分享邀请；“分享邀请”直接进入任务分享页（不再从任务页发起普通开放卡片）；参与者看任务与每份任务文书的基本信息、自身状态、“放入我的文书库”、按副本“截止前提醒我”与到电脑继续指引。小程序不提供文书编辑、提交或裁定入口。
- **邀请**：可接受或拒绝（拒绝经确认后调用 `POST /invitations/{id}/decline`，已接受/失效有明确处理）；预览展示任务名称、邀请方、职责、邀请范围（整个任务/指定文书）、阶段与截止时间；受限邀请缺少原聊天卡片上下文时不显示接受按钮并说明需从原卡片打开；登录与扫码预览均不自动接受；接受结果提供“放入我的文书库”。邀请页不再提供转发按钮，分享由创建者的分享页承担。
- **分享页**：管理者扫码进入分享页（`GET /shares/{scene}` 仅管理者可解析），页面展示任务名称、创建者、截止时间与动态分享封面（品牌、头像与回退、科研/教学配色区分、长标题截断，页面预览与实际发送图片一致）；自动通过 `POST /tasks/{task}/private-share` 获取/复用任务级受限邀请、`POST /invitations/{id}/private-activity` 签发活动，并在 `wx.updateShareMenu({withShareTicket:true,isPrivateMessage:true,activityId})` 成功后显示微信任务卡片转发按钮（`pages/invitation/index?id=...`）。私密活动不可用时显示“微信私密卡片暂不可用”并允许重试，不降级为公开链接；停止/轮换能力保留在服务端（`/tasks/{task}/share/stop`、`private-share {rotate:true}`），主界面不展示低频技术操作。扫码只打开分享页、不自动加入任务；针对性教学任务与已结束任务不提供分享。
- **用户可见标识**：任何页面、通知、分享、设备确认、错误与空态均不展示 UUID、分派/任务/文书/版本 ID、requestId、pollToken、session ID 或内部枚举（DD-068）。内部 ID 仅用于路由参数、接口调用、WXML `data-*` 属性与测试夹具。

## 测试数据与复现路径

Mock 固定身份 `demo-student`，题面来自[劳务合同案](../../packages/contracts/examples/labor.json)（不含标注）。初始 `GET /invitations` 只返回 1 条待接受邀请 `demo`（`task=t1`、`title=劳务合同案练习`），初始没有通知：

- `demo`：单份邀请，接受后 `allocation=assigned`，生成分派 `a1`（任务 `t1`、任务文书 `td1`）；`POST /assignments/a1/save-as` 可放入个人文书库，`GET /documents` 返回来源 `{task, assignment, inviter}`。
- `POST /invitations/{id}/decline`：拒绝待处理邀请，返回 `{ok:true}`；重复拒绝幂等，之后预览/接受返回 410。
- `group`：任务级邀请，接受后 `allocation=waiting`，任务出现在“我参与的”的待分派状态。
- `multi`：多份邀请，接受后返回两份分派 `b1`/`b2`。
- `closed`：已关闭邀请，`canAccept=false`，接受返回 409 `CLOSED`。
- `restricted`：受限邀请，`restricted=true`；无原分享卡片上下文时页面不提供接受按钮且说明原因；`POST /invitations/restricted/accept` 返回 503 `PROVIDER_UNAVAILABLE`。
- `expired`：已失效邀请，预览/接受返回 410 `UNAVAILABLE`。
- `MOCK_DUE=1`：提供邀请 `due`（任务 `t4`、12 小时后截止），接受后生成副本 `d1`（epoch 2、可提交、未提交）。
- `MOCK_MANAGER=1`：`GET /tasks` 增加可管理任务 `t9`（`canManage=true`、`created=false`），`GET /tasks/t9/progress` 与 `GET /tasks/t9/participants` 提供创建者视角夹具（学生乙待提交、学生丙待分派），`GET /tasks/t9/invitations` 返回 `task-open`（任务级群邀请）、`task-doc`（单文书定向）、`restricted-ok`（受限，`private-activity` 成功）、`restricted-fail`（受限，返回 503）。
- 默认 Mock 的电脑登录端点返回 503 `PROVIDER_UNAVAILABLE`，用于验证不降级、不自动同意。

`GET /subscriptions/config` 默认 `{templateId:null,field:null}`；配置模板与字段后，参与者任务详情中的文书仅在当前副本有截止时间、`actions.submit=true` 且 `submittedVersionId` 为空时显示“截止前提醒我”。点击后调用 `wx.requestSubscribeMessage({tmplIds:[templateId]})`，只有返回 `accept` 才提交 `{allowed:true,deadline:{assignmentId,epoch,templateId}}`；拒绝、弹窗未完成或异常不登记、不影响其他任务；403 清除详情；409 重新读取并提示确认后重开；无截止时间不显示入口。

自动化测试运行 `pnpm --filter @arg/miniprogram test`，使用 Mock 服务和可注入传输，不需要开发者工具。当前覆盖：

- 服务层：错误映射、接受超时重查与重复接受、拒绝邀请、放入文书库、任务进度/参与者/文书库 Mock、视图模型期限与状态、文档标签与基本信息、任务分组、创建者汇总、通知事件映射与排序、分享列表可读标签、设备/分享错误文案。
- 页面状态机：任务 Tab（待接受邀请置顶、分组、我创建的卡片仅显示任务名/完成 x/y 人/截止状态且按有效参与人去重、创建任务进度失败重试、登录/过期/旧响应隔离、通知落地与登录保留）、我的（跨端资料、头像类型与大小校验、名称保存）、关于（集中协议）、分享页扫码/任务入口加载、自动准备私密邀请与 activity、wx.updateShareMenu 私密模式、转发卡片、复用已有私密邀请、provider 失败提示与重试（不降级公开链接）、登录/无权/可重试失败、针对性或已结束任务限制、缺少任务信息；通知 Tab（未读/已读、全部已读 read-all、真实发起人/聚合数量/已解决过滤、目标跳转、失效移除、失败出口）、我的（账号、设备说明、导航、退出确认、登录失败重试）、邀请（登录保留、接受、多份文书标签、关闭/过期/无权/缺链接、受限卡片上下文、验证不可用保留、接受重查、旧响应隔离、拒绝确认与冲突刷新、放入文书库失败/成功）、任务详情（创建者/参与者/双身份、回退、文书基础信息、放入文书库、提醒订阅/拒绝/冲突、等待分派、文书读取失败、权限清理、登录恢复）、分享（任务信息、私密邀请与活动准备、转发卡片、复用私密邀请、provider 失败提示与重试且不降级、登录/403/可重试失败、针对性或关闭限制、扫码不隐式加入）、设备登录（前导零、显式同意/拒绝、登录要求、过期/无权/服务不可用、旧响应隔离）、关于页与旧入口重定向。
- 静态检查：三 Tab 配置与图标文件存在、每页 WXML 使用的 `t-*` 组件均在 JSON 声明、用户可见 WXML 文本不含内部 ID/工程术语、页面无文书编辑/提交/裁定控件。

## 开发者工具自动化

`e2e/flow.mts` 用 `miniprogram-automator` 连接微信开发者工具，自动启动根目录 Mock（默认选择本机空闲端口并写入 `MOCK_PORT`；也注入 `MOCK_MANAGER=1`、`MOCK_TEMPLATE_ID=mock-template-28327`、`MOCK_TEMPLATE_FIELD=thing1`、`MOCK_DUE=1`），将实际监听地址写入小程序本地临时存储（`arg.mock.port`）供本页请求使用，在模拟器中走任务 Tab、待接受邀请、接受与放入文书库、任务详情双视角、通知、分享与设备登录确认等关键路径。在仓库根目录运行：

```sh
pnpm --filter @arg/miniprogram test:e2e
```

前置条件：

- 安装并登录微信开发者工具，在“设置 → 安全设置”打开服务端口；macOS 默认使用 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，Windows 使用 `cli.bat`，可用 `WX_DEVTOOLS_CLI` 指定路径。
- 已执行过一次“构建 npm”（`miniprogram_npm` 产物不入库）。
- 本地关闭域名校验（详情 → 本地设置勾选“不校验合法域名”，或保留仅含 `setting.urlCheck=false` 的 `project.private.config.json`，该文件不入库）。不要从旧模板带入其他 private 配置，否则会丢失 `useCompilerPlugins` 导致编译失败。
- 端口不再固定：未指定时 Mock 和开发者工具自动化端口都会自动选择可用端口；可用 `ARG_E2E_MOCK_PORT`（或兼容 `MOCK_PORT`）与 `WX_AUTO_PORT` 显式指定。显式端口被占用时脚本会报错退出，不会终止占用进程；结束或失败时只清理本次启动的 Mock 子进程。正常 `pnpm mock` 仍默认监听 `127.0.0.1:4310`。

模拟器对私密消息有限制：`wx.updateShareMenu` 带 `isPrivateMessage/activityId/withShareTicket`（以及清理时 `isPrivateMessage:false`）会返回“开发者工具暂时不支持此 API 调试，请使用真机进行开发”。e2e 先验证平台不支持时不会保留准备状态、不会出现私密转发按钮且普通邀请仍可分享；随后在模拟器内临时替换 `wx.updateShareMenu` 以验证准备成功后显示“转发私密邀请”及参数 `withShareTicket:true,isPrivateMessage:true,activityId:"private-1"`，再验证后续失败会清理且不降级。真实私密卡片、群邀请转发和清理效果仍需真机补验。

注意：微信开发者工具的自动化对 `reLaunch` 和点击偶发超时或丢事件，脚本对路由跳转做了重试。`project.config.json` 需保持 `"es6": true`，否则懒加载页面中的 TDesign npm 组件（ESM 产物）会加载失败。

## 当前限制与待确认

- **视觉主题**：`app.scss` 集中主题变量与 Web 对齐：主按钮/默认按钮为白底描边（不使用黑色实心块），微信语义绿色，成功 `#26835b`、等待 `#b7791f`、危险 `#c74747`，状态标签与 TDesign 主题变量统一；分享按钮同为中性描边。
- **契约**：`packages/contracts` 已升级到 0.23.0（迁移 034）：移除 `POST /tasks/{task}/open-invitation` 与 `share-code` 的 `open`/`invitation` 字段；`share-code` 只生成管理者分享入口（小程序码 + 打开分享页的 URL Link，任一可用即可）；`GET /tasks/{task}/share` 仅返回 `privateInvitation`/`shareActive`，`GET /shares/{scene}` 不再返回 `invitation`。普通非受限邀请必须指定 `actor`，任务级私密卡片仍由 `POST /tasks/{task}/private-share` 创建并在 `GET /tasks/{task}/share` 返回；旧版非受限匿名开放邀请统一不可用并由迁移 034 撤销（保留已接受成员与历史）。此前 0.22.0 新增 `private-share`、`privateInvitation`、任务重命名与动态封面字段；0.21.0 移除名单导入并迁移 033；0.20.0 增加任务级时间/角色/批量分配/通知聚合等。小程序不接入裁定、工作流、定稿回看、学情与 ZIP 导出/回导等接口；不读取或展示 `space`。服务端升级完整契约需按顺序执行迁移 019 至 034。
- **展示字段**：0.20.0 契约已提供通知真实发起人/聚合数量/任务标题/已解决状态与邀请范围；多文书可读名称与任务说明仍以现有 metadata/“任务文书 N”兜底，不展示内部 ID。微信头像/昵称以 `GET /me` 的显示名为准并使用首字头像占位，真实头像昵称需另行评估授权；隐私政策与用户协议为产品文案草稿，正式文本待负责人/合规审定。
- **生产环境**：`test` 环境当前指向 `https://arg.example.com/api（示例占位，自托管请改为自己的服务地址）`，真机预览、体验版与正式版均使用该地址；环境名不代表域名。正式发布配置（合法域名、AppID/Secret、订阅消息模板、电脑确认开关）由负责人和服务器管理员核对，不得把 Mock 或模拟器结果说成真实微信平台通过。
- **接受与重查**：接受和重查统一返回 `Invitation`（`pending`=未接受、`waiting`=待分派、`assigned`=读 `assignments`）。网络/5xx 只重查 `GET /invitations/{id}`，已接受则复用响应，不再第二次 POST；受限邀请缺少原卡片上下文时不提交接受，返回 `PROVIDER_UNAVAILABLE` 时保留邀请与接受入口并提示稍后重试，不降级为公开接受；请求前后校验令牌与请求序号，身份切换或过期响应被丢弃。
- **拒绝邀请**：`POST /invitations/{id}/decline` 仅允许受邀人本人拒绝待处理邀请，重复拒绝幂等；已接受返回 409 `VERSION_CONFLICT`、过期/撤销返回 410 `UNAVAILABLE`、非目标账号 403 `FORBIDDEN`；拒绝不产生新的服务端通知事件，是否告知邀请方待产品决定。
- **放入我的文书库**：使用既有 `GET /documents` 判重与 `POST /assignments/{id}/save-as` 保存当前版本为独立云副本；放入不改变任务副本、分派、提交与裁定引用。固定版本选择、并发重复放入与正式去重语义仍待 T-37。
- **通知与提醒**：`GET /notifications`、`GET /notifications/{id}`、`POST /notifications/{id}/read` 已接入；点击先重查可见通知，禁止从通知内容推导权限，失权时提示并从本地列表移除；标记已读成功才更新本地未读与 Tab 角标；“全部标为已读”由客户端逐条调用既有接口，部分失败会提示并保留未读。微信订阅提醒仍遵循 DD-025：仅用户主动授权、按副本与当前 epoch 登记、受平台投递限制；不承诺无条件送达。订阅落地页 `pages/index/index?notice=<id>` 在登录后重查通知与最新权限，失权时给提示不出死路。
- **电脑登录确认**：沿用小程序扫码确认电脑登录正式路线。电脑展示服务端调用 `getwxacodeunlimit` 生成的小程序码，微信扫一扫打开 `pages/device-login/index`，`scene` 为一次性 requestId（页面兼容 `query.requestId`/`query.id`）。只有用户明确点击“同意登录”或“拒绝登录”才提交 `{decision:"approve"|"reject"}`；未登录先登录且不自动同意；403/410 不重试不降级。服务端需启用 `WECHAT_DEVICE_LOGIN=on` 且具备小程序码生成资格；普通 Mock 返回 503。
- **分享与私密分享**：任务详情“分享邀请”和“我创建的”任务进入任务分享页；分享页仅管理者可打开（`GET /shares/{scene}` 只解析管理者分享入口，`POST /tasks/{task}/share-code` 生成扫码 scene 与 URL Link，不再创建开放邀请），读取 `GET /tasks/{task}/share` 后通过 `POST /tasks/{task}/private-share` 获取/复用任务级受限邀请，再用 `POST /invitations/{id}/private-activity` 取得 `activityId`，仅在 `wx.updateShareMenu({withShareTicket:true,isPrivateMessage:true,activityId})` 成功后显示转发私密任务卡片；卡片路径只携带受限邀请 ID。创建失败、过期、切换条目、页面卸载或清理失败时绝不降级为普通开放链接，提供商不可用时提示“微信私密卡片暂不可用”并允许重试。管理者可扫码或点击 Web 提供的分享入口 URL Link（工作台按钮为“在微信中打开分享页”）打开分享页；普通接收者使用该链接只会看到无权管理提示，不会加入任务。账号定向邀请（站内或链接 `/pages/invitation/index?id=...`）仍按目标账号核验，链接对其他账号返回 403；私密邀请必须从原微信私密卡片进入并通过服务端活动凭证核验。邀请页本身不提供转发按钮。
- **受限邀请核验**：入口路径和邀请 ID 与当前微信卡片一致时才使用 `shareTicket` 调用 `wx.authPrivateMessage`；proof 只传 `encryptedData`/`iv` 的 JSON 字符串，服务端负责解密并比对邀请活动，不能用客户端 `valid` 代替服务端授权。核验不可用时保留邀请，不转成公开邀请。
- **验证范围（Mock/单测、模拟器、真机分开记录）**：
  - Mock 与单测：`pnpm --filter @arg/miniprogram test` 当前 58 项通过；平台回调由测试替身提供，不代表真机平台结果。服务端拒绝邀请的 PostgreSQL 集成用例需在具备 `arg_test` 数据库时以 `ARG_TEST_PG=1` 运行；未执行前不宣称数据库联调完成。
  - 开发者工具模拟器：Stable 2.01.2510290 / 基础库 2.32.3，`test:e2e` 当前 12 项界面流程通过（使用根目录 Mock 与 `MOCK_MANAGER=1` 夹具；模拟器不支持 `wx.updateShareMenu` 私密参数时先验证不降级，再临时替换平台回调验证准备成功与“转发私密邀请”按钮；截图写入 `tmp/miniprogram-e2e/`，不入库）。该结果证明页面在模拟器 Mock 下可交互，不代表真实微信平台、真机或生产服务通过。
  - 真机尚未验证，需由负责人在真机补验并记录：真实微信登录（同一微信在多端得到同一账号、退出重登仍一致）、任务邀请分享与转发、受限私密邀请核验与拒绝不降级、订阅消息真实送达与拒绝、电脑扫码登录确认、双账号数据隔离、弱网/断网重试、长任务名/多文书/安全区/大字体。真机构建需使用 `test` 服务并配置合法域名、AppID/Secret、模板与设备登录开关；Mock 与测试服务结果不替代正式生产与真机验收。
  - 真机记录要求：分别注明模拟器与真机结果、微信版本、脱敏截图（不含令牌、密钥、完整票据、验证码或个人信息）与测试时间。
- **本地联调与平台边界**：按 `apps/server/README.md` 的临时数据库步骤运行 `scripts/client-scenarios.mts`，随后使用 `--pending` 和 `--restricted` 追加邀请并启动 NestJS；`demo-student` 是临时测试身份，不能用于发布或验证正式登录。不向微信平台或他人索取密码、验证码、登录二维码、AppSecret、上传私钥、身份证照片或完整证件号；只在官方页面由本人填写敏感材料，不提交或上传凭据、密钥、令牌及未脱敏截图。

### 发版标识

上传版本号与 `services/release.ts` 的 candidate 一致。正式版按微信返回的版本号匹配上线时间。微信后台确认上线后，在服务器 `/opt/arg/miniprogram-releases.json` 保留已有记录，追加版本号到北京时间（ISO 8601，含 +08:00）的映射。通过同域路径 `/miniprogram-releases.json` 核对，禁止预填上传或送审时间。体验版与开发版只展示渠道和版本。
