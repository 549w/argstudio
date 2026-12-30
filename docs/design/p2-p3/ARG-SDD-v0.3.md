# ARG 法律论证标注与教学支持系统
## 01　体系结构与模块划分

**《软件工程与计算 II》 · 2026 秋 · P2 体系结构设计 / P3 详细设计**
设计说明书 v0.3　｜　软工 2 小组　｜　2026 年 12 月 19 日

小王在网页端提交劳务合同案的 V7 后，响应在网络中丢失。网络恢复后，他先保存 V8，等到重试提交时已截止。**裁定者看到哪一版？** 若首次提交成功且分派仍有效，重试应取回 V7 的回执，V8 仍是草稿。下面追踪这次提交怎样通过系统。

![图 1　ARG 系统边界与依赖。实线为本例使用的依赖，虚线为其他路径。箭头指向被调用方。](architecture.svg)

**读图**　Web 与桌面共享 React 工作台。X6 负责显示，elkjs 按需排版；桌面用 Electron 在本机保存离线稿。小程序负责邀请、接受和进度。三个客户端只经 API 访问云端。微信核验身份后，提交使用已有会话。数据库与第三方服务不向客户端提供业务写入接口。

**本例边界**　任务是唯一协作单元。小王已接受分派，题面和规范已固定。选普通标注阶段，不启用教学、不调用模型。个人文书、任务副本和最终定稿各有独立引用。提交不会自动定稿。

**部署边界**　图中展示模块依赖，不表示执行次序。工作台、桌面宿主和小程序分别发布。后端入口与各业务模块同进程部署，模块共享事务连接。站内通知写入数据库，微信投递在事务外完成。

**依据**　设计基线 v0.56，DD-006、010、014–019、026、034–036、045。本文合并修订原 SDD §5–10 的核心流程。第 2 页解释取舍，第 3–5 页给出对象、接口及数据，第 6–7 页展示协作和实测。

---

## 02　架构选择与理由
### ADR-01　一次提交由任务模块在单库事务中受理

法律论证图的命题、标签和嵌套关系会一起变化。假如提交只指向“当前文书”，小王在 V8 中补标 P4、P5 并建立组合关系，就会让裁定者在原本空白的 V7 交付中看到后来新增的论证。即使接口从未报错，科研记录也已失真。

**决策**　把“保存内容”和“交付哪个版本”分开。文书模块保存不可变快照，任务模块只追加版本引用。NestJS 模块化单体在同一 PostgreSQL 事务内验证分派、截止与版本，写入提交、站内提醒和可重放的回执。工作台在会话之外只传分派、版本及操作标识。

| 比较方案 | 吸引力 | 在劳务案中的后果 |
|---|---|---|
| 提交只记分派，读取时跟随最新稿 | 少一次版本定位 | V8 会替换已交 V7。无法复现当时的标注，舍弃 |
| 文书、任务、回执各用独立服务和库 | 可独立扩容与发布 | 一个库写成、另一个未写成时需补偿或对账。四人团队要额外维护跨服务恢复流程 |
| **模块化单体＋版本引用** | 同一事务给出明确成败，历史不复制整篇文书 | 保留版本占用存储。同一任务文书的并发操作可能等待同一行锁 |

### 两种看起来一样的第二次点击

- **网络重试**沿用原操作号 submit7 和原版本 ver-07。即使当前稿已更新，仍要求同一回执。
- **主动重交**生成新操作号。开放期可以再交同一版，产生新的交付记录。截止后拒绝新交，最后有效提交保持不变。

因此，按版本号去重会误伤合法重交。只给每条提交生成随机主键，又无法识别重试。正确的去重范围是 **用户和操作号**，再核对请求内容。

**一个反例**　若先锁定回执，再从数据库查“最新稿”，重试时仍可能返回 V8。回执必须记录首次成功的版本 ID。反过来，只保存版本 ID 而没有操作号，则无法区分一次超时重试与两次主动提交。

### 代价怎样检验

第 7 页用并发重试和主动重交验证两种身份。向回执表故意写入一条违反测试约束的数据，验证前面的提交和提醒一起回滚。若后续同一文书的锁等待显著增加，先测临界区开销，将外部投递留在事务外，再评估缩小锁范围。当前没有吞吐量结论。

---

## 03　对象职责与信息隐藏

### 谁知道小王交的是哪一版

下表按一次普通提交列出运行时对象和协作关系。服务端以 TypeScript 函数和数据对象实现。每次请求的 Context 携带当前用户、路径参数和事务连接。表中的名称可直接在后端快照中查找。

| 对象或协作单元 | 掌握的信息与责任 | 依赖及边界 |
|---|---|---|
| Action / Endpoint | 从请求取会话和分派 ID，解析请求体，映射 HTTP 状态 | 调用 identify 与路由处理函数，不信任客户端传入的用户或时间 |
| assignments.write | 协调用例，区分保存和提交，决定重放回执、报冲突或新写入 | 调用 owned、revision、notify，使用同一 Db。授权先于回放 |
| access.owned / itemAccess | 找出当前用户有效分派，锁定该份任务文书，计算本次可见的关闭状态 | 返回 Copy 和 Item。工作台无需知道表连接和锁顺序 |
| Copy / Item | Copy 表示一份分派，持有编辑头 head。Item 表示任务中的一份文书，持有题面、阶段和截止时间 | 多个独立 Copy 可对应同一 Item。不同 Item 可以分别截止 |
| documents.revision | 以副本和版本组成的键读取 Doc 快照 | 不判断任务截止，不访问教学答案 |
| Submission / 操作回执 | 提交记录回答“交过什么”。回执回答“这次操作以前是否成功” | 前者供裁定按阶段读取，后者供原请求重放。保存也有回执，却不产生提交 |

### 信息隐藏实例　截止规则

同一任务中的文书可能处于不同阶段。掌握当前阶段、手动关闭状态和生效截止时间的是 **Item 所属的任务文书模块**。它在取得文书锁后用服务端时间判断。itemAccess 先计算是否关闭，write 只对未命中回执的新操作执行关闭拒绝。若一发现已关闭就退出，连旧回执也取不回来。

若产品改为“截止毫秒仍可交”，现有快照需要一起改 **access.itemAccess 的按需判断和 notifications.deadlines 的定时判断**，并核对定时查询的候选条件。建议在这两处共用纯函数 `isDue(deadline: Date | null, nowMs: number): boolean`，把非空时的 `nowMs >= deadline.getTime()` 换为严格大于。该函数是待提取的设计，当前两处各有判断。

**变更验收**　分别在同一初态调用两条路径。新规则下 D 时首交应成功且定时检查不得关闭，D 后 1 毫秒两条路径均判为到期。原规则结果见第 7 页。

**保持不变**　手动关闭仍优先。请求 DTO、工作台、回执键、文书快照和裁定查询都无需改动。若只是教师调整某次截止时间，只改该 Item 的安排，不改代码。

---

## 04　接口与数据设计
### 4.1　从 HTTP 到业务层

```http
POST /assignments/a1/submissions
Authorization: Bearer <有效会话>
Content-Type: application/json

{"operationId":"submit7","versionId":"ver-07"}
```

路由 submitVersion 从会话取得 demo-student。下列为 TypeScript 接口摘录，write 仅展开提交分支。业务拒绝抛出 Failure，HTTP 层另处理校验和数据库异常。

```typescript
type Db = PoolClient
type Context = { db: Db, user: string, token: string,
                 params: Record<string, string> }
type Submit = { operationId: string, versionId: string }
type Receipt = { id: string, assignmentId: string, versionId: string }

// 业务与任务访问
write(ctx: Context, b: Submit): Promise<Receipt>
itemAccess(db: Db, item: string, user: string,
  manager?: boolean | "schedule" | "teacher"): Promise<Item>
transaction<T>(pool: Pool, run: (db: Db) => Promise<T>): Promise<T>
identify(db: Db, token: string, logout?: boolean): Promise<string>
owned(db: Db, user: string, copy: string): Promise<{a: Copy, item: Item}>
revision(db: Db, copy: string, version: string): Promise<Doc>
notify(db: Db, task: string, actor: string, kind: string,
       copy?: string): Promise<void>
```

### 4.2　这次调用会得到什么

`write(ctx, {operationId:"submit7", versionId:"ver-07"})` 中，ctx.params.id 为 a1。成功返回 HTTP 200 和下列 JSON，S7 是实际生成 ID 的示例简写。原样重试返回同一 ID。

```json
{"id":"S7","assignmentId":"a1","versionId":"ver-07"}
```

| 失败条件 | HTTP 与错误代码 | 调用方处理 |
|---|---|---|
| 会话失效 / 分派无权访问 | 401 UNAUTHENTICATED / 403 FORBIDDEN | 重新认证或核对账号，不回显旧回执 |
| 请求字段不合法 | 400 INVALID_REQUEST | 修正参数，保留草稿 |
| 同一操作号换版本 | 409 OPERATION_CONFLICT | 不当作成功，不自动替换请求 |
| 已关闭或裁定者提交 | 409 CLOSED | 保留本机修改，刷新安排 |
| 版本不存在或阶段不同 | 409 VERSION_CONFLICT | 重新读取分派，核对版本 |
| 本例注入的回执写入失败 | 500 INTERNAL_ERROR | 核实结果，重试沿用原操作号 |

表中错误名均表示单字段 JSON，例如 `{"code":"CLOSED"}`。本例题面不一致也返回 400。服务端判定有效性，客户端按钮仅作提示。

---

## 04　接口与数据设计 · 续
### 4.3　数据层的供需关系

`owned(db, "demo-student", "a1")` 查 assignments，调用 itemAccess 锁定 cases 中的 td1，返回有效分派和任务文书；无权时抛出 FORBIDDEN。write 直接用同一 Db 执行下列参数化查询。

```typescript
// 本流程使用的文本参数子集，结果集为行数组
db.query<R extends QueryResultRow>(text: string, values: string[]):
    Promise<QueryResult<R>>
type Prior = { request: string, result: Receipt }
type Phase = { phase: string | null }
const prior = await db.query<Prior>(
  "SELECT request,result FROM operations WHERE actor=$1 AND id=$2",
  ["demo-student", "submit7"])
```

| 调用与绑定值 | 读取或写入 | 正常与空结果 |
|---|---|---|
| query，demo-student:submit7 | pg_advisory_xact_lock，按请求键串行 | 获锁后再查回执；锁随事务释放 |
| query&lt;Prior&gt;，用户、submit7 | operations.request、result | 有行比对请求摘要，空行走新提交 |
| query&lt;Phase&gt;，a1、ver-07 | revisions.phase | 须等于 cases.stage，空行或异阶段返回 409 |
| query，S7、a1、ver-07、annotation | 写 submissions 的 id、copy、version、stage | 成功写一行，不修改 head；失败回滚 |
| query，用户、submit7、摘要、a1、序列化回执 | 追加 operations | 与交付原子写入，失败则整体回滚 |

`revision(db, "a1", "ver-07")` 读 revisions.body，缺失报 VERSION_CONFLICT。
`notify(db, "t1", "teacher", "submitted")` 写 notices，成功无返回值。

### 4.4　哪些数据能变，哪些必须保留

![图 2　提交所需的数据关系。连线旁的文字表示基数，虚线表示按内容追踪的逻辑引用。](data.svg)

**复合外键**　assignments 的 (id, head) 与 submissions 的 (copy, version) 均引用 revisions 的 (copy, id)。前者可移动，后者保留历史。裁定按任务文书及阶段筛选，按参与者取 seq 最大的一条，不能按客户端时间挑选。

**回执边界**　operations 以 (actor, id) 为主键，request 来自分派 ID 与规范化请求体的摘要。result 为 JSON，内含提交 ID，未设置到 submissions 的独立外键。保存和提交都用这张表。身份和分派权限必须在读取回执前重验。

---

## 05　对象协作与验证
### 5.1　截止前完成提交，截止后取回回执

![图 3　普通提交的调用时序。横向实线为调用，虚线为返回。重复与失败分支在图下展开。](sequence.svg)

1. **确认操作者。** Action 在 transaction 回调内通过 identify 验证会话。路由校验请求体并交给 write。owned 校验分派、锁定 td1、读取关闭状态，复核 a1 仍有效。此处取得的服务端时间决定是否已到期。
2. **判定是不是同一件事。** write 在事务内取得操作锁并查 operations。相同操作号且内容相同，直接返回已有结果；内容不同，返回 OPERATION_CONFLICT。两种路径都跳过新建提交。
3. **仅对新提交检查资格。** 本例为标注者，窗口必须仍开放。读取 ver-07 的阶段和原文并核对题面，插入 S7。本例未启用教学，automatic 直接返回。通知写入站内表，回执与 S7 同一事务提交。对外投递不决定提交是否成立。
4. **还原丢失响应。** 假定 COMMIT 成功但客户端没收到响应。保存 V8 只推进 head。截止后用原请求重试，步骤 2 返回 S7；换新操作号交 V8 则在步骤 3 收到 CLOSED。此时裁定者读取 V7，编辑器仍能打开 V8。

**读回验证**　分派详情按副本与阶段查询最新提交，和编辑头分别显示。下式对应 access.summary，参数为 a1、annotation。无记录时 submittedVersionId 为空。

```sql
SELECT version FROM submissions
WHERE copy = $1 AND stage = $2 ORDER BY seq DESC LIMIT 1
```

**裁定端复核**　裁定者 GET /assignments/a2/comparison。reviewed 按 td1、annotation 查出每人的最新提交，再按 (copy, version) 连接快照。实测仅返回小王一行，提交 ID 为 S7，正文仍是无标注的 V7，保存的 V8 已有标注。

**为什么并发也只写一份？** 同一文书的行锁让窗口调整与提交依次判定。操作锁使另一个相同请求在首笔事务结束后查回执，复合主键再约束唯一性。若首笔回滚，则没有成功回执，重试按届时窗口重新判断。

---

## 05　对象协作与验证 · 续
### 5.2　用十组独立实验核对响应与落库

2026-12-19，NestJS 回环 HTTP、PostgreSQL 17.12、Vitest 4.1.12。每行新建独立 schema，迁移并装入劳务案，demo-student 接受 demo 得到 a1。D 为北京时间 18:00:00.000。固定应用时钟，默认 D 前 1 毫秒，数据库记录时间不作为判定依据。

| 场景 / 测试名 | 操作与实测响应 | S / O / M |
|---|---|---|
| 正常 first | 提交 ver-07 → 200，取得新回执 | 1 / 1 / 1 |
| 恰好截止 deadline | D 首交 → 409 CLOSED | 0 / 0 / 0 |
| 截止后 late | D 后 1 毫秒首交 → 409 CLOSED | 0 / 0 / 0 |
| 丢响应重试 retry | 首交 200，另存 V8，D 后原请求 200 同回执，新交 409 CLOSED | 1 / 1 / 1 |
| 同时提交 parallel | 并发发两次相同请求 → 200、200，ID 相同 | 1 / 1 / 1 |
| 操作号复用 reused | 首交 200，同号改版本 → 409 OPERATION_CONFLICT | 1 / 1 / 1 |
| 他人分派 other | other 请求 a1 → 403 FORBIDDEN | 0 / 0 / 0 |
| 版本缺失 wrongVersion | 引用 absent → 409 VERSION_CONFLICT | 0 / 0 / 0 |
| 主动重交 resubmit | 同版换号 → 200、200，裁定只读第二条 | 2 / 2 / 2 |
| 回执写失败 rollback | 注入检查约束，末次写入失败 → 500 INTERNAL_ERROR | 0 / 0 / 0 |

**计数口径**　S 为 submissions 行数，O 为 operations 中排除 save8 后的行数，M 为 notices 中 kind 为 submitted 的行数。retry 用忽略首个成功响应再重发来模拟掉线，V8 是新版本的别称。retry 与 resubmit 另设裁定分派 a2。未模拟物理断网或真实微信认证。

**边界发现**　deadline 和 late 都拒绝提交，但按需关闭的更新随异常回滚，实测 closed 仍为 false。retry 返回既有回执时事务成功，closed 为 true。读取窗口应同时看截止时间与关闭标志。后台 deadlines 可独立落库；本实验没有测量轮询延迟。

### 5.3　证据与适用范围

后端 PR #2 快照 **0e4c3ba** 的原有 12 项服务测试和随附 10 项专项测试全部通过。该快照仍保留旧空间逻辑，本例只用个人任务。主线 **f848ff0** 未合入该服务，主线 Mock 也不覆盖全部错误。测试结论仅限标明的版本，不能据此认定三端已验收。

**核查路径**　apps/server/src 下 app.ts、assignments.ts 的 write、access.ts 的 owned 与 itemAccess、review.ts 的裁定查询、notifications.ts 的 deadlines；表约束见 apps/server/migrations。复测命令、断言和运行记录见随附 evidence 目录。
