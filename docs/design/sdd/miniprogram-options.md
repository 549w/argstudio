# 微信小程序技术选型评审

2026-12-13 · DD-025、026、033、034、037、041、042 · [返回体系结构](architecture.md) · 原生 TypeScript 与 TDesign 已确认，微信唯一登录已确认（2026-12-16），电脑端接入路线待核验

## 1 选型结论

采用微信原生小程序框架、TypeScript、WXML、WXSS。原生 Page 和 Component 管理页面和可复用组件，按需使用 TDesign MiniProgram。通过 wx.request 接入统一 NestJS 服务，复用 ARG 身份、任务、通知和权限。不引入第二套业务后端或独立用户库。

本轮依据是一次具体交接。老师在微信里分享练习，受邀人查看邀请、确认接受，晚上在电脑上找到同一分派。手机只呈现获准的邀请、任务、进度和通知。编辑、裁定和完整画布留在工作台。借助手机能否可靠进入同一项工作，优先于可编译到多少个平台。

## 2 同一场景下的路线比较

| 路线 | 对 ARG 的收益 | 需要承担的工作与改选条件 |
|---|---|---|
| [原生 TypeScript](https://developers.weixin.qq.com/miniprogram/dev/devtools/projectconfig.html) | 微信开发者工具支持 TypeScript 编译插件。页面生命周期、转发回调、订阅操作与官方示例直接对应 | WXML、WXSS 与 Vue 模板不同，需维护小程序自己的组件及 setData 更新逻辑。状态集中在页面和少量会话数据时可控 |
| [uni-app Vue 3 + TypeScript](https://uniapp.dcloud.net.cn/tutorial/project.html) | 复用 Vue 编程习惯，若同一套轻量界面还要发布为移动网页，价值提升 | 微信侧仍需处理登录、分享和授权。要维护编译目标和输出目录，排错时区分 Vue 源码与生成的小程序。若确认移动网页与微信同时交付，首选复评 |
| [Taro + Vue 3](https://docs.taro.zone/docs/composition-api) | 支持 Vue 组合式接口与小程序生命周期，适合多小程序目标 | 需要协调框架、运行时与平台插件版本。若团队形成多平台小程序交付需求，再复评 |
| 工作台网页嵌入 | 既有移动网页成熟时可复用内容页 | 当前完整工作台以三栏和桌面编辑为核心，缺少现成手机页面。仍要另做微信入口、登录与手机适配，暂不作为主路线 |

工程判断基于实际交付范围，未运行框架性能对比。选原生不意味着从头编写控件。[TDesign](https://github.com/Tencent/tdesign-miniprogram) 可提供列表、标签、空状态、加载、对话框等。排版、文案、色彩和间距沿用 ARG 视觉原则。先验证原生按钮分享事件和组件样式覆盖，再决定封装范围。首版按页面保存筛选与加载状态，回到前台重新查询关键进度，避免维护完整客户端任务副本。

## 3 微信能力与 ARG 业务的边界

| 动作 | 实现建议 | 失败与隐私检查 |
|---|---|---|
| 微信登录与身份核验 | [wx.login](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html) 获取临时凭证，由 NestJS 调用 code2Session。以小程序 AppID 和 OpenID 查找内部用户记录。身份无法核实时按下文 §6 处理，保留原邀请 | 不能假定存在 UnionID，不能凭昵称合并用户记录。AppSecret 和 session_key 留在服务端。无需用户另行注册或绑定账号 |
| 发邀请 | 有权发起者预先取得服务端邀请标识。通过 [onShareAppMessage](https://developers.weixin.qq.com/miniprogram/dev/reference/api/Page.html) 指定标题、路径和中性封面。页面转发按钮和菜单遵守同一规则 | 默认截图可能携带内容。卡片不展示案情、成绩或名单。受邀人和转发者都不能因拿到路径而自动获得权限 |
| 接受 | 服务端重新核对邀请有效期、受邀对象、任务状态、允许的接受方式。用户确认后按同一邀请与账号去重。服务端返回任务、待分派状态或具体分派 | 区分定向邀请和允许多人参加的入口，不能把群邀请默认设成首人使用后即失效。超时重查，已接受返回已有入口 |
| 查看进度 | 全部端读取同一任务文书的服务端状态。Web 或桌面端按 ARG 账号打开“我参与的任务” | 微信内无需唤起电脑应用。QQ 卡片、跨应用深链均不作为首轮验收前提 |
| 提醒 | 首先保证站内通知和任务列表可查。按[订阅消息指南](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/subscribe-message.html)核对模板，仅在本人未提交且有截止时间的标注副本上，用户主动点击截止提醒入口后再调[订阅 API](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/subscribe-message/wx.requestSubscribeMessage.html) | 仅在对应模板返回 accept 时按[订阅契约](../../../packages/contracts/README.md#订阅与通知)登记副本和 epoch。用户拒绝、模板不可用或消息投递失败时仍可接受和完成任务。收到旧提醒时重新授权并刷新当前状态 |

### 私密邀请验证（待真机核验）

微信私密消息可作为受限邀请的候选。先按邀请关联 activityId，用 wx.updateShareMenu 声明私密消息。接收者登录后以 shareTicket 调用 wx.authPrivateMessage，服务端核对解密所得的 activityId 和当前邀请。核验失败不能自动改为公开邀请。只在首次接受时核验接收资格，已接受后按 ARG 授权继续。

[微信私密消息说明](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/share/private-message.html)按验证时的群成员身份判断，卡片不可二次转发。分别测试群内、群外、验证前退群、接受后退群、创建者向两个群直发和仅凭路径访问。未验证前不承诺只认首个群。

## 4 给队友与 Agent 的交付约定

- 小程序只消费所需 OpenAPI 类型、错误含义、标准样例和可迁移的设计变量。生成请求层时使用 wx.request 适配器，验证运行时不依赖浏览器 DOM、Node.js 或工作台包。不引用 X6、elkjs、Prisma 或完整教学答案类型。
- 以官方 [API 类型](https://github.com/wechat-miniprogram/api-typings) 和目标基础库核对调用。固定一个页面示例供 Agent 复用。独立类型检查、开发者工具编译、运行时数据校验分开验收。按[官方 npm 构建规则](https://developers.weixin.qq.com/miniprogram/dev/devtools/npm.html)验证从干净检出可打包，特别核对工作区依赖路径。禁止手改生成目录。
- 无凭据的检查覆盖状态映射、超时与重试、错误显示和卡片内容。具备开发者工具的机器运行[小程序自动化](https://developers.weixin.qq.com/miniprogram/dev/devtools/auto/quick-start.html)，验证入口恢复、列表更新和页面导航。微信[AI 自动化测试](https://developers.weixin.qq.com/miniprogram/dev/devtools/minitest/ai_autotest.html)文档标为内测，不将其设为团队必需条件。
- 真机用两账号在真实聊天中转发，分别验证正确接受、另一账号打开定向邀请、重复点击、撤销后重开、拒绝订阅和换到电脑继续。检查标题与缩略图。PR 附脱敏证据并写清模拟和真机各自覆盖的范围。
- 负责人尽早核对项目 AppID、主体及类目、[备案](https://cloud.tencent.com/document/faq/243/55796)、隐私声明、成员权限、模板和[HTTPS 通讯域名](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)。关闭调试和跳过校验后复测。体验版演示、[提审与正式发布](https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/release.html)分别记账。[miniprogram-ci](https://developers.weixin.qq.com/miniprogram/dev/devtools/ci.html)可用于构建、预览和上传。上传私钥由负责人掌管，常规 PR 检查不使用发布凭据。

## 5 调研记录

临时目录只读核对 npm 发布包。miniprogram-api-typings 5.3.2 的 lib.wx.page.d.ts 与 lib.wx.api.d.ts 涵盖转发默认图、登录和订阅条件。tdesign-miniprogram 1.18.1 核对组件目录。miniprogram-automator 0.13.0、miniprogram-ci 2.1.31 核对各自 README。@tarojs/plugin-platform-weapp 4.3.3 和 @dcloudio/uni-mp-weixin 3.0.0-5030920261208003 核对微信目标包。上述为调研样本，未锁定版本。未登录项目后台、运行构建、真机测试或提审，当前发布资格未知。

## 6 微信唯一登录（已确认）与跨端接入（待验证）

三端只提供微信登录，无需注册或绑定独立的 ARG 账号。ARG 保留内部用户、会话、权限及归属记录，不自建密码。设备间交接和微信无法使用时的恢复策略仍待验证。

- 小程序用[小程序登录](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html)。Web 的官方 OAuth 路线走[网站应用微信登录](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)，须分别核准网站应用和登录权限。桌面端建议在系统浏览器打开已获准的 ARG 网站，用户确认本次设备登录，由服务端将结果交回发起端。仅在平台允许该用途且真机验证通过后采用。
- 两个应用绑定同一开放平台账号并实际取得相同 [UnionID](https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/union-id.html) 时映射至同一 ARG 用户。不同应用的 OpenID 不可直接比较。若身份无法可靠关联，保留邀请并暂停交接，不合并或重复创建内部用户记录。不得用微信昵称猜测。
- 在[网站应用审核规范](https://developers.weixin.qq.com/doc/oplatform/Website_App/operation.html)及实际后台核对主体、官网、备案、登记表和类目，不能由小程序审核通过推定网站可用。未核实个人主体资格或仅微信登录能否过审。若受阻，评审§6.2的微信设备确认路线，不擅自加入密码、短信或第三方扫码中转。
- 验收时分别从电脑和微信首次进入，用同一身份接受任务并核对任务列表，再换另一微信确认无交叉。另测取消、过期、缺失 UnionID 和无法联网。已获准保留的桌面离线工作不依赖每次在线扫码，联网操作仍需验证会话和权限。

### 6.1 申请与排期判断（2026-12-13）

负责人已注册个人主体小程序，尚未完成小程序备案。已有个人备案域名，无可用企业主体。官网与开放平台权限仍待核实。桌面本机编辑免登录，不依赖平台审核。云端只用微信登录。

- [工信部备案通知第七条](https://www.miit.gov.cn/zwgk/zcwj/wjfb/tz/art/2023/art_920db564162e4312916a01bed6540ad8.html)规定省级通信管理局收到齐全准确的材料后，二十个工作日内予以备案。材料准备、平台初审、补正和版本发布审核另计。
- 网站应用另核实主体、官网、网站备案信息和登记表。[微信审核规范](https://developers.weixin.qq.com/doc/oplatform/Website_App/operation.html)第八节涉及主办单位、公章与认证主体一致性。境内个人能否满足要求须由平台确认。不能据已有小程序账号承诺网站登录。
- 建议先用两个工作日核验申请入口与材料缺口。此为团队排期建议，不是审核时限。若资格未明，使用隔离测试身份验证多端交接，不将测试入口带入正式环境。

### 6.2 同产品设备确认（官方扫码登录受阻时的备选，未获平台确认）

另一条路线仅在微信小程序内识别微信身份。电脑展示带一次性请求标识的[小程序码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_getunlimitedqrcode.html)，用户确认具体设备后，ARG 后端为该请求建立本产品会话。没有第二个微信应用身份需要匹配，因此流程本身不依赖 UnionID。不得仅凭扫码放行，不向电脑下发微信凭证。取消、超时、重复确认及另一台电脑均不得获得该会话。

[Authing 接入文档](https://docs.authing.cn/v2/guides/wechat-ecosystem/wechat-miniprogram-qrcode/)及[开源实例](https://github.com/likeyun/Xcx_ScanLogin)说明存在实践，不能证明微信批准个人主体采用。按[平台服务条款](https://developers.weixin.qq.com/miniprogram/product/service.html)第 4.4、4.9 条核实跨端身份用途及授权。按[运营规范](https://developers.weixin.qq.com/miniprogram/product/)检查独立功能、用户告知、审核一致性和身份展示。即使只传 ARG 会话，仍需判断建立会话时使用小程序身份的目的是否获准。

先按[咨询稿](../../onboarding/wechat-registration.md)向平台区分首次微信登录、已有用户确认、Web 与 Electron。优先走网站应用官方扫码登录。若主路线受阻，且设备确认获准并通过验证，则采用本节方案。若仅能使用官方 OAuth 或答复不明确，保留测试环境联调，向负责人报告微信接入阻塞点。不能以技术可运行代替平台判断。
