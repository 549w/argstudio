# ARG 微信小程序

微信内的轻量入口：打开分享的邀请、确认接受、查看参与任务与进度，并提示到电脑端继续。标注、提交和裁定在 Web/桌面工作台完成。设计依据见[小程序任务书](../../docs/onboarding/miniprogram.md)和[技术评审](../../docs/design/sdd/miniprogram-options.md)。

## 目录结构

```
apps/miniprogram
├── miniprogram/
│   ├── app.ts / app.json / app.scss   入口与集中主题变量
│   ├── assets/share-cover.png        转发卡片的中性封面
│   ├── pages/index                   欢迎、身份状态、待接受邀请、站内通知入口与提醒落地
│   ├── pages/invitation              邀请详情、接受、分派选择与重新定位
│   ├── pages/assignments             我参与的任务（区分待分派与已分派）
│   ├── pages/assignment              任务进度与电脑交接提示
│   ├── pages/notifications           站内通知（点击前重新读取）
│   └── services/
│       ├── transport.ts   wx.request 适配，可替换为其他传输
│       ├── client.ts     Bearer 注入、状态码到契约错误的映射
│       ├── session.ts    会话令牌的本地存储
│       ├── auth.ts       微信登录与退出会话
│       ├── env.ts        Mock/测试服务地址切换与全局客户端
│       ├── api.ts        邀请、分派、通知、订阅偏好、会话接口及“超时后重查”的接受流程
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

1. 根目录运行 `pnpm mock`，Mock 只监听 `http://127.0.0.1:4310`，重启后数据清空。
2. 微信开发者工具导入 `apps/miniprogram`，点“工具 → 构建 npm”。命令行需先在工具中打开“设置 → 安全设置 → 服务端口”，再运行 `cli build-npm --project <apps/miniprogram 的绝对路径>`。
3. 详情 → 本地设置勾选“不校验合法域名”（仅 Mock 调试需要）。模拟器中编译即可打开欢迎页。

## 测试数据与复现路径

Mock 固定身份 `demo-student`，题面来自[劳务合同案](../../packages/contracts/examples/labor.json)（不含标注）。初始 `GET /invitations` 只返回 1 条待接受邀请（含 `id,item,task,title,creatorId,inviter,role,restricted,expiresAt`），初始没有通知、消息投递偏好 `allowed=false`：

- `demo`：单份邀请，接受后 `allocation=assigned`，生成分派 `a1`（任务 `t1`、任务文书 `td1`）。
- `group`：任务级（`stage=task`）邀请，接受后 `allocation=waiting`、没有分派 ID，`GET /tasks` 中包含该任务，`GET /assignments` 中不包含，用于验证“待分派”。
- `multi`：多份邀请，接受后 `allocation=assigned`，返回两份分派 `b1`/`b2`（`taskDocumentId` 分别为 `part0`/`part1`），用于验证按 `taskDocumentId` + 分派 ID 选择。
- `closed`：已关闭邀请，`canAccept=false`，`POST /invitations/closed/accept` 返回 409 `CLOSED`。
- `restricted`：受限邀请，`restricted=true`、`canAccept=true`，`POST /invitations/restricted/accept` 返回 503 `PROVIDER_UNAVAILABLE`，页面提示稍后重新核验并保留邀请入口。
- `expired`：已失效邀请，`GET /invitations/expired` 与 `POST /invitations/expired/accept` 返回 410 `UNAVAILABLE`。

`group`、`multi`、`closed`、`restricted`、`expired` 不在初始邀请列表中，可直接用邀请 id 打开。接受 `demo` 后 `GET /notifications` 出现未读通知 `n1`（`kind=assigned`，`assignmentId=a1`）。欢迎页用 `GET /invitations` 列出条目，再逐条用 `GET /invitations/{id}` 预览并以 `canAccept` 为准；列表失败或单项预览失败都会明确展示原因。`GET /tasks` 与 `GET /assignments` 左连接用于区分待分派。`GET /subscriptions` 初始返回 `{allowed:false}`，`POST /subscriptions` 只接受 `{allowed}` 布尔字段并返回同一结构。在 `services/env.ts` 中切换 `env`；测试服务地址为占位值，待后端提供后替换。

| 场景           | 操作                                                                                          | 预期                                                                                                                                                                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 欢迎页初始状态 | 打开欢迎页                                                                                    | 显示“学生（demo-student） · 本机模拟身份，不是正式登录”，来自 `GET /me`；未读 0 条；待接受的邀请 1 条：`demo`（标注者 · 标注 · 邀请方 teacher），列表字段来自 `GET /invitations`，逐条预览确认详情                                                                                     |
| 查看并接受     | 欢迎页点 `demo` 邀请，或编译模式启动页 `pages/invitation/index`，参数 `id=demo`               | 显示任务名、待确认、邀请方 teacher、创建者、职责标注者、阶段标注、截止未设置；点“确认接受任务”后显示已接受、分派 `a1` 与“查看任务进度”，回到欢迎页后该邀请不再列出；可再次进入同一邀请直接定位原分派 `a1`                                                                              |
| 已关闭邀请     | 启动参数 `id=closed`                                                                          | 显示“已关闭”与“该文书已关闭，当前无法接受邀请。”，不显示确认接受按钮（`canAccept=false`）；`CLOSED` 错误码映射为同一文案，`VERSION_CONFLICT`/未知错误码不误报关闭                                                                                                                      |
| 已失效邀请     | 启动参数 `id=expired`                                                                         | 显示“这份邀请已失效”                                                                                                                                                                                                                                                                   |
| 受限邀请       | 启动参数 `id=restricted`，点确认接受                                                          | 预览提示需先完成身份核验；接受返回 503 `PROVIDER_UNAVAILABLE` 时停留在邀请页，提示“身份核验暂时不可用，请稍后重新核验，邀请入口会保留。”，保留原邀请与接受按钮，不自动重试或退化为公开接受                                                                                             |
| 任务级待分派   | 启动参数 `id=group`，点确认接受                                                               | 接受后显示“待分派”和待分派说明，不显示“查看任务进度”，不跳任务列表；“我参与的任务”页把该任务列在“待分派”区块                                                                                                                                                                           |
| 多份邀请选择   | 启动参数 `id=multi`，点确认接受                                                               | 接受后列出两份分派“文书 part0 · 分派 b1”“文书 part1 · 分派 b2”，点击进入对应分派；重新打开该邀请仍列出两份选择                                                                                                                                                                         |
| 响应丢失与重查 | 单测 `tests/miniprogram.test.ts` 用丢弃首次响应的传输复现                                     | 先调 `GET /invitations/{id}` 重查状态，已接受时直接复用该响应，不再第二次 POST 接受；不产生重复分派                                                                                                                                                                                    |
| 身份切换与会话 | 单测覆盖退出登录、换号、401 保留邀请定位、过期响应丢弃                                        | 退出后欢迎页立即清空上一账号的身份、未读与邀请，旧请求晚到也不覆盖新结果；邀请页 401 保留邀请定位，微信登录后重新预览并等待用户手动确认，不自动接受                                                                                                                                    |
| 登录           | 测试环境（`env.mockToken` 为空）打开欢迎页 / 邀请页；Mock 用 `demo-code` 或 `unverified` 登录 | 欢迎页或邀请页进入“请先完成微信登录”，`wx.login` 临时代码发 `POST /sessions/wechat`，首次登录与后续登录共用此入口，无需预先绑定账号；`PROVIDER_UNAVAILABLE` 提示稍后重试并保留邀请入口，`FORBIDDEN` 提示核对微信账号；退出登录后不保留上一账号数据                                     |
| 任务列表与进度 | 接受 `demo`/`group`/`multi` 后进入“我参与的任务”，打开分派                                    | “待分派”区块列出 `t2`；“已分派”区块列出 `a1`、`b1`、`b2`（含角色、阶段、邀请方、创建者（如不同）、分派 ID、已结束标记）；进度页显示职责与邀请方、创建者、分派、任务文书、阶段、交付状态（未提交/已提交版本）、当前保存版本、电脑端可用操作（如“保存、提交”）、截止时间及电脑端继续提示 |
| 站内通知       | 接受 `demo` 后回到欢迎页，点“站内通知”                                                        | 欢迎页按钮显示“1 条未读”；通知列表显示 `n1` 未读；点击时先 `GET /notifications/{id}` 重查，仍未读则 `POST /notifications/{id}/read` 并进入 `a1` 进度页；再次进入显示已读；通知失效或无权访问（403/404/410）时给出说明、不跳转并从本地列表移除该条                                      |
| 订阅消息落地   | 编译模式启动页 `pages/index/index`，参数 `notice=n1`（需先接受 `demo`）                       | 先重查通知再跳转并标记已读；参数不存在或已失效时提示“这条提醒已失效或不属于当前账号”，停留在欢迎页；`GET/POST /subscriptions` 已接入服务层与单测，用于对接投递偏好                                                                                                                     |

自动化测试运行 `pnpm --filter @arg/miniprogram test`，使用 Mock 服务和可注入传输，不需要开发者工具；其中包含页面级测试，用注入的传输驱动页面逻辑验证登录、退出、邀请、待分派、多份选择、通知重查与过期响应隔离。开发者工具界面流程另见下文。

## 开发者工具自动化

`e2e/flow.mts` 用 `miniprogram-automator` 连接微信开发者工具，自动启动根目录 Mock（`http://127.0.0.1:4310`），在真实模拟器中走完上表界面路径（欢迎页待接受邀请入口、接受与重开定位、进度字段、已关闭/已失效、受限邀请核验不可用、待分派、多份选择、任务列表、通知重查与已读、订阅落地、失效提示共 21 步）。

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

注意：微信开发者工具的自动化对 `reLaunch` 和点击偶发超时或丢事件，脚本对路由跳转做了重试；其中已压栈页面再次 `navigateTo` 在自动化里可能不生效（模拟器手动操作正常），流程对需要继续跳转的页面改用 `reLaunch` 重新进入。重试仍失败时先完全退出开发者工具再重跑。`project.config.json` 需保持 `"es6": true`，否则懒加载页面中的 TDesign npm 组件（ESM 产物）会加载失败；TDesign 列表项使用 `bind:click`（组件抛出自定义 `click` 事件）而非 `bind:tap`；相邻的 `wx:if/wx:elif/wx:else` 若复用同一 TDesign 自定义组件节点，可能导致事件绑定停留在旧分支，页面中改用独立 `wx:if` 块或统一为一个固定处理函数的按钮。

## 当前限制与待确认

- 契约来源：`packages/contracts`（0.6.1，已合并主线 `main`，`apps/server`、`scripts/mock.mts` 和 `tests/handoff.ts` 同步）；小程序已按 0.6.1 对齐邀请列表字段、订阅偏好接口、受限邀请 503 与通知失权处理。0.5.0/0.6.1 新增的裁定、工作流、定稿回看、学情与 ZIP 导出/回导属于工作台或服务端接口，小程序不需要接入。小程序代码不再读取或展示 `space`。
- 接受与重查：接受和重查统一返回 `Invitation` 并用同一解析函数（`pending`=未接受、`waiting`=待分派、`assigned`=读 `assignments`）。接受遇到网络或 5xx 时只重查 `GET /invitations/{id}`，已接受则直接复用该响应，不再第二次 POST 接受；受限邀请返回 503 `PROVIDER_UNAVAILABLE` 时保留原邀请与接受入口并提示稍后重新核验，不退化。请求前后校验令牌与请求序号，身份切换或过期响应会被丢弃，不覆盖新结果。
- 待接受邀请：欢迎页用 `GET /invitations` 列出并逐条 `GET /invitations/{id}` 预览；类型已对齐 0.6.1 新增的 `title,creatorId,inviter,role,restricted,expiresAt`，条目展示角色、阶段、邀请方与受限提示，预览失败时用列表字段保留标题并显示该项原因，列表失败时明确显示错误与重试，不再静默显示为空列表；接受资格始终以打开邀请页后的 `canAccept` 为准。
- 待分派：`group` 邀请接受后 `allocation=waiting` 无分派 ID，邀请页与任务列表明确显示“待分派”且不提供进度跳转；“我参与的任务”通过 `GET /tasks` 与 `GET /assignments` 左连接区分待分派与已分派。
- 登录：三端只用微信登录，首次与后续共用 `POST /sessions/wechat`，无需预先绑定 ARG 账号；`wx.login` 临时代码换令牌、`GET /me` 检查身份、`POST /sessions/logout` 退出均已实现，测试环境（`env.mockToken` 为空）显示登录/退出按钮；Mock 支持 `demo-code`（成功）与 `unverified`（503 `PROVIDER_UNAVAILABLE`）。尚未真机验证；Mock 模式仍用固定模拟身份，不是正式登录。
- 站内通知与订阅偏好：`GET /notifications`、`GET /notifications/{id}`、`POST /notifications/{id}/read` 与 `GET/POST /subscriptions` 已接入服务层；点击通知先重查可见通知，禁止从通知内容推导权限，失权（`FORBIDDEN`/`NOT_FOUND`/`UNAVAILABLE`）时提示原因、不跳转并从本地列表移除该条。`GET /subscriptions` 只表示服务端消息投递偏好，不代表微信平台授权或送达；在 services/env.ts 的测试环境配置与服务端一致的 reminderTemplate（仅公开模板 ID）后，站内通知页提供微信提醒入口。用户点击后调用 wx.requestSubscribeMessage，接受时启用偏好，拒绝或关闭时禁用。缺少模板时隐藏入口，站内通知仍可用。服务端订阅消息落地页为 `pages/index/index?notice=<id>`，欢迎页已处理。
- AppID：`project.config.json` 中的 AppID 来自当前模板，正式项目 AppID 由负责人确认。
- 验证范围：开发者工具自动化与页面级单测已覆盖模拟器内的邀请、待分派、多份选择、列表、进度、通知、登录错误与失效场景；真机预览、两账号转发、订阅消息模板与私密消息、`miniprogram-ci` 上传、正式微信登录尚未验证。

## 本地联调与平台边界

- 按 apps/server/README.md 的临时数据库步骤运行 scripts/client-scenarios.mts，随后使用 --pending 和 --restricted 追加两份邀请，启动 NestJS。仅在模拟器的本地副本把 mock 的 baseUrl 换成本机服务地址、label 换为本机服务说明。demo-student 是临时测试身份，不能用于发布或验证正式登录。
- 验证首页退出时切回前台、受限卡片的核验和提醒拒绝可运行 pnpm --filter @arg/miniprogram test。自动化使用替身测试平台回调，真机还需两个微信身份、已获准域名和模板。
- 受限邀请禁用二次转发。入口路径和邀请 ID 与当前微信卡片一致时才使用 shareTicket 调用 wx.authPrivateMessage。proof 仅传递 encryptedData 和 iv 的 JSON 字符串，服务端仍负责解密和匹配邀请活动。不能用客户端 valid 代替服务端授权。当前服务未启用真实资格提供方，未验证平台签发、解密或送达，核验不可用时保留邀请，不转成公开邀请。
