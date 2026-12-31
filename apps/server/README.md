# ARG 后端

NestJS 和 PostgreSQL 提供一套 HTTP API。接口入口见 [OpenAPI](../../packages/contracts/openapi.json) 和 [TypeScript 类型](../../packages/contracts/api.d.ts)。业务职责按 [设计说明书](../../docs/design/sdd/architecture.md) 划分。[验收记录](acceptance.md) 区分了实际服务、替身和未验证部分。

[最终轮接管与 017 恢复复验](final.md) · [第二阶段联调、恢复演练与验收矩阵](phase-two.md) · [契约 0.20.0](../../packages/contracts/README.md)。身份与资料在 identity.ts/profile.ts，电脑确认在 device-login.ts，分享与扫码入口在 invitations.ts，历史回执在 assignments.ts，小程序码与分享链接在 wechat-code.ts，远程 MCP 与 OAuth 在 oauth.ts/mcp.ts/agentTools.ts，自动入库判同在 autofinal.ts 与 packages/domain。

## 从空库启动

在仓库根目录运行命令。使用 Node 24.14 以上的 24 系列或 26、pnpm 12.4.2、PostgreSQL 17 及以上。用独立数据库账号和已创建的空数据库，迁移账号需要建表权限。配置项见 [.env.example](.env.example)。通过进程环境或 Node 的 `--env-file` 注入，启动命令不会自动读取文件。

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/server build
pnpm --filter @arg/server migrate
pnpm --filter @arg/server start
```

开发时可用 `pnpm --filter @arg/server dev`。默认只监听 127.0.0.1 的 4311 端口。Mock 使用 4310。浏览器开发代理转到前者即可切换服务。请求为 JSON，认证头使用 `Authorization: Bearer <token>`。普通请求上限 10 MiB。/imports 允许 24 MiB ZIP 的 Base64 正文及 1 KiB JSON 包装余量，反向代理需同步允许该路径的请求大小。请勿在公开环境启用联调身份。

## 部署交接与请求体限额

契约 0.24.0 沿用迁移 021 至 034（迁移 021–033 依次补充头像、教学策略规范化、OAuth/Agent/分享场景/确认幂等、角色与任务级裁定、任务级提交与通知聚合等表结构；034 关闭公开开放邀请链路：撤销旧版非受限匿名开放邀请但保留已接受成员、分派与提交历史，删除指向旧邀请的 `share_codes` 并移除 `share_codes.invitation`/`open_invitation` 列与待激活索引）。全部为向前附加或就地规范化，历史迁移 001–033 不可改写。`POST /tasks/:task/open-invitation` 已移除，`share-code` 只生成管理者分享入口（二维码或打开小程序分享页的 URL Link，任一可用即可，皆失败 503 并清理场景），定向邀请与任务级私密卡片邀请保持可用；`POST /tasks/:task/private-share`、`POST /tasks/:task/share-code`、`GET /tasks/:task/share` 的 `privateInvitation` 为当前分享能力。MCP 工具扩展至 55 个（新增 `locate_text`；命题批注支持引文定位与歧义拒绝；`record_case_review` 支持原文范围锚点；`GET /items/:item/document` 供管理者只读查看任务文书；提交回执返回 `number`/`created`；分享设置返回头像供小程序卡片使用），协议同时支持 `2026-07-28`（无状态 `server/discover`、必需请求头与 `resultType`/`cacheScope`）及 `2025-11-25`/`2025-06-18` 握手版本，OAuth 授权响应附带 RFC 9207 `iss`；正式定稿通过 `decide_case` 准备并在 ARG 由有权裁定者本人确认后执行。生产设置 NODE_ENV=production，接受与 WECHAT_APP_ID 一致且属主已核验的微信会话；启用正式电脑确认时还需 WECHAT_DEVICE_LOGIN=on，旧会话需要重新登录。部署负责人应沿实际对外路径核对各层网关、反向代理和 Nest 的请求体配置。开发代理将 /api 前缀去掉后转发。同域反向代理还需将 `/.well-known/`、`/oauth/`（含 `/oauth/authorize` 页面、设备登录辅助接口与 `/oauth/consent` 等）和 `/mcp` 原样转发到 Nest，并设置 HTTPS 与 `ARG_PUBLIC_ORIGIN`。本轮仅做本机验证，未变更生产配置。

| 外部 POST 路径（开发代理）  | Nest 收到的路径 |                    JSON 请求体上限 |
| --------------------------- | --------------- | ---------------------------------: |
| /api/imports                | /imports        | 33,555,456 字节（32 MiB 加 1 KiB） |
| /mcp                        | /mcp            |            524,288 字节（512 KiB） |
| /oauth/*                    | /oauth/*        |              65,536 字节（64 KiB） |
| /api/exports 及其余普通接口 | /exports 等     |          10,485,760 字节（10 MiB） |

- 只给导入路径放宽限制。按字节配置时包含 JSON 包装，直接设置 32 MiB 会截断上限处的合法请求。ZIP 本身压缩前、压缩后分别不得超过 24 MiB。导入时把下载响应的 base64 原样放入 zip 字段。
- POST /exports 创建图示包仍走普通限额。客户端按 UTF-8 序列化后的请求体字节数判断是否需要拆批。HTTP 413 可由代理或框架直接返回，优先读 HTTP 状态，不能假定错误体中有 code。不要把传输层拒绝当成已创建的 failed 任务。
- 检查顺序为直连应用、经过实际代理、核对两边响应。用同一个大包验证导入成功且生成独立文书，再把同样大小的请求发到普通接口确认 413。边界验证与[实测字节数](acceptance.md#开发代理与应用限额)可供部署后复测。

## 第二轮 A 线整改（契约 0.20.0 / 迁移 032）

- 角色：仅创建者可设置/取消管理者；普通管理者可邀请、加文书、分配、设置裁定者、调整时间与提交开关、移除普通成员；仅裁定者不可管理；管理者不自动获得裁定权。`GET /tasks` 与 `GET /tasks/{task}/participants` 返回统一 `capabilities` / 角色行字段。任务级裁定者邀请接受与 `POST /tasks/{task}/roles` 语义一致，覆盖已有与未来文书，撤销保留历史。
- 任务级时间/提交：`GET/POST /tasks/{task}/schedule`（`reschedule|close|reopen`，空任务可用）；`deadline:null` 不限期；追加文书继承任务状态；已定稿/已导出文书永不通过重开/改期/批量重开/截止处理重新开放；旧 `/items/{item}/schedule` 兼容。
- 进度/就绪：`packages/domain/progress.ts` 提供共享纯函数；`GET /tasks/{task}/progress` 返回 `reviewReady` 与 `progress`；全员提交而任务开放也可裁定；关闭但切割有效提交不足 2 份不可裁定；已定稿移除标注者仍为成果输出。
- 批量分配：`POST /tasks/{task}/allocations/batch`（`mode:all|balanced`，`preview`；items ≤2000、actors ≤100、新增 ≤20000）返回 `created/planned/skipped/counts/totals`；关闭/定稿跳过、并发与重试幂等；支持 101 份全部分配与 500×20 均衡分配；旧批量接口兼容升级。
- 教学针对性任务：`POST /tasks` 支持 `targeted:true`；拒绝群邀请/开放分享/分享码；新增练习不自动扩张；普通教学任务保持自动分配。
- 分享与最近合作人员：`GET /tasks/{task}/share`、`POST /tasks/{task}/share/stop`、`POST /tasks/{task}/share-code` 的 `rotate`（0.23.0 起移除 `open-invitation`）；`GET /collaborators` 服务端去重/排序/搜索/游标分页/任务排除与权限边界。
- 通知：`noticeModel.ts` 统一聚合与真实发起人；`Notification` 新字段与 `POST /notifications/read-all`；待裁定/临近截止/定稿/时间调整按任务聚合；教学提交不产生科研待裁定；已处理待办 `resolved` 自动消解；旧通知兼容降级。
- 导出：`GET /items/{item}/final` 返回定稿结构与布局供工作台 X6 出图；`GET /exports` 返回导出历史；导出成功状态只标记对应当前定稿的成功导出。
- 独立提交保护：兼任标注者的管理者/裁定者在未完成本人独立提交前，服务端拒绝比对、证据、答案、学情、回放、成绩与批改等内容接口。

## 联调与复现

以下命令限定在本机单独创建的空库 `arg_test`。先设置 PGUSER、PGPASSWORD、PGPORT。测试进程会创建随机 schema 并清理自己的 schema。手工种子只需导入一次，写入所在测试库的默认 schema。种子固定会话一小时后失效。使用一次性测试数据库，演示结束后停服，确认库名和连接地址后再由建库者回收这个测试库。

```powershell
$env:PGHOST='127.0.0.1'
$env:PGDATABASE='arg_test'
$env:ARG_TEST_PG='1'
pnpm check
pnpm --filter @arg/server test
node scripts/server-fixture.mts
pnpm --filter @arg/server start
```

另开终端，在同一账号下模拟手机和电脑。测试身份只存在于本机种子库，服务没有测试登录路由。

```powershell
$base='http://127.0.0.1:4311'
$headers=@{Authorization='Bearer demo-student'}
Invoke-RestMethod "$base/invitations/demo" -Headers $headers
1..2 | ForEach-Object { Invoke-RestMethod "$base/invitations/demo/accept" -Method Post -Headers $headers }
Invoke-RestMethod "$base/assignments" -Headers $headers
$work=Invoke-RestMethod "$base/assignments/a1" -Headers $headers
$receipt=@{operationId='submit7';versionId=$work.document.versionId} | ConvertTo-Json
Invoke-RestMethod "$base/assignments/a1/submissions" -Headers $headers -Method Post -ContentType 'application/json' -Body $receipt
$edit=@{operationId='save8';document=$work.document} | ConvertTo-Json -Depth 40
Invoke-RestMethod "$base/assignments/a1/versions" -Headers $headers -Method Post -ContentType 'application/json; charset=utf-8' -Body $edit
Invoke-RestMethod "$base/operations/submit7" -Headers $headers
```

两次接受返回同一分派。保存后产生新的不透明版本 ID，原回执仍指向 ver-07。超时重发必须携带同一 operationId 和原请求体。改内容沿用标识会收到 OPERATION_CONFLICT。VERSION_CONFLICT 表示基础版本变化，保留本地修改并重新读取。文书库可用 preserveBranch=true 另存旧起点的分支，expectedHead 传分叉起点，服务器不推进当前版本。按当前 head 和所选历史内容再次保存即可从旧版继续。

## 主要调用顺序

- 个人文书通过 POST /documents 创建，GET /documents/{copy} 读取当前版和历史。DELETE /documents/{copy} 软删除本人云端个人文书（迁移 020）：不再列出，读取/保存/复制/导出及作为任务素材不可用，不删除修订、任务副本、分派、提交或裁定引用；重复删除返回 403。POST /uploads 保存私有 PDF、Word 或文本原件。文书正文提取、人工校正由工作台负责。上传的二进制文件本身不会变成可编辑题面。材料归任务所有者所有；仍持有该所有者 upload 委派的代传人也可以读回自己代传的材料。
- POST /tasks 一次发布并锁定规范。materials 的 from 可选 document、library + version、assignment + version 或 item + decision；可选顶层 deadline 与 material.deadline，默认不限。教学任务的每份 material 必须指向已完成标注且通过语法校验的文书，该版本即参考答案，学生副本获得独立的干净文书标识且只含原文、案例信息、理由范围与规范。创建与邀请分离：POST /tasks 创建任务，随后用 /tasks/{task}/invitations 或 /allocations 邀请与分派。再练习由教师确认后重新 POST /tasks，生成独立任务和全新的空白副本。详见[两端交接和样例](../../packages/contracts/README.md)。
- POST /documents/{copy}/copy 传 version，可带 title、includeAnnotations（默认 true）与取消标注时的新 notation。带标注复制重新映射命题、关系和布局的内部引用；取消复制仅保留原文与案例信息。复制记录来源 {copy, version}，不继承任务引用、提交或答案关联。POST /me/profile 更新显示名与头像（PNG/JPEG/WebP，解码不超过 256 KiB）；GET /history-members 返回当前账号有权查看任务中的历史成员，按任务分组并跨任务去重。
- GET /tasks/{task}/progress 获取逐文书 epoch。POST /items/{item}/schedule 调整或关闭提交。裁定者从自身分派的 /comparison 取得有效提交与当前定稿，保存裁定副本后，以 epoch、targets、expectedFinal、version、reason 提交 /decisions。`targets` 必须与 `/comparison` 返回的全部当前 `rows` 一致；阶段、version、current 或提交集合变化时返回 409，刷新后重新确认。工作流的切割统一仅带入边界，原稿可查。要素、关系与图示的复核意见由 /reviews 分类记录。
- 教学在创建时 teaching 只保留 feedback（submitted 默认、live、manual）与 record。发布时固定所选已标注版本文书作为参考，不另设题面/答案选择或批改方式。学生提交后以确定性规则生成比对，/feedback 仅在实时模式或提交后/教师手动发布后返回答案与完整差异，结果含分项匹配率、计数、样本量、依据与临时假设（空分母返回 null 表示暂无可比项，不合成总分或排名）。/items/{item}/policy 修改设置，/answer 可主动更换参考版本，/grade 显式重批或写人工复核，/release 仅在 manual 模式手动公开；设置变化不自动重批。提交关闭后非教学最终标注阶段若至少两名不同有效标注者全部一致且通过校验，服务端自动形成“完全一致 · 自动入库”裁定并记系统执行者；切割、教学、差异或单份保持人工。 /events 采集过程（含 Agent 编辑批次），/items/{item}/replay/{copy} 提供事件、缺号及版本。/tasks/{task}/learning 提供班级与个人明细，客户端可按 metadata 筛选。
- POST /exports 固定 entries 和 format，POST /exports/{job}/build 生成，GET /exports/{job} 返回状态，POST /exports/{job}/download 再鉴权并登记。当前为显式两步生成，进度为 0 或 100。单 JSON 用于结构交换。批量 ZIP 需要受控 GUIDE_DIR 下的版本号.json 和版本号.docx，前者须与 notation 一致，后者由负责人提供获准原件。包中含清单、逐份 JSON、Excel 和版本指南。工作台可按[图示装配约定](../../packages/contracts/README.md#工作台图示随-zip-导出)将渲染好的 PNG 随对应文书装入 ZIP。POST /imports 接受 document 或 zip 的 Base64，创建独立文书；ZIP 根目录的 `manifest.json` 作为本地导出元数据忽略，其余 `.json` 都必须能解析为有效文书，否则整包拒绝。

## 委派和教学核对

- 迁移 029 后，任务可用空 materials 创建。GET/POST /tasks/{task}/managers 查询和调整管理者，POST /tasks/{task}/roles 调整成员分派（`duty: reviewer` 不带 `item` 覆盖当前及后续文书），POST /tasks/{task}/annotators 批量追加标注人员并跳过已关闭文书。新增 POST /tasks/{task}/allocations/balanced 均衡分配（保留既有分工、确定性算法、事务与重复请求安全、返回 created/skipped/counts）。教学任务接受任务级学生邀请或追加练习时自动分派在册学生，指定文书邀请仅分派指定对象，管理者与裁定者不自动获得学生作业。
- 文书级审核就绪：任务级提交关闭/截止或该文书当前阶段全部在册标注者已提交时，GET /assignments/{id}/comparison 返回 ready=true；裁定者可据此确认统一切割（至少两份有效提交）或定稿，无需结束整个任务。确认定稿关闭该文书提交。GET /tasks/{task}/progress 返回 metadata、effectiveSubmitted、exported、lesson（教学），Assignment 返回 workflow/finalized/reviewReady 及分配/提交/导出计数。
- /items/{item}/revoke 撤某人的该篇分派，/tasks/{task}/participants/{actor}/revoke 撤整项参与。旧链接不能恢复已撤权限。/invitations/{id}/revoke 只撤邀请入口。受邀人可调用 POST /invitations/{id}/decline 拒绝待处理邀请（迁移 019）：重复拒绝幂等，不授予任务权限，不影响其他接收人；已接受返回 409，过期/撤销/归档返回 410，非目标账号 403；重新邀请会创建新邀请并正常通知。
- 名单导入与核对接口（`/rosters`、`GET /tasks/{task}/rosters/{roster}`）已移除；迁移 033 删除 `rosters` 表。历史迁移 007 保留用于追溯。
- 任务分享默认私密卡片：`POST /tasks/:task/private-share` 创建/复用任务级受限邀请，`POST /invitations/:id/private-activity` 签发微信私密活动；`GET /tasks/:task/share` 返回 `privateInvitation`，`POST /tasks/:task/share/stop` 撤销未接受邀请。私密活动签发依赖 `WECHAT_APP_ID`、`WECHAT_SESSION_WRAP_KEY`、可用微信 access token 与 `wechat_issuer` 记录；缺失时返回 503，不降级为公开邀请。任务重命名使用 `POST /tasks/:task/rename`。
- `POST /documents/{copy}/rename` 重命名个人云端文书（仅更新 head 标题元数据）；`GET /items/{item}/submissions/{submission}` 供任务教师只读学生提交，遵守独立提交限制。
- DD-030 候选 POST /learning/comparison 传 actor 与 tasks，逐任务复核教师权限，任一不符则整次拒绝。participating、submission、hasRecording 区分当前参与、已提交和有回放事件。按文书返回明细，不按姓名合并。

## 身份与外部服务

- **仅微信登录**。配置 WECHAT_APP_ID、WECHAT_APP_SECRET 后，POST /sessions/wechat 用临时代码在服务端换取微信身份。核验成功后自动建立或复用内部标识，无独立注册、密码、管理员预绑定或按昵称合并。仅支持一个已核验的微信应用来源，来源冲突时停止创建用户。
- **电脑端小程序扫码确认**（负责人已确认路线，不使用网站应用 OAuth 或 UnionID）。默认关闭；`WECHAT_DEVICE_LOGIN=on` 正式启用，`isolated` 仅限本机 arg_test 联调。POST /sessions/device 调用微信 `getwxacodeunlimit` 生成打开 `pages/device-login/index` 的小程序码（scene 为一次性 32 位 requestId，数据 URL 随响应返回）；需同时配置上述 AppID/Secret 与微信令牌（`WECHAT_TOKEN_AUTO=on` 或 `WECHAT_ACCESS_TOKEN`）。小程序须已通过微信认证且目标版本存在该页面，平台拒绝（如 85412 个人未认证、41030 页面不存在）时返回 503 且不创建登录请求，不回退普通二维码。体验版/开发版可设 `WECHAT_DEVICE_CODE_ENV=trial|develop`（默认 release）。生产会话识别只接受与当前 WECHAT_APP_ID 已核验用户绑定的 `wechat` 或 `device` 渠道；确认人的微信会话也必须属于同一应用并有效。关闭开关后既有 device 会话返回 401。
- 服务端设置 WECHAT_TOKEN_AUTO=on 后，私密分享与订阅消息共用进程内令牌。使用 WECHAT_APP_ID 和 WECHAT_APP_SECRET 调用 stable_token 普通模式，忽略手工令牌。启动时获取，每 30 秒检查，在过期前约 4 分钟续期，短有效期取半程。失败时保留仍有效的旧值，30 秒后重试。日志只记结果和有效秒数。关闭自动模式后仍可使用 WECHAT_ACCESS_TOKEN。修改配置需重启，正常续期无需重启。
- 配置微信令牌、WECHAT_TEMPLATE_ID 和 WECHAT_TEMPLATE_FIELD=thing1。仅向主动登记当前副本和 epoch 的用户发送模板 28327 截止提醒。按公共契约核验四字段和落地页，邀请和进度等仍走站内。不要写入原文、答案或对话。
- 服务端不内置任何模型、对话或智能批改。远程能力只通过 `/mcp` 提供，并复用现有微信身份与授权。配置 `ARG_PUBLIC_ORIGIN`（同域 HTTPS 源，用于资源/受众与 OAuth 元数据）、可选 `ARG_ALLOWED_ORIGINS`（逗号分隔的额外浏览器来源），以及 `ARG_MCP_RATE_LIMIT`、`ARG_MCP_RATE_WINDOW_MS`、`ARG_MCP_BATCH_LIMIT`。小程序码与分享链接复用现有微信令牌配置，分享页场景由 `POST /tasks/{task}/share-code` 生成，`GET /shares/{scene}` 仅任务管理者可解析。

受限邀请首次接受必须经过服务端资格核验。未接入资格服务时返回 503，核验失败返回 403，核验期间撤销邀请返回 410，原会话已退出返回 401。不得改发普通邀请或按客户端声明放行。已接受者按原邀请与当前身份恢复。GET /subscriptions 仅读取本地偏好，不核发微信授权。

### 微信私密邀请验收

[契约 0.7.0 的请求、响应与失败处理](../../packages/contracts/README.md#070-小程序私密邀请与订阅)适用于同一个已核验的小程序。按[设计选型](../../docs/design/sdd/miniprogram-options.md)先做候选方案，默认关闭。启用前在服务端提供上述微信登录配置、同应用的微信令牌 及独立的 WECHAT_SESSION_WRAP_KEY。后者为 32 字节随机值的标准 Base64 编码，由部署侧妥善保管，各实例一致，不得下发给客户端。

- 迁移 015 增加可空会话密钥列和邀请活动表。启用后需重新微信登录才能首次接受受限邀请。对已有会话或更换保护密钥后的旧会话，重新登录并重新取凭据。普通邀请和已接受分派不依赖密钥。服务端仅保存绑定本会话的加密值，退出即删除会话，过期后定时清除密钥。
- 任务所有者和当前代理人可申请活动。平台请求在事务外执行，返回时再检查原会话和当前管理权限、邀请、截止状态。活动已过期时由分享端重新申请并分享。接收端须在同一登录会话中取凭据，解密结果必须有匹配的 watermark.appid 和 activityId。格式不符时拒绝，待真机确认，不能改信客户端声明。
- 隔离 arg_test 数据库按测试章节设置后执行 `pnpm exec vitest run tests/server.test.ts -t "private messages|restricted|WeChat"`。本机使用真实 Nest 和 PostgreSQL，微信请求由测试替身处理。覆盖跨邀请、跨会话、错误应用、过期与并发重取、撤回、退出、重试及通知配置缺失。
- 主线 324b264 的小程序通过 `proof` 发送两字段 JSON 字符串。执行 `pnpm exec vitest run tests/server.test.ts -t "miniprogram|slow WeChat"`，用真实小程序服务层、Nest 和 PostgreSQL 验证首次接受响应丢失后重查、拒绝订阅及通知失权。测试替代微信回调和网络入口，不包含真机界面。服务层使用的公开模板 ID 需与后端配置一致。
- 每次尝试发送前，后台核对订阅与通知可见性，预约下一次重试时间后释放数据库连接。微信发送过程中仍可标记已读。进程中断后，其他实例可在五分钟窗口过后重试，迟到结果不能覆盖新一轮。连续五次记录失败后停止发送，站内通知仍按权限可见。若平台已接收但服务未记录结果，重试可能重复提醒，不会重复分派。
- 正式联调须先核实小程序主体、接口权限、凭据、模板与 HTTPS 域名。用两个微信账号检查单聊、群内外、验证前后退群、只复制路径、重复接受、拒绝订阅、收到旧通知后失权。核对活动 API 和解密字段、有效期、模板文本以及落地页能否重查。不承诺只认首个群或微信消息一定送达。

## 两端共用场景

使用上方本机测试库配置与一个全新空库。以下脚本包含基础种子，替代单独的 server-fixture.mts 步骤。只执行一次。它在本机随机端口短暂启动 Nest，经真实 API 完成邀请、批派、提交、裁定意见和教师查询。退出后启动同库的常规服务，使用输出中本次生成的 ID。

```powershell
node scripts/client-scenarios.mts
pnpm --filter @arg/server start
```

开发代理指向 http://127.0.0.1:4311。身份名只用作本地 Bearer 令牌。Mock 端口 4310 独立。[请求与响应记录](../../packages/contracts/examples/clients.json)含教师和裁定者私有视图，仅供本地测试。

| 身份              | 路径与预期                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| demo-student      | GET /invitations/demo 对应 a1，group 已接受但未分派，multi 有两份。重复 POST 原路径加 /accept 不增加分派。GET /tasks 有三个同名任务，按 id 对照 GET /assignments。 |
| demo-student      | POST /invitations/closed/accept 返回 409，expired 返回 410，restricted 未接资格服务时返回 503。GET /invitations 在脚本结束时为空，pending 记录截取于首次接受之前。 |
| other             | 同一 multi 邀请仍待本人接受，不能访问 demo-student 的副本。按 workflow 取自己的反馈，不能读取 reviewer 的证据。                                                    |
| reviewer、teacher | 分别按 source 路径取被引用的提交，按 learning 请求筛选 other 的练习。换成 other 调用教师查询返回 403。                                                             |

真实服务从等待开始由教师批派，Mock 的 multi 直接演示选择。微信平台登录仅走 /sessions/wechat，测试身份不通过此接口签发。

### 单独补一条首页待接受邀请

在执行过基础种子或共用场景的隔离 arg_test 库中，沿用同一数据库环境。测试会话有效期一小时。以下命令不重置已有接受记录，可与已启动的本机 Nest 服务共用数据库。每次新建一个单独任务，定向邀请 demo-student，打印 entry、preview 和可选的撤销请求，随后退出。

```powershell
node scripts/client-scenarios.mts --pending
node scripts/client-scenarios.mts --restricted
```

- 普通与受限是两份不同任务。受限邀请未接资格服务时首次接受应返回 503 并保持待接受，不能改发普通链接代替核验。重复执行会留下多条同名邀请，按 entry.id 区分。
- 在小程序首页以 demo-student 查看 GET /invitations。保持列表页面不刷新，另用 teacher 向输出的 revoke.path 发送 POST，请求体为 `{}`。再点旧入口，预览与接受均应返回 410。刷新列表后只移除该邀请。重新运行 --pending 可继续测试，原 demo 和 a1 不变。
- 换成 other 后列表里不应显示 demo-student 的邀请。订阅设置重进时重新读 GET /subscriptions，不能沿用上一个身份的偏好。

## 远程 MCP（`/mcp`）

- 同源 HTTPS `/mcp` 使用 Streamable HTTP；`GET /.well-known/oauth-protected-resource` 与 `GET /.well-known/oauth-authorization-server` 发布受保护资源与 OAuth 2.1 元数据。`POST /oauth/register` 动态识别客户端（公开客户端 + PKCE S256，回调精确校验，仅允许 HTTPS、回环 HTTP 或非危险私有 scheme）。`GET /oauth/authorize` 展示应用与申请权限，沿用微信扫码电脑登录确认身份，用户在 `POST /oauth/consent` 明确同意或拒绝；`POST /oauth/token` 签发访问令牌（1 小时）与刷新令牌（30 天，轮换并使旧刷新失效）；`POST /oauth/revoke` 或 ARG“我的 → 已连接的应用”撤销后立即拒绝访问与刷新。授权码仅短时有效且一次性使用；令牌不在 URL 或日志中出现。
- 工具按授权 scope 过滤（`arg:read` / `arg:write`）：读取账号获准的文书与版本、规范、诊断、导出、任务与进度、规则批改与学情；写入提供文书命题/嵌套关系/布局的预览（绑定对象、基础版本与操作标识）、整批原子应用（一次修订、可追溯、工作台历史可见并可一次撤销，冲突不覆盖）及任务创建、课程设置、规则批改、针对性练习。删除文书、发送邀请与发布反馈必须先在 ARG“通知 → 待确认的操作”中确认具体内容；内容变化或确认过期会要求重新确认，工具参数中的确认标志不构成授权。不提供人工定稿工具。
- 客户端接入：在支持 Streamable HTTP 与 OAuth 2.1 的 MCP 客户端中只填写 `https://<域名>/mcp`；客户端会读取受保护资源元数据并引导浏览器扫码授权，无需安装本地服务、CLI 或配置密钥。协议与安全边界由 `tests/mcp.test.ts` 用真实 HTTP、Nest 与 PostgreSQL 验证；未对所有第三方客户端逐一实测，不声称未经测试的兼容性。
- 工具覆盖（共 55 个；新增 `locate_text`）：账户与规范（get_account、list_notations）、文书（list_documents 支持 query/limit/offset 搜索分页、get_document、list_document_versions、diagnose_document、create_document、copy_document、rename_document、delete_document、export_document、download_export、preview/apply_document_edits 支持命题/关系/元数据/原文修订与批量操作、undo_edit_batch、list_edit_batches）、科研任务（list_tasks、get_task_progress、get_task_schedule、create_task、invite_participants、add_task_document、allocate_documents、remove_participant、change_task_schedule、set_task_role、set_task_manager、get_comparison、get_assignment_workflow、get_assignment_final、get_case_final、get_review_source、record_case_review、decide_case、submit_assignment、list_history_members、list_exports、export_case_result）、教学（list_learning、get_grade_history、get_lesson_answer、replace_lesson_answer、get_replay、get_lesson_feedback、configure_lesson、release_feedback、grade_submission、create_targeted_exercise）、通知与邀请（list_notifications、mark_notifications_read、list_pending_invitations、respond_invitation、get_confirmation_status）；`rename_task`（管理者重命名任务）。完整矩阵见 `docs/design/mcp-capability-matrix.md`。敏感发布/邀请/删除/批改/角色调整/定稿/移除成员/更换参考答案在工具注解中标记危险提示并复用正式服务端权限判断；创建任务、邀请、删除、发布、批改、定稿等在 ARG 内明确确认后由正式服务执行，智能体通过 get_confirmation_status 查询结果。

## 数据归属和恢复

身份与资料维护 people、sessions、wechat_issuer、device_logins；OAuth/MCP 维护 oauth_clients、oauth_grants、oauth_codes、oauth_tokens、agent_previews、agent_batches、agent_confirmations、agent_operations。文书维护 library、library_writes、revisions、notations、notation_versions、uploads。协作维护 tasks、cases、invitations、private_activities、acceptances、allocations、delegations、assignments、submissions、operations、decisions、reviews、share_codes。教学维护 lessons、lesson_policy_history、grades、events。通知与交换维护 notices、subscriptions、exports、downloads。跨模块 SQL 读写清单见 [边界测试](../../tests/server-boundaries.test.ts)。SQL 静态检查仅覆盖当前查询写法，仍须在评审时检查权限和参数绑定。

从契约 0.4.0 升级时，先备份，再用上面的 migrate 命令顺序执行 011 至 014，随后启动新服务。011 通过 student_progress 统一当前阶段统计，012 从旧意见首份目标提交回填阶段，增加要素定位和争议解决引用，013 单独保存给作者的反馈。014 为 exports 增加可空的 failure_code，已有 013 库也须先迁移再启动。旧意见默认 comment，未指定反馈的记录仅供裁定者查阅。升级前若发现 reviews.targets 为空或首项无对应提交，先查明历史数据来源，避免擅自补造证据。客户端见[契约与样例](../../packages/contracts/README.md)。

009 增加按实时权限过滤的通知视图与索引，010 给每条教学答案分配独立的并发引用。教师先 GET /items/{item}/answer，再用返回的 answerRef 作为替换时的 expected。旧批改保留快照，不补造历史引用。

006 至 008 从 005 升级，保留旧作者和引用。旧共享资料的 legacy_collection 仅用于离线溯源，个人接口不返回。原任务负责人已失权时封存任务，原参与者已失权时停用其分派。核对历史规范冲突、归属和身份来源再决定后续处置，不自动转为个人所有。迁移按文件名排序，事务内串行并校验历史文件摘要。加新迁移，避免改写旧文件。升级前备份，恢复到另一空库核对，原库留存到验证完成。以下为同一 PostgreSQL 实例下使用客户端工具的参考操作，备份文件需置于受控目录。

```sh
pg_dump -Fc -f arg.dump arg
createdb arg_restore
pg_restore --exit-on-error --no-owner -d arg_restore arg.dump
```

恢复后检查 migrations、revisions、submissions、decisions 的引用，切到隔离端口，核对回执及当前 head，确认旧请求重放不会重复提交。正式切换前按策略作废旧会话并隔离外部通知。前期演练使用停库后的数据目录副本。第二阶段另用 pg_dump 和 pg_restore 完成了隔离实例逻辑恢复，见[复验记录](phase-two.md#数据库复验)。

## 跨事务操作

微信小程序码/分享链接与导出打包用 [OutsideTransaction](src/http.ts) 分开读取、计算和交付。耗时操作期间释放数据库连接。[请求入口](src/app.ts) 在新事务重新核验原会话与身份，[分享入口](src/invitations.ts)、[教学](src/teaching.ts) 和[导出](src/exchange.ts) 各自复核授权及操作所需的版本或策略。权限失效时丢弃结果，冲突时重新读取依据再决定是否重试。已发出的外部请求无法撤回，因此仍须在首次调用前核准数据范围。

## 契约维护

修改路由、Zod 请求定义和 src/contracts.ts 响应映射后，在根目录运行以下命令。全部路由从服务端生成，客户端只依赖公共类型。

```sh
pnpm --filter @arg/server contracts
pnpm exec prettier --write packages/contracts/openapi.json
pnpm contracts:generate
pnpm check
```
