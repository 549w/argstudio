# ARG 微信小程序

微信内的轻量入口：打开分享的邀请、确认接受、查看参与任务与进度，并提示到电脑端继续。标注、提交和裁定在 Web/桌面工作台完成。设计依据见[小程序任务书](../../docs/onboarding/miniprogram.md)和[技术评审](../../docs/design/sdd/miniprogram-options.md)。

## 目录结构

```
apps/miniprogram
├── miniprogram/
│   ├── app.ts / app.json / app.scss   入口与集中主题变量
│   ├── assets/share-cover.png        转发卡片的中性封面
│   ├── pages/index                   欢迎、身份状态、站内通知入口与提醒落地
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

Mock 固定身份 `demo-student`，邀请标识 `demo`，接受后生成分派 `a1`，题面为[劳务合同案](../../docs/design/examples/labor.json)（不含标注）。在 `services/env.ts` 中切换 `env`；测试服务地址为占位值，待后端提供后替换。

| 场景           | 操作                                                             | 预期                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 欢迎页身份     | 打开欢迎页                                                       | 显示“学生（demo-student） · 本机模拟身份，不是正式登录”，来自 `GET /me`                                                                                                |
| 查看并接受     | 添加编译模式，启动页 `pages/invitation/index`，参数 `id=demo`    | 显示任务名、待确认、邀请方 demo-teacher、职责学生、阶段标注、截止未设置；接受后显示“已接受”和“查看任务进度”                                                            |
| 重复接受       | 接受后再进入同一邀请                                             | 状态为已接受，“我参与的任务”仍只有一份分派                                                                                                                             |
| 已失效邀请     | 启动参数 `id=expired`                                            | 显示“这份邀请已失效”                                                                                                                                                   |
| 无效身份       | `env.ts` 把 `mockToken` 改为其他字符串                           | 欢迎页显示无权限提示；邀请页显示无权限提示；改回后恢复                                                                                                                 |
| 响应丢失       | 单测 `tests/miniprogram.test.ts` 用丢弃首次响应的传输复现        | 按邀请重查状态后重新取得本人分派，仍只有一份分派                                                                                                                       |
| 任务列表与进度 | 欢迎页进入“我参与的任务”，打开分派                               | 列表显示“学生 · 标注 · 邀请方 demo-teacher · 分派 a1”；进度页显示任务状态、职责与邀请方、当前阶段、交付状态（未提交/已提交版本）、当前版本、截止时间及电脑端继续的提示 |
| 站内通知       | 接受邀请后回到欢迎页，点“站内通知”                               | 欢迎页按钮显示“1 条未读”；通知列表显示“新任务 / 未读”；点开后变为已读并进入进度页；再次进入未读数清零                                                                  |
| 订阅消息落地   | 编译模式启动页 `pages/index/index`，参数 `notice=n1`（需先接受） | 自动标记已读并跳到对应分派；参数不存在时提示“这条提醒已失效或不属于当前账号”                                                                                           |

自动化测试运行 `pnpm --filter @arg/miniprogram test`，使用 Mock 服务和可注入传输，不需要开发者工具。开发者工具自动化（miniprogram-automator）和真机验证尚未执行，见下文。

## 当前限制与待确认

- 契约来源：`packages/contracts`、`scripts/mock.mts` 和 `tests/handoff.ts` 对齐了后端分支 `feat/server-collaboration`（提交 `0e4c3ba`），该分支尚未合并；合并前如主线契约有变需重新对齐。小程序代码不再读取或展示 `space`。
- 接受超时重查：先查 `GET /invitations/{id}`，已接受时再调一次 `POST /invitations/{id}/accept`（服务端按邀请与账号去重）拿回本人分派，不再按 `taskId` 匹配列表。
- 登录：客户端的微信登录请求（`wx.login` → `POST /sessions/wechat` 保存令牌）、退出登录与切换账号清本地令牌已实现，在测试环境（`env.mockToken` 为空）显示登录/退出按钮；Mock 不支持 `/sessions/wechat`，服务端需配置 `WECHAT_APP_ID/WECHAT_APP_SECRET` 且账号须预先绑定，尚未真机验证。Mock 模式仍用固定模拟身份，不是正式登录。
- 待分派：任务书提到的“尚未分派文书显示待分派”在契约中没有对应状态（分派必带 `documentId`/`versionId`），暂未实现。
- 站内通知：`GET /notifications`、`POST /notifications/{id}/read` 已接入（Mock 已补这两个路由与 `POST /subscriptions`）；订阅消息的模板 ID 与字段由服务端配置、契约未暴露给客户端，暂无法调用 `wx.requestSubscribeMessage`，模板、触发条件和真机跳转待与后端核对。服务端订阅消息落地页为 `pages/index/index?notice=<id>`，欢迎页已处理。
- AppID：`project.config.json` 中的 AppID 来自当前模板，正式项目 AppID 由负责人确认。
