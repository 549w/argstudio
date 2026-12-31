# 手机接受邀请，电脑继续标注

**契约 0.24.0**　迁移至 034。补充教师/管理者只读任务文书（`GET /items/{item}/document`）、评审批注原文范围锚点（`quote`/`start`/`end`/`occurrence`，重复文段歧义时拒绝猜测）、提交回执次数与时间（`number`/`created`）、任务分享邀请人与创建者头像（`creatorAvatar`/`inviterAvatar`）；MCP 新增 `locate_text` 与引文式命题编辑。原 0.23.0：关闭公开开放邀请生成链路，保留私密卡片、定向邀请与管理者分享链接：

- **分享**：移除 `POST /tasks/{task}/open-invitation` 与 `POST /tasks/{task}/share-code` 的 `open` 参数；`POST /tasks/{task}/share-code` 仅生成管理者分享入口（`{task, scene, qrImage, link, expiresAt}`，`link` 为打开小程序分享页的 URL Link，使用与小程序码一致的 `env_version` 与 7 天有效期；二维码或链接任一可用即可，二者皆失败返回 503 并清理 scene。Web/桌面弹窗同时展示可用的小程序码与可复制的“复制分享入口链接”（仅管理者本人打开分享页，不是加入凭证），不恢复公开加入链接）。`GET /tasks/{task}/share` 移除 `openInvitation` 字段，仅保留 `privateInvitation` 与 `shareActive`；`GET /shares/{scene}` 移除 `invitation` 字段。针对性教学任务调用分享码/私密分享返回 403。
- **邀请资格**：`POST /tasks/{task}/invitations`/`POST /tasks` 目标的 `actor` 对普通（非受限）邀请必填；仅任务级 `restricted: true` 的标注者私密卡片入口可省略 `actor`（由 `POST /tasks/{task}/private-share` 创建）。旧版非受限匿名邀请在预览/接受时返回 410。
- **迁移 034**：撤销既有非受限匿名开放邀请（不改动已接受成员、分派、提交与历史），删除指向旧邀请的分享场景并移除 `share_codes.invitation`/`open_invitation` 列与待激活开放邀请索引。
- **远程 MCP（非 OpenAPI 路由）**：工具总数 55（新增 `locate_text` 只读引文定位；`preview_document_edits` 命题/标签支持 `text` 与 `occurrence`；`record_case_review` 支持元素或原文范围锚点；多匹配明确报错不猜测），补齐 `get_assignment_workflow`、`get_assignment_final`、`get_case_final`、`get_review_source`、`list_exports`、`export_case_result`、`allocate_documents`、`remove_participant`、`get_lesson_answer`、`replace_lesson_answer`、`decide_case`；`decide_case` 以 `confirmation_required` 交由有权裁定者在 ARG 确认后执行并支持幂等查询。协议同时支持 `2026-07-28`（无状态 `server/discover`、必需请求头与 `resultType`/`cacheScope`）与 `2025-11-25` 及更早握手版本，OAuth 授权响应新增 RFC 9207 `iss`。

**契约 0.22.0**　迁移至 033。在 0.21.0 基础上补充分享默认私密卡片、任务重命名与 MCP 工具扩展：

- **私密分享**：新增 `POST /tasks/{task}/private-share`（`rotate?`，管理者为任务创建/复用任务级受限邀请，针对性任务 403、关闭任务 409）；`GET /tasks/{task}/share` 新增 `privateInvitation: {id, expiresAt} | null`，`shareActive` 表示存在有效开放或私密邀请；`POST /tasks/{task}/share/stop` 同时撤销未接受的任务级分享邀请。私密活动仍由 `POST /invitations/{id}/private-activity` 签发，接收侧必须从原私密卡片进入并通过服务端核验。
- **任务重命名**：新增 `POST /tasks/{task}/rename`（`{title}`，管理者可用，返回 `{ok, title}`），仅修改任务标题。
- **MCP**：工具总数 43，新增 `rename_task`（`arg:write`，复用任务重命名权限）；此前补充的 `get_comparison`、`get_replay`、`get_lesson_feedback`、`list_notifications`、`list_pending_invitations`、`get_task_schedule`、`rename_document`、`submit_assignment`、`respond_invitation`、`mark_notifications_read`、`add_task_document`、`change_task_schedule`、`set_task_role`、`set_task_manager`、`record_case_review` 等工具能力矩阵见 [MCP 能力覆盖矩阵](../../docs/design/mcp-capability-matrix.md)。

**契约 0.21.0**　迁移至 033。交付前集中整改：

- **移除名单导入**：删除 `/rosters`、`GET /tasks/{task}/rosters/{roster}` 与 `RosterEntry` 等专用 Schema；迁移 `033.sql` 删除 `rosters` 表，历史迁移与业务数据保留。
- **有效职责**：`AcceptedParticipant.role` 为当前主要有效职责（`manager|reviewer|annotator|null`，无有效职责的普通参与者为 `null`），客户端以 `roles` 与布尔字段展示。
- **分享卡片**：`GET /tasks/{task}/share` 新增 `teaching`、`inviter`；`GET /shares/{scene}` 新增 `teaching`，用于小程序动态分享封面展示任务类型与邀请人。
- **文书重命名与教师阅读**：新增 `POST /documents/{copy}/rename`（仅修改当前 head 标题元数据，不改内容与版本号）与 `GET /items/{item}/submissions/{submission}`（任务教师读取学生提交，遵循独立提交保护）。
- **交互配套**：工作台概览、粘贴原文/自动提取、一键复制命名、任务直接创建并进入详情、邀请弹窗简化、通知按目标导航与 MCP 接入向导均复用既有契约，无其他新增写接口。

**契约 0.20.0**　迁移至 032。本轮整改角色权限、任务级截止与提交、统一进度/就绪、批量分配、教学针对性边界、通知聚合、分享控制、最近合作人员与导出定稿数据（详细规则与分节说明以 `docs/design/design-baseline.md` v0.68 与本文件下方“0.20.0”为准）：

- **角色与能力**：仅创建者可设置/取消管理者；`GET /tasks` 新增 `targeted/deadline/submissionClosed/expired/capabilities`；`GET /tasks/{task}/participants` 每行新增 `manager/creator/reviewer/annotator/roles/canToggleManager/canToggleReviewer/canRemove`；任务级裁定者邀请接受与 `POST /tasks/{task}/roles` 任务级授予语义一致，覆盖已有与后续文书；支持撤销并保留历史决定与成果。`POST /tasks/{task}/managers` 仅创建者可用。
- **任务级时间与提交**：新增 `GET/POST /tasks/{task}/schedule`（`reschedule|close|reopen`，`deadline: null` 表示不限期，任务级 `epoch` 并发校验），空任务可用；追加文书继承任务截止时间与任务级状态；已定稿及已导出文书不可通过普通重开/改期/批量重开/截止处理重新开放；已结束任务可追加文书与任务级裁定者邀请；旧 `/items/{item}/schedule` 保留兼容并遵循相同规则。
- **统一进度与就绪**：`GET /tasks/{task}/progress` 每行新增 `reviewReady` 与 `progress { phase, detail, detailLabel, statusText, steps, activeStep }`；共享纯函数位于 `@arg/domain`。全员提交但任务开放时可显示待统一切割/待定稿；关闭但有效切割不足 2 份不得显示可统一切割；已定稿后移除标注者仍为成果输出；`submitted` 与 `effectiveSubmitted` 同义（当前阶段不同活跃标注者的有效提交人数）。
- **批量分配**：新增 `POST /tasks/{task}/allocations/batch`（`mode: all|balanced`，`preview`，`items` 1–2000，`actors` 1–100，单次预计新增 ≤20000），返回 `{mode, preview, created, planned, skipped:[{item,reason}], counts, totals}`；事务与任务/文书锁、重复幂等、多管理者串行、保留既有分工与历史、关闭/定稿跳过；旧 `/annotators`、`/allocations/balanced`、`/allocations` 兼容升级。
- **教学与针对性练习**：`POST /tasks` 新增 `targeted?: boolean`；针对性教学任务只允许指定账号邀请，拒绝群邀请/开放分享/分享码，不接受新学生加入或新练习自动扩张；普通教学任务保持任务级学生默认分配与后续新增分配（排除管理者/裁定者）。
- **分享与邀请**：新增 `GET /tasks/{task}/share`、`POST /tasks/{task}/share/stop`；`POST /tasks/{task}/open-invitation` 与 `POST /tasks/{task}/share-code` 支持可选 `rotate` 重新生成分享入口；`GET /shares/{scene}` 新增 `creator/inviter/deadline/closed/targeted`；`GET /invitations/{id}` 等 `Invitation` 新增 `item: string|null`；扫码与预览不隐式加入，停止分享不撤销已接受成员；界面不再维护逐条有效邀请列表。
- **最近合作人员**：新增 `GET /collaborators?q=&limit=&cursor=&task=`，按稳定账号去重、最近实际合作时间倒序、默认 20 最多 50、服务端搜索与不透明游标分页、可排除当前任务参与者；只返回与请求者共享可访问任务的人员，不形成全站目录。
- **通知重构**：`Notification` 新增 `taskTitle/count/initiator{id,displayName,avatar}|null/deadline/resolved/updatedAt/target{type,id}`；新增 `POST /notifications/read-all`。服务端在真实触发逻辑中聚合与去重：定向邀请通知被邀请人；普通加入不通知创建者；分配按批次合并；科研待裁定仅在变为可裁定时产生并按任务聚合、处理/失效后 `resolved`；统一切割后通知续标者；反馈/意见、截止调整/关闭/重开按任务聚合显示真实操作者；定稿按任务合并；教学提交不产生科研待裁定，教学反馈开放通知学生，教师不被逐份作业刷屏；排除本人操作通知；历史通知缺失发起人时 `initiator:null` 诚实降级。
- **导出与定稿**：新增 `GET /items/{item}/final`（有权管理者/裁定者/活跃分派者读取当前定稿结构与布局）与 `GET /exports`（本人导出历史与下载记录）；导出成功状态仅标记实际成功且对应当前定稿的导出，导入旧导出不改变新定稿状态；图示 PNG 由工作台复用 X6 渲染后通过 ZIP `diagram` 字段提交，后端不建立第二套图形模型。
- **迁移 032**：`tasks.submission_closed/schedule_epoch/created_at/targeted`、通知聚合列 `initiator/count/group_key/updated/data/resolved_at`、重建 `visible_notices` 支持聚合与参与者可见性、旧 `due` 唯一索引替换为 `(actor,group_key)` 唯一索引；历史任务/通知按诚实降级兼容。迁移 001–031 不改写。
- **独立提交保护**：管理者或裁定者兼任标注者且当前阶段未完成本人独立提交时，比对、原始证据、评审、裁定、答案、学情、回放、成绩历史与教师批改等内容路径均由服务端拒绝（403），提交后或关闭后恢复。

**契约 0.19.0**　迁移至 031。补齐角色、分配、进度、裁定就绪与教学默认分配的共享语义：

- **任务进度与文书进度**：`GET /tasks/{task}/progress` 每行新增 `metadata`（任务快照中的案例属性）、`effectiveSubmitted`、`exported`（当前定稿已有完成导出）与 `lesson`（教学任务的反馈时机、是否发布、已批改学生数）。`Assignment` 新增 `workflow`、`finalized`、`reviewReady`、`assignedCount`、`submittedCount`、`effectiveSubmittedCount`、`exported`。
- **审核就绪与定稿**：`GET /assignments/{id}/comparison` 新增 `ready`、`assigned`、`submitted`；文书当前阶段全部在册标注者已提交或任务级提交关闭时 `ready` 为真，裁定者可确认统一切割/定稿（统一切割仍要求至少两份有效提交）。确认定稿使该文书提交关闭；统一切割进入结构化标注并重置该文书提交状态。完全一致自动入库仍在任务级关闭/截止时触发。`POST /exports` 使用 `{item}` 来源构建完成后记录 `cases.exported_final`（迁移 031），供进度判断“已导出”。
- **分配**：新增 `POST /tasks/{task}/allocations/balanced`，请求 `{actors, items, perItem}`，返回 `{created, skipped, counts}`；保留已有分工按目标人数补足、确定性均衡、原子事务与重复请求安全；关闭或已定稿文书跳过并在 `skipped` 返回。`POST /tasks/{task}/annotators` 跳过已关闭文书。`POST /tasks` 的 `materials` 可省略或为空数组。
- **教学默认分配**：教学任务接受任务级（`item` 为空）学生邀请时自动分派该任务现有练习；后续追加练习自动分派给任务级在册学生（排除管理者与裁定者）；指定文书的邀请只分派该文书。默认分派只建任务工作分派，不复制个人文书库。
- 角色统一为管理者、标注者、裁定者；`/tasks/{task}/managers`、`/tasks/{task}/roles` 按任务级授予/撤销，裁定权限覆盖现有及后续文书。`POST /tasks/{task}/roles` 对已关闭文书也允许授予裁定者。
- 迁移 029–031：统一角色与管理/裁定授权表、教学旧学生角色归一化、`lesson_defaults`/`creator_reviews`、`task_managers`/`task_reviewers` 与视图 `visible_notices`/`student_progress`、`cases.exported_final`。历史迁移不可改写。

**契约 0.18.0**　任务列表返回 creatorAvatar，比对返回提交者 display。POST `/tasks/{task}/annotators` 以 actors 和 items 批量追加标注分配，整批校验、原子写入。

**契约 0.17.0**　迁移至 030。成员与管理员返回头像和任务裁定权限。省略 `item` 的 reviewer 分派覆盖当前和后续文书。提交关闭、重开按任务执行，文书标识和 epoch 用于并发校验。

**契约 0.16.0**　迁移至 029。任务允许 `materials: []`，`creatorReviews` 控制创建者兼任裁定。使用 `/tasks/{task}/managers` 管理共同管理者，`/tasks/{task}/roles` 调整分派。微信登录的 `needsProfile` 提示补充资料。

**契约 0.15.0**　迁移至 028。任务统一设置截止时间，素材不能指定日期。通过任一开放文书改期时，服务端在同一事务更新全部文书并使旧轮次失效。

- **分享与邀请**：`POST /tasks/{task}/share-code` 默认仅生成创建者扫码入口，不再自动创建开放邀请；只有显式 `{"open":true}`（例如用户点击复制邀请链接）才创建或复用普通开放邀请并返回接收链接。新增 `POST /tasks/{task}/open-invitation` 供创建者在小程序分享准备页主动开放分享。`GET /shares/{scene}` 的 `invitation` 可为空。生成小程序码或链接任一成功即可返回可用结果；新建的开放邀请在链接生成失败、任务关闭、权限失效或两者皆失败时撤销或回滚，不扩大参与资格。
- **教学过程记录**：`POST /assignments/{id}/events` 响应新增 `discarded`，服务端按版本创建时的可信策略历史判断，丢弃关闭记录期间或引用无效版本的旧事件，不再信任客户端事件时间；`GET /items/{item}/replay/{copy}` 新增 `paused` 关闭记录时段列表，并只返回合法记录的事件及关联版本。
- **远程 MCP**：OAuth 令牌按当前 `oauth_grants.scope` 与令牌范围的交集即时生效；刷新令牌只能缩小不能放大；授权范围缩小时相关待确认操作与未使用预览失效；敏感操作执行时重新校验当前审批用户、OAuth 客户端/grant/scope、资源权限与确认内容。`create_document` 与 `copy_document`（新增必填 `operationId`）的业务操作幂等身份绑定账号、OAuth 客户端与 grant，不同应用或重新授权后互不冲突。其余既有 OAuth 2.1、PKCE S256、动态注册与 Streamable HTTP 行为不变。

**契约 0.13.0**　对应设计基线 v0.63 与 SDD v0.2.7，需迁移 021–025。变更摘要：

- **账号资料**：`GET /me`、`POST /me/profile` 返回 `{id, displayName, avatar}`（`avatar` 为可空 `data:image/(png|jpeg|webp);base64,...`，服务端校验类型、真实字节与 256 KiB 上限）；小程序与工作台共用该接口。新增 `GET /history-members`（按当前账号可见任务分组并跨任务去重的历史成员）、`GET /me/connections`、`POST /me/connections/{id}/revoke`、`GET /me/confirmations`、`POST /me/confirmations/{id}`（`{decision:"approve"|"deny"}`）。
- **文书复制**：`POST /documents/{copy}/copy` 新增可选 `title`、`includeAnnotations`（默认 `true`）与取消标注时的 `notation`；带标注复制重新映射内部引用，取消复制只保留原文与案例信息。
- **任务与教学**：`POST /tasks` 支持可选 `deadline`；教学任务的 `teaching` 仅保留 `{feedback, record}`（`feedback` 默认 `submitted`），素材不再提供独立 `answer`，所选已标注版本即参考答案，学生副本为独立干净副本。`Differences` 与 `GradeReport` 新增 `metrics`（分项匹配率、计数、样本量、依据）与 `assumptions` 临时口径；`Decision` 新增 `method`（`manual`/`automatic`）与 `epoch`，自动入库执行者记为系统。`Event.action.kind` 增加 `agent`。`GradeReport.method` 仅保留 `rules`，移除 `evaluation`。
- **移除内置模型**：删除 `POST /assignments/{id}/suggestions`、`POST /documents/{copy}/suggestions` 与错误码 `AI_PAUSED`；教学策略中的 `mode`、`grading`、`studentAI` 已移除，历史数据由迁移 022 就地规范化。
- **分享**：新增 `POST /tasks/{task}/share-code`（返回群邀请、短 scene、小程序码与允许分享的 URL Link，任一平台能力可用即可）与 `GET /shares/{scene}`（仅任务管理者可解析，定位到小程序分享页）。
- **远程 MCP**：新增动态客户端注册 `POST /oauth/register`、授权同意 `POST /oauth/consent`、令牌 `POST /oauth/token`（授权码 + PKCE S256、刷新轮换）、撤销 `POST /oauth/revoke`，以及授权页辅助端点 `POST /oauth/device/start|poll|cancel`、`GET /oauth/account`。同源提供 `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server` 与 Streamable HTTP `POST /mcp`（非 JSON 契约路由，按 MCP JSON-RPC 协议处理，令牌校验、Origin 校验、请求大小/批次/频率限制与写入预览/确认在服务端实现）。
- 迁移 021–025：头像、教学策略规范化与裁定入库方式、OAuth 表、Agent 预览/批次/确认/幂等表、分享场景表。仅向前兼容，历史迁移不可改写。

**契约 0.12.0**　新增两个端点：受邀人拒绝待处理邀请 `POST /invitations/{id}/decline` 与个人文书软删除 `DELETE /documents/{copy}`，响应均为 `{ok:true}`。前者需迁移 019（`acceptances.declined`），后者需迁移 020（`library.archived_at`）；服务端升级前按顺序执行 019、020。文书 Schema、既有邀请接受/撤销/分派/提交/裁定权限与字段不变。

- 调用者必须是受邀人本人：定向邀请（`actor` 非空）仅目标账号可拒绝，群邀请（`actor` 为空）按当前账号记录拒绝；不存在/已归档/已撤销/已过期邀请返回 410 `UNAVAILABLE`，非目标账号 403 `FORBIDDEN`，已接受返回 409 `VERSION_CONFLICT`，重复拒绝返回 `{ok:true}`。
- 拒绝写入该账号的已撤销+拒绝记录：待接受列表不再返回、预览与接受返回 410，不授予任何任务或文书权限，不影响其他接收人；不产生新的通知事件。管理端重新邀请同一账号时不会复用已拒绝的定向邀请，会创建新的有效邀请并正常通知。
- `DELETE /documents/{copy}` 仅适用于调用者本人的云端个人文书（非旧版共享资料且未归档）：服务端写入 `archived_at` 软删除，返回 `{ok:true}`；`GET /documents` 不再返回，读取/保存/复制/导出及作为任务素材均不可用。非本人、已删除或其他不可见文书返回 403 `FORBIDDEN`；不删除历史修订、任务副本、分派、提交或裁定引用，也不产生通知。回收站/保留期限与恢复接口待 T-33。
- 小程序“放入我的文书库”继续复用既有 `POST /assignments/{id}/save-as` 与 `GET /documents`（来源字段）。通知未增加人物/摘要字段，任务说明与可读文书名称字段待后续契约协调（设计基线 T-40）。

**契约 0.11.0**　正式采用“小程序扫码确认电脑登录”，仍使用迁移 018；文书 Schema 与既有权限边界不变。

- 负责人已确定电脑端不采用微信开放平台网站应用 OAuth，也不要求 UnionID。`POST /sessions/device` 的响应新增 `qrImage`（`data:image/...;base64,...`）：服务端调用微信 `getwxacodeunlimit` 生成可直接被微信扫一扫打开 `pages/device-login/index` 的小程序码，`scene` 为一次性 `requestId`；不再返回仅编码 requestId 的普通二维码。
- 服务端需配置 `WECHAT_APP_ID`、`WECHAT_APP_SECRET` 与微信令牌（`WECHAT_TOKEN_AUTO=on` 或 `WECHAT_ACCESS_TOKEN`），并用 `WECHAT_DEVICE_LOGIN=on` 正式启用（默认 `off`；`isolated` 仅本机 `arg_test` 联调）。小程序须已完成微信认证，`pages/device-login/index` 须存在于目标版本；否则平台拒绝生成小程序码（如 85412/41030），接口返回 503 `PROVIDER_UNAVAILABLE` 且不创建登录请求，不回退普通二维码。体验版/开发版可用 `WECHAT_DEVICE_CODE_ENV=trial|develop`，默认 `release`。
- 生产 `GET /me` 等接口接受绑定当前 `WECHAT_APP_ID` 已核验微信用户的 `device` 会话；关闭 `WECHAT_DEVICE_LOGIN` 后既有 device 会话立即 401。确认人须持有同一应用的有效微信会话，服务端不接收客户端声明的用户 ID。`pollToken` 仍只留电脑内存。
- 小程序通过 `onLoad` 的 `query.scene`（`decodeURIComponent`）取得 `requestId`。Web 端会话令牌保存在 `sessionStorage`（关闭标签页清除）；Electron 经系统安全存储加密持久化，安全存储不可用时只保留内存会话。退出或 401 后清除。

**契约 0.10.0**　增量补充工作台三项接口，迁移 018；文书 Schema 与既有字段不变，旧客户端可继续使用。

- 学生用 GET `/assignments/{id}/events` 读取本人录制事件与下一序号 `{events, nextSeq}`，用于跨设备续录。事件结构 `Event` 在契约中显式定义，`replay.events` 同样引用。仅该分派的学生参与者可读，其他角色 403。
- 教师用 GET `/items/{item}/policy` 读取既有教学题目的 `{policy, released}`，授权与 POST `/items/{item}/policy` 一致。非教学题目或非教师 403。
- POST `/documents` 可传 `operationId`。同一用户以相同操作号和相同文档重放时返回首次创建的文档；同一操作号换成不同内容返回 409 `OPERATION_CONFLICT`。不传操作号时仍每次新建独立副本。个人设备的首次绑定由客户端按本机系统用户和账号记录：对未登录时创建的本机文书，每份文书使用同一账号下稳定的操作号重试；上传成功后记录云端 `documentId`。服务端按 `(actor, operationId)` 去重，不合并不同账号的文书；公用设备不自动上传。

**契约 0.9.0**　[请求和响应示例](examples/phase-two.json)为独立分支示意，标识和凭据均为占位值。[同库启动及验收记录](../../apps/server/phase-two.md)使用合成数据和真实 Nest。先备份、升级服务端至 017，再接新端点。生产旧会话需重新微信登录。文书 Schema 未改。

## 0.8.0 电脑确认候选流程与分享入口

0.8.0 为候选流程，0.11.0 起已确认为正式路线（见文首），生产由 `WECHAT_DEVICE_LOGIN=on` 启用。路径中的 `{id}` 替换为当次 requestId。以下 1、3、4 的电脑请求均不带手机令牌。

1. 电脑 POST `/sessions/device`，传 `{"client":"web"}` 或 `{"client":"electron"}`。仅展示服务端生成的小程序码 `qrImage`。pollToken 仅留电脑内存，禁止进入链接、日志或二维码。
2. 小程序先用微信换码得到本端会话，GET `/sessions/device/{id}`。请用户确认本人发起登录，明确操作后 POST `/sessions/device/{id}/decision`，传 `{"decision":"approve"}` 或 `{"decision":"reject"}`。不传用户 ID。未登录 401，非微信会话 403。
3. 电脑 POST `/sessions/device/poll`，传 `{requestId,pollToken}`。pending 时短暂等待，approved 时取得独立的 session。用两端各自的 GET `/me` 比较 id。单端退出 POST `/sessions/logout`，另一端已签发的会话继续有效。
4. 用户取消时用相同请求体 POST `/sessions/device/cancel`。拒绝、取消、到期、消费过的请求、消费前手机退出及不匹配的轮询凭据统一按 410 结束。成功回包丢失需重新发起。关停时显示暂不可用，不切换到演示账号。
5. 管理端按 GET `/tasks` 的 canManage 进入 GET `/tasks/{task}/invitations`，返回完整有效列表，按到期时间、id 排序，无分页。item 为空表示任务级，actor 为空表示群邀请。定向已接收的不再显示，群邀请可复用。标注需仍有开放文书，裁定可在关闭后进行。撤权 403 就清除旧列表。受限项仍经下节 private-activity、proof 流程，不降级。接收方继续 GET `/invitations`。
6. GET `/assignments/{id}/history` 的 submissions 增加可空 operationId。用本人的非空值 GET `/operations/{id}` 找回原回执，历史空值不推测。手机按 submittedVersionId 显示提交，当前草稿 versionId 可不同。旧端可忽略新增字段，严格校验器需更新类型。

**契约 0.7.0**　[两端联调请求与真实响应](examples/clients.json)包含合成身份、路径、方法、请求体、状态码和响应。复现见[后端联调步骤](../../apps/server/README.md#两端共用场景)。本次无需变更文书 Schema。

- GET `/invitations` 只列当前用户未接受且仍有效的定向邀请。保留 id、item、task，新增 title、creatorId、inviter、role、restricted、expiresAt。自建样例须补齐字段。按 id 打开邀请再检查 canAccept，列表不代表接收资格。受限邀请核验失败时保留原邀请，不重发普通邀请。
- GET `/subscriptions` 返回当前用户的消息投递偏好 `{allowed}`，未设置为 false。POST 传相同结构。该值不代表微信平台授权或送达。按 id 重新 GET `/notifications/{id}` 再标记已读，失权时清除本地详情。
- 接受、重试和预览都读 Invitation。按当前用户和原邀请恢复，先看 status，已接受时看 assignments 数量。0 份显示待分派，1 份直达，多份选择。手机和工作台对照 assignment.id、versionId、submittedVersionId。
- 先升级服务端再采用新字段。仅消费原字段的客户端可继续使用。

## 0.7.0 小程序私密邀请与订阅

在 0.6.1 上增量增加两个接口和一个可选字段。先升级服务端至迁移 015。文书 Schema、普通邀请、已接受后的恢复和订阅偏好不变。以下 ID 和时间均为示意，自动化对照见 [private messages 和 WeChat adapter](../../tests/server.test.ts)，平台响应由测试替身提供。

### 分享人和接收人

1. 任务所有者或当前代理人用受限邀请 ID 请求 `POST /invitations/{id}/private-activity`，请求体 `{}`。成功 200 示例为 `{"activityId":"private-1","expiresAt":"2026-12-20T12:00:00.000Z"}`。有效期取活动和邀请中较早者。同一有效活动可重取。普通邀请返回 400，非管理者返回 403。创建失败应保留邀请并提示稍后重试。
2. 分享端按[小程序选型 §3](../../docs/design/sdd/miniprogram-options.md) 调用 `wx.updateShareMenu({withShareTicket:true,isPrivateMessage:true,activityId})` 后再分享。路径只带邀请 ID。预览和待接受列表均不返回活动 ID。
3. 接收人登录后先预览。已接受时直接恢复。首次接受受限邀请时，用分享入口的 shareTicket 调用 `wx.authPrivateMessage`。仅在成功且 valid 为真时提取 encryptedData 和 iv，使用同一登录会话发给后端。不要上传 shareTicket、valid 或明文 activityId。

```ts
// res 是本次微信回调。请求发往 POST /invitations/{id}/accept
const body = {
  proof: JSON.stringify({ encryptedData: res.encryptedData, iv: res.iv }),
};
```

成功 200 仍返回 Invitation，示意片段为 `{"status":"accepted","allocation":"assigned","assignments":[{"id":"a1"}]}`。若响应丢失，先重新 GET 原邀请，已成功时无需再次提交凭据。主线小程序使用上述 `proof` 字符串。0.7.0 也接受 `privateMessage: { encryptedData, iv }` 对象，两种格式只能选择一种。微信核验路径对两者校验相同字段、登录会话、应用和邀请活动。附加明文判断、伪造活动 ID 或格式错误的 proof 不能通过核验。

| HTTP | 响应示例                          | 客户端处理                                       |
| ---- | --------------------------------- | ------------------------------------------------ |
| 400  | `{"code":"INVALID_REQUEST"}`      | 检查字段层级及是否同时提交两套凭据               |
| 401  | `{"code":"UNAUTHENTICATED"}`      | 重新微信登录并从原分享入口取新凭据               |
| 403  | `{"code":"FORBIDDEN"}`            | 核对当前账号、活动和微信会话，无法核实时停止接受 |
| 409  | `{"code":"CLOSED"}`               | 刷新任务，停止新的标注分派                       |
| 410  | `{"code":"UNAVAILABLE"}`          | 提示邀请已失效                                   |
| 503  | `{"code":"PROVIDER_UNAVAILABLE"}` | 保留原邀请，稍后重试，不降级为公开邀请           |

### 订阅与通知

- 登录后预取 GET `/subscriptions/config`。未配置返回两个 null，仅展示站内通知。模板 28327 的 field 为 thing1，服务端填充任务名称 thing1、北京时间 time8、待提交 phrase12 和温馨提示 thing5。
- 从 GET `/assignments` 取本人副本 id 和 epoch。仅当前可提交、有截止时间、尚未提交的副本显示「订阅本次截止提醒」。用户点击后调用 `wx.requestSubscribeMessage({tmplIds:[templateId]})`，仅该模板返回 accept 时 POST `/subscriptions`，例如 `{"allowed":true,"deadline":{"assignmentId":"copy1","epoch":0,"templateId":"mock"}}`。返回 `{"allowed":true}` 表示已登记。403 清除失权详情，409 刷新任务和配置，不自动重订。
- 拒绝、失败或取消弹窗不新增授权。单传 allowed=true 只更新偏好。allowed=false 为用户主动关闭全部提醒，会清除全部登记。GET `/subscriptions` 仅返回总偏好，不能据此显示某份任务已订阅。
- 仅匹配本人副本、当前 epoch 和模板的 due 在截止前 24 小时内尝试推送。改期或重开需重新订阅。已提交、失权、已截止停止投递。其他通知仅站内可查。打开 `pages/index/index?notice={id}` 后重新登录或恢复会话，按通知 ID 重查权限及最新状态。

## 历史变更与基础联调

**契约 0.5.0**　沿用 0.4.0 的邀请与版本规则，增加裁定证据、工作流提示、定稿回看与学情筛选。用任务、任务文书和分派 ID 定位工作。客户端更新生成类型时，同步补齐测试数据中的裁定记录、阶段及学情字段。

从 0.4.0 起，单份邀请的接受响应、答案替换的并发条件和版本路径的校验有变。按 DD-015、016、026 迁移，删除旧组织字段与路由。运行 `pnpm contracts:generate` 更新类型。使用方以 `workspace:*` 引用 `@arg/contracts`，仅导入类型，例如 `import type { components } from "@arg/contracts"`。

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
- [脱敏请求和响应](examples/handoff.json) 中的固定代码和令牌只用于 Mock。Mock 识别 demo-code 和 unverified，正式服务不接受测试身份。电脑端采用“小程序扫码确认设备”正式路线：服务端生成打开 ARG 小程序确认页的小程序码，手机上需已用微信登录并明确同意。

## 邀请、分派与恢复

1. POST /tasks/{task}/invitations 的 targets 每项填写 duty，可带 actor 定向邀请，省略 actor 即多人分别接受。指定 items 时按文书各自发邀请，可按 kind 筛选。省略 items 表示先接受任务、后分派文书。restricted 为 true 时，首次接受还需私密消息凭据和服务端资格核验。未配置时默认拒绝。对同任务、条目、人员、职责及限制相同的有效定向邀请，传 expires 更新原链接的绝对到期时间，省略则保持。相同请求不重复发通知。到期只阻止首次接受。
2. GET /invitations/{id} 查询本人的 Invitation。按 canAccept 控制确认按钮，向用户展示 inviter、creator、role、stage、deadline。任务级预览的 stage 为 task，所有文书共享任务截止时间。点击确认才 POST /invitations/{id}/accept。**接受与重查统一返回 Invitation**。小程序的 acceptInvitation 和 acceptWithRecheck 共用一个解析函数。先检查身份与邀请仍是发请求时的组合，再读 allocation 和 assignments。单份直达 assignments[0].id，移除旧版直接读取响应顶层 id 的逻辑。首次接受已关闭标注邀请时原样返回 HTTP 409 和 `{"code":"CLOSED"}`，不分派。裁定职责可在关闭后补派。
3. 冷启动或响应丢失均先 GET 原邀请。allocation 为 pending 时尚未接受，waiting 时显示待分派，assigned 时读取 assignments。多份时展示供选择，按 taskDocumentId 和分派 id 续接。不要用标题、列表顺序或仅凭 taskId 选第一份。已接受后无须再次验证群资格。撤回入口不撤销已接受的工作。撤销分派或参与资格后须重查。
4. 创建者 GET /tasks/{task}/participants 查看确认者。POST /tasks/{task}/allocations 批量提交 items 和 participants，每项含原任务级 invitation、actor 和可选 kind。邀请的职责沿用至分派。微信端和电脑端均可 GET /tasks 查看已接受但未分派的任务，GET /assignments 读取有效分派列表。按 actions 控制保存、提交、比对和裁定入口。GET /notifications 取 taskId、invitationId、assignmentId，点击时重新请求对应资源，禁止从通知推导权限。
5. versionId 是当前保存版，submittedVersionId 是本阶段正式提交版，空值表示未交。标识按原串回传，允许 `v:7`，路径段用 encodeURIComponent 编码一次。版本 ID 按 Unicode 码点计 1 到 200，拒绝控制字符、孤立代理项和会被 URL 规范化的独立 `.`、`..`。请求收到明确拒绝时保留原稿。提交结果未知时 GET /operations/{operationId}，未找到可用原操作号、原内容重发。重开后主动重交使用新操作号。关闭请求重试沿用原 epoch，过期事件冲突须刷新进度。

Mock 可用 demo、group、multi、closed、expired 走查单份、等待、多份选择、关闭和失效，GET /operations/submit7 重查回执。多人、批量分派、受限资格和持久化请切换到 [真实服务及种子](../../apps/server/README.md)。同源断言见 [handoff.ts](../../tests/handoff.ts)。

## 两端迁移示例

[真实 HTTP 样例](examples/review.json)取自本地隔离库和合成身份，随机 ID 仅在同一次运行内有效。single、waiting 是 POST 接受的结果。tasks、assignments 是同一时刻的两个 GET 结果。multi 是批派两份后用原身份 GET 原邀请的结果，重复接受返回相同结构。Mock 的 multi 只演示选择和打开，持久化请用 Nest。

- Vue 的“我参与的任务”先筛 GET /tasks 中 participating 为 true 的行。按任务 id 左连接 GET /assignments 的 taskId，两个请求均成功才判断空组。样例中 t1 直达 a1，另一项已参与且当前无分派。恢复某一邀请时仍以 GET 原邀请为准，用 allocation 区分等待和未接受。任务名、原文 documentId 都不能代替分派 id。
- 授权以每份 actions 和服务端复核为准。区分保存与提交两个版本。GET /tasks/{task}/next 返回下一份可提交且未提交的 assignment 或 null。GET /notifications/{id} 重查可见通知。GET /documents/{copy}/operations/{op} 取个人文书保存回执。
- 教师用 GET /items/{item}/answer 取得 answer 和 answerRef。替换时按样例 answer.body 将 answerRef 原样传作 expected，answer 可引用文书来源。POST 成功保存返回的新 answerRef。换同号文书或选回历史答案都会生成新引用，过期请求收到 409 VERSION_CONFLICT，重新读取并让教师确认。已有批改不会自动重算。查看 grades[].report.reference 和 answerVersion 可追溯原依据，新记录也含 answerRef。学生读取教师接口返回 403。样例 answer.current、success、stale 分别对应读取、切换和旧请求冲突。

## 裁定、工作流与学情

[请求及真实响应样例](examples/workflow.json)来自本机 Nest 和隔离 PostgreSQL，使用合成身份和文书。下列分派路径以 `/assignments/{id}` 为前缀。Mock 演示初始工作流和未定稿状态，完整争议处理与学情查询需启动真实服务。

- 裁定者从 GET `/comparison` 取得当前提交。POST `/reviews` 的 targets 填提交 ID，anchors 用 submission 和 element 标记具体要素。reason 供裁定者讨论。只在普通任务且仅针对一份提交时可以另填 feedback 发给作者。样例 note 发起争议，reply 用 resolves 指向 first.id 并保持同一组 targets。并发解决时只有一次成功，409 后刷新比对。记录意见不会自动定稿。
- 切换阶段或目标已有新提交时，旧意见的 current 为 false。裁定者用 GET `/review-sources/{submission}` 查同一任务文书的原始证据。标注者无此权限。
- 标注者用 GET `/workflow` 读取阶段、版本和本人反馈。EARLY_ANNOTATIONS 提醒切分阶段已提前标注，BOUNDARIES_CHANGED 提醒边界偏离统一起点。两者均不阻止保存。按 feedback 内的 submission 和 version 定位历史反馈，避免套在最新草稿上。
- 普通任务标注者用 GET `/final` 回看已确认定稿。work 是定稿采用的本人提交版本，未引用本人提交时 submission、work、differences 均为空。无定稿返回 404，教学分派返回 403。
- 教师用 GET `/tasks/{task}/learning` 取当前学情，或 POST `/tasks/{task}/learning/query` 按示例 query 筛选。actor 与 metadata 均可省略，同时提供时须同时匹配。提交数与批改数仅统计有效学生分派在当前阶段的最新提交，切分阶段的提交不会带入下一阶段。

## 工作台图示随 ZIP 导出

[导出状态实测响应](examples/export-status.json)来自同一轮 Vue 画布、Vite 代理和 Nest 联调。每条记录的 method、path、status 是 HTTP 信息，response 才是接口返回值。ID 只在该次测试有效。创建请求中的图片和下载文件未放入样例。

| 复现路径                                                 | 客户端处理                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| created → queued → missingGuide → retryable              | 构建返回 503 后查原任务，查询虽为 HTTP 200，但 state 为 failed。停止轮询，按 failureCode 提示检查指南，允许用户稍后重试。 |
| rebuilt → ready                                          | 指南补齐后再次 POST 原任务的 build。查询确认 ready、progress 为 100、failureCode 已清空后再下载。                         |
| invalidCreated → invalidBuild → invalidStatus → notReady | 损坏的 PNG 构建返回 400。失败状态 retryable 为 false，下载返回 409。重新渲染后另建任务。                                  |

构建响应丢失也先查询原任务。HTTP 413 可能在解析请求体前产生，按 HTTP 状态处理，不依赖 JSON 中存在业务错误码。

POST `/exports` 选择 zip 时，每项可选传 `diagram: { documentId, versionId, png }`。由工作台导出相应快照图示，png 为 PNG 字节的 Base64 正文，去掉 data URL 前缀。服务按 source 再校验访问权和文书、版本标识，失配返回 409，须刷新文书并重绘。图片由客户端提供，标识一致不能证明像素忠实于文书。JSON 导出不接受图示，旧请求不受影响。

采用 8 位非交错 RGB 或 RGBA，单边最多 8192 像素，每图 Base64 最长 4 MiB，单请求累计最多 1200 万像素，仍受 10 MB 请求上限约束。创建时校验标识和尺寸，构建时解析、重编码，失败返回 400。ZIP 内同目录同名 PNG 仅供查看，导入仍只认文书 JSON。JPG、SVG 保留工作台本地导出。此路径使用真实服务，Mock 不生成 ZIP。

## 工作台交换

[劳务案诊断样例](examples/diagnostics.json) 的 target 指向要替换的要素，issues 是阻断位置。未分类标记保留 null 并由工作台提示，关系空端点、M 方向颠倒等阻断正式定稿、成果导入和导出，返回 422 INVALID_SYNTAX 和要素 ID。允许暂存和提交问题草稿。相同规范版本必须对应相同定义，冲突返回 400 INVALID_REQUEST。模板、任务、批改和授权信息不得混入交换文书。

### 0.6.1 导出状态与 ZIP 回导

GET /exports/{job} 返回 state、progress、failureCode、retryable 和 downloads。queued 等待构建，ready 可下载，failed 时停止轮询。指南缺失或版本不符时返回 UNAVAILABLE，修正后可重试同一任务的 build。损坏 PNG、超出容量等 INVALID_REQUEST 需修改素材或拆分后另建任务。重试成功后 failureCode 为 null，retryable 为 false。

ZIP 压缩后和解压后各不超过 24 MiB。POST /imports 的 JSON 请求上限为 32 MiB 加 1 KiB 包装余量，其他接口仍为 10 MiB。客户端直接传下载得到的 Base64 正文。
