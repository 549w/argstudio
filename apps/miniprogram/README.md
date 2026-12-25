# ARG 微信小程序

微信内的轻量入口：打开分享的邀请、确认接受、查看参与任务与进度，并提示到电脑端继续。标注、提交和裁定在 Web/桌面工作台完成。设计依据见[小程序任务书](../../docs/onboarding/miniprogram.md)和[技术评审](../../docs/design/sdd/miniprogram-options.md)。

## 目录结构

```
apps/miniprogram
├── miniprogram/
│   ├── app.ts / app.json / app.scss   入口与集中主题变量
│   ├── assets/arg-wechat.svg         欢迎页品牌图标
│   ├── assets/share-cover.png        转发卡片的中性封面
│   ├── pages/index                   欢迎、身份状态、待接受邀请、站内通知入口与提醒落地
│   ├── pages/invitation              邀请详情、接受、分派选择与重新定位
│   ├── pages/assignments             我参与的任务（区分待分派、已分派与我管理的任务分享入口）
│   ├── pages/assignment              任务进度、电脑交接提示与本次截止提醒订阅
│   ├── pages/notifications           站内通知（点击前重新读取）与提醒总偏好
│   ├── pages/device-login            电脑登录确认（核对设备类型与六位确认码后明确同意/拒绝）
│   ├── pages/share                   可分享的邀请列表与受限邀请私密分享准备
│   └── services/
│       ├── transport.ts   wx.request 适配，可替换为其他传输
│       ├── client.ts     Bearer 注入、状态码到契约错误的映射
│       ├── session.ts    会话令牌的本地存储
│       ├── auth.ts       微信登录与退出会话
│       ├── wechat.ts     微信平台适配（订阅授权、私密分享菜单、受限邀请核验）
│       ├── env.ts        Mock/测试服务地址切换与全局客户端
│       ├── api.ts        邀请、分派、通知、订阅配置与登记、电脑确认、分享管理接口及“超时后重查”的接受流程
│       └── view.ts       页面文案与视图映射（纯函数）
├── typings/              微信官方类型声明
├── e2e/flow.mts          开发者工具自动化界面流程（miniprogram-automator）
├── project.config.json   开发者工具配置（含 pnpm 的 npm 构建关系）
└── tsconfig.json
```

网络请求、会话、分享和订阅相关的平台调用集中在 `services/`，页面只调用服务层，便于替换传输或调整界面。

## 安装与检查

在仓库根目录使用 Node 24.14+（24 系列）或 26、pnpm 12.4.2：

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/miniprogram typecheck
pnpm --filter @arg/miniprogram test
pnpm check
```

`pnpm check` 在 Windows 若因 `core.autocrlf=true` 在 `contracts:check`/`format:check` 报错，先运行 `pnpm contracts:generate`，格式检查可加 `--end-of-line auto` 核对，与小程序改动无关。

## 启动

1. 根目录运行 `pnpm mock`，Mock 只监听 `http://127.0.0.1:4310`，重启后数据清空。需要额外联调数据时用环境变量开启：`MOCK_MANAGER=1`（可管理任务与分享列表）、`MOCK_DUE=1`（有截止时间的副本）、`MOCK_TEMPLATE_ID=...` 与 `MOCK_TEMPLATE_FIELD=thing1`（订阅消息配置，需同时设置，字段须为 `thing1`，与后端模板配置一致）。
2. 微信开发者工具导入 `apps/miniprogram`，点“工具 → 构建 npm”。命令行需先在工具中打开“设置 → 安全设置 → 服务端口”，再运行 `cli build-npm --project <apps/miniprogram 的绝对路径>`。
3. 详情 → 本地设置勾选“不校验合法域名”（仅 Mock 调试需要）。模拟器中编译即可打开欢迎页。

环境切换在 `miniprogram/services/env.ts`：开发者工具模拟器（`envVersion=develop` 且 `platform=devtools`）或无法读取宿主版本时使用 `mock`，指向本机 `http://127.0.0.1:4310` 并使用固定演示身份 `demo-student`（仅开发者工具调试）。真机预览（开发版但非 devtools 平台）、体验版与正式版（`trial`/`release`）自动使用 `test`，即 `https://arg.imjhy.com/api` 且 `mockToken` 为 `null`，请求携带本人微信登录会话令牌，不保留模拟身份。

## 测试数据与复现路径

Mock 固定身份 `demo-student`，题面来自[劳务合同案](../../packages/contracts/examples/labor.json)（不含标注）。初始 `GET /invitations` 只返回 1 条待接受邀请（含 `id,item,task,title,creatorId,inviter,role,restricted,expiresAt`），初始没有通知、消息投递偏好 `allowed=false`：

- `demo`：单份邀请，接受后 `allocation=assigned`，生成分派 `a1`（任务 `t1`、任务文书 `td1`）。
- `group`：任务级（`stage=task`）邀请，接受后 `allocation=waiting`、没有分派 ID，`GET /tasks` 中包含该任务，`GET /assignments` 中不包含，用于验证“待分派”。
- `multi`：多份邀请，接受后 `allocation=assigned`，返回两份分派 `b1`/`b2`（`taskDocumentId` 分别为 `part0`/`part1`），用于验证按 `taskDocumentId` + 分派 ID 选择。
- `closed`：已关闭邀请，`canAccept=false`，`POST /invitations/closed/accept` 返回 409 `CLOSED`。
- `restricted`：受限邀请，`restricted=true`、`canAccept=true`，`POST /invitations/restricted/accept` 返回 503 `PROVIDER_UNAVAILABLE`，页面提示稍后重新核验并保留邀请入口。
- `expired`：已失效邀请，`GET /invitations/expired` 与 `POST /invitations/expired/accept` 返回 410 `UNAVAILABLE`。

`group`、`multi`、`closed`、`restricted`、`expired` 不在初始邀请列表中，可直接用邀请 id 打开。接受 `demo` 后 `GET /notifications` 出现未读通知 `n1`（`kind=assigned`，`assignmentId=a1`）。欢迎页用 `GET /invitations` 列出条目，再逐条用 `GET /invitations/{id}` 预览并以 `canAccept` 为准；列表失败或单项预览失败都会明确展示原因。`GET /tasks` 与 `GET /assignments` 左连接用于区分待分派。

默认 Mock 的 `GET /subscriptions/config` 返回 `{templateId:null,field:null}`、`GET /subscriptions` 初始返回 `{allowed:false}`；`POST /subscriptions` 接受普通 `{allowed}`，也接受带截止登记的 `{allowed:true,deadline:{assignmentId,epoch,templateId}}`（仅接受已归属副本、匹配 epoch 与已配置模板，否则 409/400）。开启环境变量后的 Mock 固定数据：

- `MOCK_DUE=1`：提供邀请 `due`（任务 `t4`、标注者、12 小时后截止），`GET /invitations` 仍只列 `demo`，直接打开 `pages/invitation/index?id=due` 接受后生成副本 `d1`（epoch 2、可提交、未提交），`GET /assignments` 包含 `d1`。
- `MOCK_TEMPLATE_ID` 与 `MOCK_TEMPLATE_FIELD=thing1` 同时设置：`GET /subscriptions/config` 返回该模板 ID 与字段 `thing1`（如 `mock-template-28327`/`thing1`），进度页按服务端配置显示订阅入口。
- `MOCK_MANAGER=1`：`GET /tasks` 增加可管理任务 `t9`（`canManage=true`，不参与分派）；`GET /tasks/t9/invitations` 返回 4 条可分享邀请：`task-open`（任务级群邀请）、`task-doc`（单文书定向）、`restricted-ok`（受限，`private-activity` 返回 `{activityId:"private-1",expiresAt:"2099-01-01T00:00:00Z"}`）、`restricted-fail`（受限，`private-activity` 返回 503）。普通邀请请求 `private-activity` 返回 400。
- 默认 Mock 的电脑登录端点（`POST /sessions/device`、`GET /sessions/device/{id}`、`decision` 等）返回 503 `PROVIDER_UNAVAILABLE`，用于验证不降级、不自动同意。

| 场景           | 操作                                                                                               | 预期                                                                                                                                                                                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 欢迎页初始状态 | 打开欢迎页                                                                                         | 显示“学生（demo-student） · 本机模拟身份，不是正式登录”，来自 `GET /me`；未读 0 条；待接受的邀请 1 条：`demo`（标注者 · 标注 · 邀请方 teacher），列表字段来自 `GET /invitations`，逐条预览确认详情                                                                                                                                           |
| 查看并接受     | 欢迎页点 `demo` 邀请，或编译模式启动页 `pages/invitation/index`，参数 `id=demo`                    | 显示任务名、待确认、邀请方 teacher、创建者、职责标注者、阶段标注、截止未设置；点“确认接受任务”后显示已接受、分派 `a1` 与“查看任务进度”，回到欢迎页后该邀请不再列出；可再次进入同一邀请直接定位原分派 `a1`                                                                                                                                    |
| 已关闭邀请     | 启动参数 `id=closed`                                                                               | 显示“已关闭”与“该文书已关闭，当前无法接受邀请。”，不显示确认接受按钮（`canAccept=false`）；`CLOSED` 错误码映射为同一文案，`VERSION_CONFLICT`/未知错误码不误报关闭                                                                                                                                                                            |
| 已失效邀请     | 启动参数 `id=expired`                                                                              | 显示“这份邀请已失效”                                                                                                                                                                                                                                                                                                                         |
| 受限邀请       | 启动参数 `id=restricted`，点确认接受                                                               | 预览提示需先完成身份核验；接受返回 503 `PROVIDER_UNAVAILABLE` 时停留在邀请页，提示“身份核验暂时不可用，请稍后重新核验，邀请入口会保留。”，保留原邀请与接受按钮，不自动重试或退化为公开接受                                                                                                                                                   |
| 任务级待分派   | 启动参数 `id=group`，点确认接受                                                                    | 接受后显示“待分派”和待分派说明，不显示“查看任务进度”，不跳任务列表；“我参与的任务”页把该任务列在“待分派”区块                                                                                                                                                                                                                                 |
| 多份邀请选择   | 启动参数 `id=multi`，点确认接受                                                                    | 接受后列出两份分派“文书 part0 · 分派 b1”“文书 part1 · 分派 b2”，点击进入对应分派；重新打开该邀请仍列出两份选择                                                                                                                                                                                                                               |
| 响应丢失与重查 | 单测 `tests/miniprogram.test.ts` 用丢弃首次响应的传输复现                                          | 先调 `GET /invitations/{id}` 重查状态，已接受时直接复用该响应，不再第二次 POST 接受；不产生重复分派                                                                                                                                                                                                                                          |
| 身份切换与会话 | 单测覆盖退出登录、换号、401 保留邀请定位、过期响应丢弃                                             | 退出后欢迎页立即清空上一账号的身份、未读与邀请，旧请求晚到也不覆盖新结果；邀请页 401 保留邀请定位，微信登录后重新预览并等待用户手动确认，不自动接受                                                                                                                                                                                          |
| 登录           | 测试环境（`env.mockToken` 为空）打开欢迎页 / 邀请页；Mock 用 `demo-code` 或 `unverified` 登录      | 欢迎页或邀请页进入“请先完成微信登录”，`wx.login` 临时代码发 `POST /sessions/wechat`，首次登录与后续登录共用此入口，无需预先绑定账号；`PROVIDER_UNAVAILABLE` 提示稍后重试并保留邀请入口，`FORBIDDEN` 提示核对微信账号；退出登录后不保留上一账号数据                                                                                           |
| 任务列表与进度 | 接受 `demo`/`group`/`multi` 后进入“我参与的任务”，打开分派                                         | “待分派”区块列出 `t2`；“已分派”区块列出 `a1`、`b1`、`b2`（含角色、阶段、邀请方、创建者（如不同）、分派 ID、已结束标记）；进度页显示职责与邀请方、创建者、分派、任务文书、阶段、交付状态（未提交/已提交版本）、当前保存版本、电脑端可用操作（如“保存、提交”）、截止时间及电脑端继续提示                                                       |
| 站内通知       | 接受 `demo` 后回到欢迎页，点“站内通知”                                                             | 欢迎页按钮显示“1 条未读”；通知列表显示 `n1` 未读；点击时先 `GET /notifications/{id}` 重查，仍未读则 `POST /notifications/{id}/read` 并进入 `a1` 进度页；再次进入显示已读；通知失效或无权访问（403/404/410）时给出说明、不跳转并从本地列表移除该条                                                                                            |
| 提醒偏好       | 配置模板后打开“站内通知”；未配置模板时同样打开                                                     | 先读 `GET /subscriptions/config` 与 `GET /subscriptions`；已配置时显示提醒偏好卡片，已开启时可点“关闭全部提醒”并只提交 `{allowed:false}`；未配置时提示仅站内通知可用，不显示入口                                                                                                                                                             |
| 订阅消息落地   | 编译模式启动页 `pages/index/index`，参数 `notice=n1`（需先接受 `demo`）                            | 先重查通知再跳转并标记已读；参数不存在或已失效时提示“这条提醒已失效或不属于当前账号”，停留在欢迎页；`GET /subscriptions` 只表示总偏好，不能推断某份任务已订阅                                                                                                                                                                                |
| 截止提醒订阅   | 开启 `MOCK_DUE=1` 与模板配置，接受 `due` 后进入 `d1` 进度页；同时打开无截止时间的 `a1`             | 仅当有截止时间、`actions.submit=true` 且 `submittedVersionId` 为空时显示“订阅本次截止提醒”；点击调用 `wx.requestSubscribeMessage([templateId])`，仅返回 `accept` 时提交 `{allowed:true,deadline:{assignmentId,epoch,templateId}}`；拒绝/异常不登记且不影响其他任务；403 清除详情；409 刷新任务与配置且不自动重订；无截止时间的副本不显示入口 |
| 电脑登录确认   | 微信扫一扫服务端生成的小程序码，或打开 `pages/device-login/index?requestId=req-1`（Mock 返回 503） | 从 `scene` 或 `requestId` 取得一次性请求标识，用当前微信会话读取；服务不可用时提示稍后由电脑重新发起，不显示同意/拒绝按钮，不切换演示账号；正常返回后展示设备类型（web/electron）、保留前导零的六位确认码与到期时间，只有用户明确点“同意登录”或“拒绝登录”才提交对应 `decision`；未登录先要求微信登录且登录后不自动同意；403/410 不重试不降级 |
| 分享管理       | 开启 `MOCK_MANAGER=1`，在“我参与的任务”点“我管理的任务”进入分享页                                  | 按 `GET /tasks` 的 `canManage` 列出管理任务，进入后读 `GET /tasks/{task}/invitations`；区分任务级/单文书、群邀请/定向、普通/受限；列表或准备阶段 403 清除旧列表并说明无权管理，401 返回微信登录；普通邀请可直接转发，路径只含邀请 ID                                                                                                         |
| 受限私密分享   | 分享页对 `restricted-ok` 点“准备私密分享”；再对 `restricted-fail` 点准备                           | 先 `POST /invitations/{id}/private-activity`，成功后再以 `wx.updateShareMenu({withShareTicket:true,isPrivateMessage:true,activityId})` 准备并显示“转发私密邀请”；准备失败、过期、切换或卸载时清理分享菜单与已准备状态，清理完成前或清理失败时不能按普通模式转发，绝不降级为公开分享；退出后列表保留                                          |

自动化测试运行 `pnpm --filter @arg/miniprogram test`，使用 Mock 服务和可注入传输，不需要开发者工具；其中包含页面级测试，用注入的传输驱动页面逻辑验证登录、退出、邀请、待分派、多份选择、通知重查、订阅配置/登记、电脑确认、分享管理与私密分享准备及过期响应隔离。

## 开发者工具自动化

`e2e/flow.mts` 用 `miniprogram-automator` 连接微信开发者工具，自动启动根目录 Mock（`http://127.0.0.1:4310`，并注入 `MOCK_MANAGER=1`、`MOCK_TEMPLATE_ID=mock-template-28327`、`MOCK_TEMPLATE_FIELD=thing1`、`MOCK_DUE=1`），在模拟器中走完 27 步界面路径：欢迎页待接受邀请入口、接受与重开定位、进度字段、已关闭/已失效、受限邀请核验不可用、待分派、多份选择、任务列表、通知重查与已读、订阅落地、失效提示、通知页提醒偏好、电脑登录确认不可用不降级、我管理的任务与分享列表、受限邀请私密分享准备成功/失败、有截止时间副本的提醒入口与无截止时间副本不显示入口。

在仓库根目录运行：

```sh
pnpm --filter @arg/miniprogram test:e2e
```

前置条件：

- 安装并登录微信开发者工具（本次验证版本 Stable 2.01.2510290，基础库 2.32.3），在“设置 → 安全设置”打开服务端口；macOS 默认使用 /Applications/wechatwebdevtools.app/Contents/MacOS/cli，Windows 使用 cli.bat。两端均可用 WX_DEVTOOLS_CLI 指定路径。
- 已执行过一次“构建 npm”（`miniprogram_npm` 产物不入库）。
- 本地关闭域名校验（详情 → 本地设置勾选“不校验合法域名”，或保留仅含 `setting.urlCheck=false` 的 `project.private.config.json`，该文件不入库）。不要从旧模板带入其他 private 配置，否则会丢失 `useCompilerPlugins` 导致编译失败。
- `4310` 端口空闲；被其他程序占用时脚本会直接报错退出（Mock 默认地址固定为 4310）。

若 9420 已占用，脚本退出并保留已有会话。端口空闲时用 CLI 以 `--auto-port 9420` 启动自动化；结束或失败时关闭自动化连接并停止 Mock。若当前工具的自动化不支持截图，会打印提示并跳过截图；支持时截图写入 `tmp/miniprogram-e2e/`（已忽略，不入库）。断言以页面数据和元素文案为准。

模拟器对私密消息有限制：`wx.updateShareMenu` 带 `isPrivateMessage/activityId/withShareTicket`（以及清理时带 `isPrivateMessage:false`）会返回“开发者工具暂时不支持此 API 调试，请使用真机进行开发”。e2e 先不替换接口，验证平台不支持时不会保留准备状态、不会出现私密转发按钮且普通邀请仍可分享；随后在模拟器内临时替换 `wx.updateShareMenu` 以验证准备成功后显示“转发私密邀请”且参数为 `withShareTicket:true,isPrivateMessage:true,activityId:"private-1"`，再验证后续失败会清理已准备状态且不降级。真实私密卡片、群邀请转发和清理效果仍需按“真机待验证”在手机上补验。

注意：微信开发者工具的自动化对 `reLaunch` 和点击偶发超时或丢事件，脚本对路由跳转做了重试；其中已压栈页面再次 `navigateTo` 在自动化里可能不生效（模拟器手动操作正常），流程对需要继续跳转的页面改用 `reLaunch` 重新进入。重试仍失败时先完全退出开发者工具再重跑。`project.config.json` 需保持 `"es6": true`，否则懒加载页面中的 TDesign npm 组件（ESM 产物）会加载失败；TDesign 列表项使用 `bind:click`（组件抛出自定义 `click` 事件）而非 `bind:tap`；相邻的 `wx:if/wx:elif/wx:else` 若复用同一 TDesign 自定义组件节点，可能导致事件绑定停留在旧分支，页面中改用独立 `wx:if` 块或统一为一个固定处理函数的按钮。

## 当前限制与待确认

- 契约来源：`packages/contracts` 已升级到 0.11.0（0.8.0 电脑确认候选流程与分享入口、0.9.0 截止提醒订阅、0.10.0 工作台接口、0.11.0 正式电脑扫码确认）。小程序已对齐邀请列表字段、订阅总偏好、受限邀请 503、通知失权处理，以及本轮的电脑登录确认、管理端分享列表、受限邀请私密分享准备、订阅配置读取和按副本截止订阅。`apps/server` 与服务端契约需先升级再联调；裁定、工作流、定稿回看、学情与 ZIP 导出/回导属于工作台或服务端接口，小程序不接入。小程序代码不读取或展示 `space`。
- 接受与重查：接受和重查统一返回 `Invitation` 并用同一解析函数（`pending`=未接受、`waiting`=待分派、`assigned`=读 `assignments`）。接受遇到网络或 5xx 时只重查 `GET /invitations/{id}`，已接受则直接复用该响应，不再第二次 POST 接受；受限邀请返回 503 `PROVIDER_UNAVAILABLE` 时保留原邀请与接受入口并提示稍后重新核验，不退化。请求前后校验令牌与请求序号，身份切换或过期响应会被丢弃，不覆盖新结果。
- 待接受邀请：欢迎页用 `GET /invitations` 列出并逐条 `GET /invitations/{id}` 预览；条目展示角色、阶段、邀请方与受限提示，预览失败时用列表字段保留标题并显示该项原因，列表失败时明确显示错误与重试，不再静默显示为空列表；接受资格始终以打开邀请页后的 `canAccept` 为准。
- 待分派：`group` 邀请接受后 `allocation=waiting` 无分派 ID，邀请页与任务列表明确显示“待分派”且不提供进度跳转；“我参与的任务”通过 `GET /tasks` 与 `GET /assignments` 左连接区分待分派与已分派。
- 登录：三端只用微信登录，首次与后续共用 `POST /sessions/wechat`，无需预先绑定 ARG 账号；`wx.login` 临时代码换令牌、`GET /me` 检查身份、`POST /sessions/logout` 退出均已实现，测试环境（`env.mockToken` 为空）显示登录/退出按钮；Mock 支持 `demo-code`（成功）与 `unverified`（503 `PROVIDER_UNAVAILABLE`）。Mock 模式仍用固定模拟身份，不是正式登录；真机测试服务构建需按上文切到 `ENVS.test`。各页面遇到 401 时清理本地令牌、进入登录态并保留邀请/通知定位，重新登录后按新身份重查；登录失败保留重试入口，退出登录期间阻止同时跳转其他页面。
- 站内通知与提醒偏好：`GET /notifications`、`GET /notifications/{id}`、`POST /notifications/{id}/read` 已接入；点击通知先重查可见通知，禁止从通知内容推导权限，失权（`FORBIDDEN`/`NOT_FOUND`/`UNAVAILABLE`）时提示原因、不跳转并从本地列表移除该条；标记已读成功后同步更新本地列表与欢迎页未读数。站内通知页只展示 `GET /subscriptions/config` 与 `GET /subscriptions` 总偏好：模板未配置（`templateId`/`field` 为 null）时不提供提醒入口但站内通知仍可用；总偏好开启时提供“关闭全部提醒”，仅在用户明确操作后提交 `{allowed:false}`。`GET /subscriptions` 只表示服务端消息投递偏好，不代表微信平台授权或送达。
- 截止提醒订阅：登录后读取 `GET /subscriptions/config`，模板与字段都非空才可用；进度页仅在当前副本有截止时间、`actions.submit=true` 且 `submittedVersionId` 为空时显示“订阅本次截止提醒”。点击后调用 `wx.requestSubscribeMessage({tmplIds:[templateId]})`，只有该模板返回 `accept` 才提交 `{allowed:true,deadline:{assignmentId,epoch,templateId}}`，副本与 `epoch` 来自 `GET /assignments`；拒绝、弹窗未完成或异常不登记、不影响其他任务；403 清除旧详情；409 重新读取任务与配置并提示确认后重订，不自动重订；纯 `{allowed:true}` 只更新总偏好。订阅落地页 `pages/index/index?notice=<id>` 已处理，进入后重查通知与最新权限，失权时清除旧内容。
- 电脑登录确认：负责人已确定采用“小程序扫码确认电脑登录”正式路线。电脑展示服务端调用 `getwxacodeunlimit` 生成的小程序码，微信扫一扫直接打开 `pages/device-login/index`，`scene` 为一次性 requestId（页面兼容 `query.requestId`/`query.id`）。页面用当前微信会话读取 `GET /sessions/device/{id}`；展示设备类型（网页端 web/桌面端 electron）、保留前导零的六位确认码（字符串展示）与有效期，只有用户明确点击“同意登录”或“拒绝登录”才提交 `{decision:"approve"|"reject"}`，不传用户 ID。未登录且测试环境无模拟身份时要求先微信登录，登录后只重读请求、不自动同意；401/503 不切换演示账号；403/410 不降级、不自动重试。服务端启用 `WECHAT_DEVICE_LOGIN=on` 且小程序码生成成功后流程才可用；普通 Mock 仍返回 503。
- 分享管理与私密分享：`我参与的任务` 将 `GET /tasks` 中 `canManage=true` 的任务列在“我管理的任务”，点击进入 `pages/share/index?task=<id>` 读取 `GET /tasks/{task}/invitations`；条目区分任务级/单文书、群邀请/定向与普通/受限，列表或准备阶段 403 清除旧列表并说明无权管理，401 返回微信登录。普通邀请直接转发，路径仅 `/pages/invitation/index?id=<邀请ID>`。受限邀请必须先 `POST /invitations/{id}/private-activity`（请求体 `{}`）取得 `activityId`，再调用 `wx.updateShareMenu({withShareTicket:true,isPrivateMessage:true,activityId})`，成功后才显示“转发私密邀请”；创建或准备失败、已过期、切换条目或页面卸载时清理分享菜单与已准备状态，清理完成前或清理失败时不能按普通模式转发，绝不降级为公开分享，转发路径同样只带邀请 ID，不携带 activityId。私密菜单准备中视为未清理状态，列表刷新或新的准备会等待旧回调完成后再清理或切换，避免旧回调覆盖新菜单。普通接收人仍从 `GET /invitations` 与“待接受的邀请”进入，首次接受受限邀请继续走现有 `proof` 核验流程。
- AppID：`project.config.json` 已使用 ARG 注册小程序的 AppID `wx26c5b1b584f68f2c`，不再是模板占位值。
- 验证范围（Mock/单测、模拟器、真机分开记录）：
  - Mock 与单测：`pnpm --filter @arg/miniprogram test` 共 50 项，覆盖服务层、页面逻辑与文案映射，包括准备阶段 401/403、私密邀请切普通/受限邀请、分享菜单清理失败与准备/清理竞态、会话失效时并行请求恢复、通知已读本地同步及登录失败重试的反例；平台回调由测试替身提供，不代表真机平台结果。
  - 开发者工具模拟器：Stable 2.01.2510290 / 基础库 2.32.3，`test:e2e` 27 步全部通过；私密分享成功路径因模拟器不支持 `isPrivateMessage` 而在自动化内临时替换 `wx.updateShareMenu` 验证参数与界面，失败路径使用模拟器真实报错验证不降级。
  - 真机尚未验证，需由负责人/成员在真机补验后另行记录：
    1. 真机首次微信登录：关闭调试和跳过域名校验，使用 `ENVS.test`（`https://arg.imjhy.com/api`）构建，确认 `wx.login → POST /sessions/wechat → GET /me` 得到本人内部 ID；退出后重新登录仍为同一内部 ID；空列表正常展示；不把测试服务或 Mock 说成正式生产。
    2. 电脑登录确认：用真实微信扫一扫电脑上的小程序码，核对网页端/桌面端类型、六位确认码（含前导零）与两端 `GET /me` 内部 ID；测试拒绝、过期、取消、重复确认、轮询失败和单端退出。服务端需启用 `WECHAT_DEVICE_LOGIN=on` 并配置小程序 AppID/Secret 与微信令牌；个人小程序须已通过微信认证后才会生成小程序码（错误码 85412），体验版/开发版可用 `WECHAT_DEVICE_CODE_ENV=trial|develop`。
    3. 受限分享与群邀请：两个微信账号在真实会话中转发私密卡片，确认只能私密转发、接收方核验成功可接受；测试准备失败/过期不降级、已接受后退群不影响任务、定向已接受不再列出、群邀请可复用。
    4. 截止提醒真实送达：关闭调试并使用真实 API；同一账号接受 A/B 两个 24 小时内截止的任务，只订阅 A；等待 1–2 个 30 秒轮询周期，确认站内通知 A/B 都可见而微信订阅消息仅 A 送达；核对任务名称、北京时间、待提交提示与温馨提示文案；点击消息卡片打开 `pages/index/index?notice={id}`，确认重查通知与分派状态、权限丢失时清除旧内容；另测拒绝授权、邀请/进度类通知仅站内可见、提前提交或改期后旧订阅不再发送。若没有可用的发布/体验版本，将卡片跳转列为待验证项，不自发布。
    5. 同库交接：移动端接受邀请后电脑端打开同一分派，提交 V8 再保存 V9，移动端刷新仍显示 V8 为已提交版本（界面已支持按 `submittedVersionId` 展示，需在真实服务或同库联调补验）。
    6. `miniprogram-ci` 上传、体验版与提审由负责人掌管凭据和操作，常规 PR 检查不使用发布凭据。
  - 真机记录要求：分别注明模拟器与真机结果、微信版本、脱敏截图（不包含令牌、密钥、完整票据、验证码或个人信息）与测试时间。

## 本地联调与平台边界

- 按 apps/server/README.md 的临时数据库步骤运行 scripts/client-scenarios.mts，随后使用 --pending 和 --restricted 追加两份邀请，启动 NestJS。仅在模拟器的本地副本把 mock 的 baseUrl 换成本机服务地址、label 换成本机服务说明。demo-student 是临时测试身份，不能用于发布或验证正式登录。
- 验证首页退出时切回前台、受限卡片的核验、提醒拒绝、电脑确认与分享流程可运行 pnpm --filter @arg/miniprogram test。自动化使用替身测试平台回调，真机还需两个微信身份、已获准域名和模板。
- 受限邀请禁用二次转发。入口路径和邀请 ID 与当前微信卡片一致时才使用 shareTicket 调用 wx.authPrivateMessage。proof 仅传递 encryptedData 和 iv 的 JSON 字符串，服务端仍负责解密和匹配邀请活动。不能用客户端 valid 代替服务端授权。当前服务未启用真实资格提供方，未验证平台签发、解密或送达，核验不可用时保留邀请，不转成公开邀请。
- 不向微信平台或他人索取密码、验证码、登录二维码、AppSecret、上传私钥、身份证照片或完整证件号；只在官方页面由本人填写敏感材料，不提交或上传凭据、密钥、令牌及未脱敏截图。
