# 手机接受邀请，电脑继续标注

**契约 0.3.0**　按 DD-015、016、026 迁移。删除旧组织字段与路由。用任务、任务文书和分派 ID 定位工作。客户端按生成类型读取必填字段，替换旧测试数据。

首轮联调草案。后端与消费端直接协商可逆细节，同步修改 OpenAPI、文书 Schema、Mock 和测试。运行 `pnpm contracts:generate` 更新类型。使用方以 `workspace:*` 引用 `@arg/contracts`，仅导入类型，例如 `import type { components } from "@arg/contracts"`。

根目录运行 `pnpm mock`。另一终端模拟同一用户在手机接受邀请，电脑查询分派并打开文书。

```sh
url=http://127.0.0.1:4310
auth='Authorization: Bearer demo-student'
curl -H "$auth" "$url/invitations/demo"
curl -H "$auth" -X POST "$url/invitations/demo/accept"
curl -H "$auth" "$url/assignments"
curl -H "$auth" "$url/assignments/a1"
```

只供本机开发，重启清空。Vue 经开发代理转发，小程序在本机开发者工具调试。真机不能用电脑的回环地址。固定测试身份不能用于正式环境。缺凭据返回 401，其他身份返回 403，过期邀请用 /invitations/expired 验证 410。

- POST /assignments/a1/versions 传 `{operationId, document}`。document.versionId 是编辑起点，成功后取响应的新版本。样例只演示固定原文和规范下的标注。过期起点返回 VERSION_CONFLICT，客户端保留本地修改。
- POST /assignments/a1/submissions 传 `{operationId, versionId}`，提交指向已保存版本。超时重试复用原操作 ID 和请求，改动请求须换 ID。
- [劳务案](examples/labor.json)展示已标注内容。初始分派清空标注、关系和布局。区间按 Unicode 码点从零计，左闭右开。关系可引用另一关系，草稿空端点用 null。结构校验不能代替定稿与导出前的语法诊断。

[完整请求与断言](../../tests/handoff.test.ts)可用 `pnpm exec vitest run tests/handoff.test.ts` 独立运行。

后端牵头维护公共 API，工作台和小程序两位负责人共同设计、验证。按本次分工连续完成实现、自测和可用的联调。首个场景只用于串通各端，无需逐接口、逐页面或逐阶段等批准。见[接口协作](../../docs/collaboration.md#接口协作)。

## 微信登录

三端只用微信登录。桌面纯本机编辑免登录。小程序把 wx.login 临时代码发给 POST /sessions/wechat，成功后取 token 和内部 id，再用 GET /me 检查身份。首次登录与后续登录共用此入口，用户无需注册、绑定、找管理员或提供姓名学号。POST /sessions/logout 退出。换号时清除上个用户的授权结果、页面和缓存，按新身份重查。

- 会话过期或微信登录码无效返回 401 UNAUTHENTICATED。保留邀请定位，重新取得微信登录码，登录后再次预览，等用户主动确认。
- 微信暂时无法核验、缺少核验适配或身份来源有冲突返回 503 PROVIDER_UNAVAILABLE。提示稍后重新核验，保留入口，禁止退化为公开接受。错身份或无权返回 403 FORBIDDEN。过期、撤销或不存在的邀请返回 410 UNAVAILABLE。
- [脱敏请求和响应](examples/handoff.json) 中的固定代码和令牌只用于 Mock。Mock 识别 demo-code 和 unverified，正式服务不接受测试身份。电脑端微信登录方式尚待核验，当前跨设备测试使用同一微信应用身份的核验替身。

## 邀请、分派与恢复

1. POST /tasks/{task}/invitations 的 targets 每项填写 duty，可带 actor 定向邀请，省略 actor 即多人分别接受。指定 items 时按文书各自发邀请，可按 kind 筛选。省略 items 表示先接受任务、后分派文书。restricted 为 true 时，首次接受还需 proof 和服务端资格核验。当前未配置可用的正式核验器，默认拒绝。
2. GET /invitations/{id} 查询本人的 Invitation。按 canAccept 控制确认按钮，向用户展示 inviter、creator、role、stage、deadline。任务级预览的 stage 为 task，具体期限以 assignments 内每篇文书为准。点击确认才 POST /invitations/{id}/accept。**单份返回 Assignment，多份或待分派返回 Invitation**。可用 `"assignments" in result` 分支判断。首次接受已关闭标注邀请时原样返回 HTTP 409 和 `{"code":"CLOSED"}`，不分派。裁定职责可在关闭后补派。
3. 冷启动或响应丢失均先 GET 原邀请。allocation 为 pending 时尚未接受，waiting 时显示待分派，assigned 时读取 assignments。多份时展示供选择，按 taskDocumentId 和分派 id 续接。不要用标题、列表顺序或仅凭 taskId 选第一份。已接受后无须再次验证群资格。撤回入口不撤销已接受的工作。撤销分派或参与资格后须重查。
4. 创建者 GET /tasks/{task}/participants 查看确认者。POST /tasks/{task}/allocations 批量提交 items 和 participants，每项含原任务级 invitation、actor 和可选 kind。邀请的职责沿用至分派。微信端和电脑端均可 GET /tasks 查看已接受但未分派的任务，GET /assignments 读取有效分派列表。按 actions 控制保存、提交、比对和裁定入口。GET /notifications 取 taskId、invitationId、assignmentId，点击时重新请求对应资源，禁止从通知推导权限。
5. versionId 是当前保存版，submittedVersionId 是本阶段正式提交版，空值表示未交。标识按原串回传，允许 `v:7`。请求收到明确拒绝时保留原稿。提交结果未知时 GET /operations/{operationId}，未找到可用原操作号、原内容重发。重开后主动重交使用新操作号。关闭请求重试沿用原 epoch，过期事件冲突须刷新进度。

Mock 可用 demo、group、closed、expired 走查单份、等待、关闭和失效，GET /operations/submit7 重查回执。多人、批量分派、受限资格和持久化请切换到 [真实服务及种子](../../apps/server/README.md)。同源断言见 [handoff.ts](../../tests/handoff.ts)。

## 工作台交换

[劳务案诊断样例](examples/diagnostics.json) 的 target 指向要替换的要素，issues 是阻断位置。未分类标记保留 null 并由工作台提示，关系空端点、M 方向颠倒等阻断正式定稿、成果导入和导出，返回 422 INVALID_SYNTAX 和要素 ID。允许暂存和提交问题草稿。相同规范版本必须对应相同定义，冲突返回 400 INVALID_REQUEST。模板、任务、批改和授权信息不得混入交换文书。
