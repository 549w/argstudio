# ARG 微信小程序

微信内的轻量入口：打开分享的邀请、确认接受、查看参与任务与进度，并提示到电脑端继续。标注、提交和裁定在 Web/桌面工作台完成。设计依据见[小程序任务书](../../docs/onboarding/miniprogram.md)和[技术评审](../../docs/design/sdd/miniprogram-options.md)。

## 目录结构

```
apps/miniprogram
├── miniprogram/
│   ├── app.ts / app.json / app.scss   入口与集中主题变量
│   ├── assets/share-cover.png        转发卡片的中性封面
│   ├── pages/index                   欢迎、身份状态、待接受邀请、站内通知入口与提醒落地
│   ├── pages/invitation              邀请详情与接受
│   ├── pages/assignments             我参与的任务
│   ├── pages/assignment              任务进度与电脑交接提示
│   ├── pages/notifications           站内通知
│   └── services/
│       ├── transport.ts   wx.request 适配，可替换为其他传输
│       ├── client.ts     Bearer 注入、状态码到契约错误的映射
│       ├── session.ts    会话令牌的本地存储
│       ├── auth.ts       微信登录与退出会话
│       ├── env.ts        Mock/测试服务地址切换与全局客户端
│       ├── api.ts        邀请、分派、通知、会话接口及“超时后重查”的接受流程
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

Mock 固定身份 `demo-student`，邀请标识 `demo`，接受后生成分派 `a1`，题面为[劳务合同案](../../docs/design/examples/labor.json)（不含标注）。为便于演示，Mock 还预置两份已接受任务：`a2` 劳务合同案复核（复核者、复核、已提交 ver-09、有截止时间）、`a3` 劳务合同案论证图（标注者、论证图、已结束、未提交），以及两条通知 `n2` 可复核（未读，关联 a2）和 `n3` 已结束（已读，关联 a3）。因此欢迎页初始显示 1 条未读和 1 条待接受邀请（`demo`，来自 `GET /invitations` 并用 `GET /invitations/{id}` 补充展示信息），点开即可查看并接受；接受 `demo` 后待接受邀请消失，分派共 3 条、通知共 3 条（2 条未读）。在 `services/env.ts` 中切换 `env`；测试服务地址为占位值，待后端提供后替换。

| 场景           | 操作                                                                                | 预期                                                                                                                                                                                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 欢迎页身份     | 打开欢迎页                                                                          | 显示“学生（demo-student） · 本机模拟身份，不是正式登录”，来自 `GET /me`；未读 1 条（预置通知 `n2`）；待接受的邀请列出“劳务合同案练习 / 学生 · 标注 · 邀请方 demo-teacher / 查看并接受”                                                                                                          |
| 查看并接受     | 欢迎页点待接受邀请，或添加编译模式，启动页 `pages/invitation/index`，参数 `id=demo` | 显示任务名、待确认、邀请方 demo-teacher、职责学生、阶段标注、截止未设置；接受后显示“已接受”和“查看任务进度”，回到欢迎页后该邀请不再列出                                                                                                                                                         |
| 重复接受       | 接受后再进入同一邀请                                                                | 状态为已接受，不产生重复分派（列表中来自该邀请的仅 a1）                                                                                                                                                                                                                                         |
| 已失效邀请     | 启动参数 `id=expired`                                                               | 显示“这份邀请已失效”                                                                                                                                                                                                                                                                            |
| 无效身份       | `env.ts` 把 `mockToken` 改为其他字符串                                              | 欢迎页显示无权限提示；邀请页显示无权限提示；改回后恢复                                                                                                                                                                                                                                          |
| 响应丢失       | 单测 `tests/miniprogram.test.ts` 用丢弃首次响应的传输复现                           | 按邀请重查状态后重新取得本人分派，不产生重复分派                                                                                                                                                                                                                                                |
| 任务列表与进度 | 欢迎页进入“我参与的任务”，打开分派                                                  | 列表共 3 条：a1“学生 · 标注 · 邀请方 demo-teacher · 分派 a1”、a2“复核者 · 复核 · 邀请方 demo-teacher · 分派 a2”、a3“标注者 · 论证图 · 邀请方 demo-reviewer · 分派 a3 · 已结束”；进度页显示任务状态、职责与邀请方、当前阶段、交付状态（未提交/已提交版本）、当前版本、截止时间及电脑端继续的提示 |
| 站内通知       | 接受邀请后回到欢迎页，点“站内通知”                                                  | 欢迎页按钮显示“2 条未读”；通知列表共 3 条：n1“新任务 / 未读”、n2“可复核 / 未读”、n3“已结束 / 已读”；点开 n1 后变为已读并进入进度页；再次进入 n1 已读、n2 仍未读                                                                                                                                 |
| 订阅消息落地   | 编译模式启动页 `pages/index/index`，参数 `notice=n1`（需先接受）                    | 自动标记已读并跳到对应分派；参数不存在时提示“这条提醒已失效或不属于当前账号”                                                                                                                                                                                                                    |

自动化测试运行 `pnpm --filter @arg/miniprogram test`，使用 Mock 服务和可注入传输，不需要开发者工具。开发者工具界面流程另见下文。

## 开发者工具自动化

`e2e/flow.mts` 用 `miniprogram-automator` 连接微信开发者工具，自动启动根目录 Mock（`http://127.0.0.1:4310`），在真实模拟器中走完上表全部界面路径（欢迎页待接受邀请入口、邀请接受、任务列表与进度、站内通知标记已读、订阅落地、失效提示共 16 步）。

在仓库根目录运行：

```sh
pnpm --filter @arg/miniprogram test:e2e
```

前置条件：

- 安装并登录微信开发者工具（本次验证版本 Stable 2.01.2510290，基础库 2.32.3），在“设置 → 安全设置”打开服务端口；可用环境变量 `WX_DEVTOOLS_CLI` 指定 `cli.bat` 路径。
- 已执行过一次“构建 npm”（`miniprogram_npm` 产物不入库）。
- 本地关闭域名校验（详情 → 本地设置勾选“不校验合法域名”，或保留仅含 `setting.urlCheck=false` 的 `project.private.config.json`，该文件不入库）。不要从旧模板带入其他 private 配置，否则会丢失 `useCompilerPlugins` 导致编译失败。
- `4310` 端口空闲；被其他程序占用时脚本会直接报错退出（Mock 默认地址固定为 4310）。

脚本会先退出旧的自动化会话，再用 CLI 以 `--auto-port 9420` 启动自动化；结束或失败时关闭自动化连接并停止 Mock。若当前工具的自动化不支持截图，会打印提示并跳过截图；支持时截图写入 `tmp/miniprogram-e2e/`（已忽略，不入库）。断言以页面数据和元素文案为准。

注意：微信开发者工具的自动化对 `reLaunch` 和点击偶发超时或丢事件，脚本对路由跳转做了重试；重试仍失败时先完全退出开发者工具再重跑。`project.config.json` 需保持 `"es6": true`，否则懒加载页面中的 TDesign npm 组件（ESM 产物）会加载失败；TDesign 列表项使用 `bind:click`（组件抛出自定义 `click` 事件）而非 `bind:tap`。

## 当前限制与待确认

- 契约来源：`packages/contracts`、`scripts/mock.mts` 和 `tests/handoff.ts` 对齐了后端分支 `feat/server-collaboration`（提交 `0e4c3ba`），该分支尚未合并；合并前如主线契约有变需重新对齐。小程序代码不再读取或展示 `space`。
- 接受超时重查：先查 `GET /invitations/{id}`，已接受时再调一次 `POST /invitations/{id}/accept`（服务端按邀请与账号去重）拿回本人分派，不再按 `taskId` 匹配列表。
- 待接受邀请：欢迎页通过契约中的 `GET /invitations`（Mock 已补该路由，返回 `{id, item}`）列出当前账号的待接受邀请，再逐条调用 `GET /invitations/{id}` 展示任务名、职责、阶段与邀请方；契约只返回 `item` 标识，暂不展示。预览失败的邀请不列出。
- 登录：客户端的微信登录请求（`wx.login` → `POST /sessions/wechat` 保存令牌）、退出登录与切换账号清本地令牌已实现，在测试环境（`env.mockToken` 为空）显示登录/退出按钮；Mock 不支持 `/sessions/wechat`，服务端需配置 `WECHAT_APP_ID/WECHAT_APP_SECRET` 且账号须预先绑定，尚未真机验证。Mock 模式仍用固定模拟身份，不是正式登录。
- 待分派：任务书提到的“尚未分派文书显示待分派”在契约中没有对应状态（分派必带 `documentId`/`versionId`），暂未实现。
- 站内通知：`GET /notifications`、`POST /notifications/{id}/read` 已接入（Mock 已补这两个路由与 `POST /subscriptions`）；订阅消息的模板 ID 与字段由服务端配置、契约未暴露给客户端，暂无法调用 `wx.requestSubscribeMessage`，模板、触发条件和真机跳转待与后端核对。服务端订阅消息落地页为 `pages/index/index?notice=<id>`，欢迎页已处理。
- AppID：`project.config.json` 中的 AppID 来自当前模板，正式项目 AppID 由负责人确认。
- 验证范围：开发者工具自动化已覆盖模拟器内的邀请、列表、进度、通知与失效场景；真机预览、订阅消息模板与私密消息、`miniprogram-ci` 上传、正式登录与待分派尚未验证或实现。
