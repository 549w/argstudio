# 后端最终轮交接

2026-12-21 · [任务书](../../docs/onboarding/server-final.md) · [契约 0.9.0](../../packages/contracts/README.md) · [以前的实测记录](phase-two.md)

从 287e583 开始，恢复样本为 a92d1fd，最终构建、专项和全仓复验使用 e59348a（仅后续文档未计入）。#13 已在 ad0f7da 合入。工作台 #12 的客户端变更不计入本轮基线。Windows、Node 24.16.0、pnpm 12.4.2、PostgreSQL 17.5。仅使用本机合成数据，真实 Nest 和 PostgreSQL，微信及模型响应使用替身。未改生产服务逻辑、迁移、公共协议、令牌续期或发布流程。

## 从干净目录复跑

在仓库根目录执行。先按 [README](README.md) 准备本机独立测试账号和两个仅监听回环的 PostgreSQL 集群，各建一个空库 arg_test。用本机凭据配置 PGUSER 和认证，PostgreSQL 工具加入 PATH。以下 PowerShell 在同一终端运行。不配置真实微信、模型或外部通知。不要对生产、共享实例或已有业务库执行。测试各自使用独立 schema。

```powershell
$ErrorActionPreference='Stop'
$env:NODE_ENV='test'
$env:PGHOST='127.0.0.1'
$env:PGPORT='55437'
$env:PGDATABASE='arg_test'
$env:ARG_TEST_PG='1'
$env:WECHAT_TOKEN_AUTO='off'
function Confirm-ArgLab([int]$port) {
  $db=psql -X -At -v ON_ERROR_STOP=1 -c 'select current_database(),inet_server_port(),current_schema()'
  if ($LASTEXITCODE -or $db -ne "arg_test|$port|public") { throw 'Unexpected target' }
  psql -X -v ON_ERROR_STOP=1 -c 'select current_database(),current_user,inet_server_port(),version()'
  if ($LASTEXITCODE) { throw 'Cannot inspect instance' }
}
Confirm-ArgLab 55437
pnpm install --frozen-lockfile
pnpm --filter @arg/server build
pnpm exec vitest run tests/handoff.test.ts tests/server.test.ts tests/server-ai.test.ts tests/postgres.test.ts
pnpm check
git diff --check
```

**实测结果。** 冻结安装、后端构建、生成类型一致性、格式、静态检查、类型、依赖边界、差异检查通过。指定四文件 81/81，全仓 16 文件 136/136，两次均无跳过。首轮全仓 135/136，旧小程序断言发现默认 Mock 接受了额外身份。e59348a 将扩展身份限定为显式注入的测试副本持有人，默认仍为单一演示身份，未知身份 403。保留原小程序测试，修复后全部通过。

以下短名可传给 `pnpm exec vitest run tests/server.test.ts -t "短名"` 筛选。全量结果以上面的命令为准。

## A · 截止订阅

[Mock](../../scripts/mock.mts) 采用 OpenAPI 的请求结构并按用户隔离偏好，可注入合成模板和副本状态。默认无配置返回两个 null。Mock 仅复现接口可见行为，投递资格和写入在 PostgreSQL 上断言。真实服务以 [assignments.ts](src/assignments.ts) 和 [notifications.ts](src/notifications.ts) 为准。

原 Mock 对本人当前副本的合法 `{"allowed":true,"deadline":{"assignmentId":"a","epoch":1,"templateId":"fixture-id"}}` 返回 400 INVALID_REQUEST。修正后 [subscriptionCases](../../tests/handoff.ts) 分别使用合成 ID 和真实分派 ID 运行下表。可用 `pnpm exec vitest run tests/handoff.test.ts tests/server.test.ts -t "subscription contract|E12 late|E07 E12"` 复测。

| 操作                                               | 两端结果及数据库核对                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| 本人登记两次、另一人另行登记                       | 各 200，仅返回 allowed。每人各一条登记，批派重试仍每副本一条站内 due |
| 类型错误、附加字段、false 与 deadline 并存         | 400 INVALID_REQUEST，原登记与偏好保留                                |
| 跨用户、本人裁定副本                               | 403 FORBIDDEN，无新增授权                                            |
| 旧 epoch、错误或缺失模板配置、已交、已关闭、无截止 | 409 VERSION_CONFLICT。请求失败不会把未开启的偏好变成开启             |
| 关闭全部后仅传 true                                | 只恢复总偏好，本人登记仍为空，另一账号不受影响                       |

保留两处补建。invitations.ts 对当前轮扫描后才新增的分派补站内消息，包括未订阅用户与任务级补派。assignments.ts 在用户主动登记时兼容历史副本。016 的旧 due 没有轮次，不能替代 017 的当前提醒。两处共用文书锁，当前轮唯一索引和重复登记断言保障防重。#13 的 A/B、失败重试保留已读、旧轮次与撤权反例仍通过。邀请、进度、关闭不进入微信投递。

## B · 12 组教学验证

[参数化用例](../../tests/server.test.ts) 以 `V08 feedback=<时机> grading=<方式> studentAI=<开关>` 命名。运行 `pnpm exec vitest run tests/server.test.ts -t "V08 feedback" --reporter=verbose`。下表每格为独立测试，括号内依次为批改和建议的替身调用次数。每组一位教师、两名学生、一份固定答案，甲作答、乙尝试越权。

| 反馈时机  | rules / false | rules / true | ai / false | ai / true |
| --------- | ------------- | ------------ | ---------- | --------- |
| live      | 01 (0,0)      | 02 (0,1)     | 03 (2,0)   | 04 (2,1)  |
| submitted | 05 (0,0)      | 06 (0,1)     | 07 (1,0)   | 08 (1,1)  |
| manual    | 09 (0,0)      | 10 (0,1)     | 11 (1,0)   | 12 (1,1)  |

- 实时预览返回本人答案和差异，预览不增加提交、评价或版本。实时 AI 的两次调用分别是预览与教师批改。
- 提交后模式在提交前拒绝。甲提交 V8 后暂存 V9，按原提交取到的报告仍绑定 V8。乙猜测提交 ID、直接读取甲副本反馈或教师历史均为 403。
- 手动模式提交后、批改后关闭阶段仍不可见。本人副本、历史、固定版本、另存和 JSON 导出均无答案标记或教师评语。发布后可以读到人工复核结果。
- 每组创建独立临时暂停文件，暂停时有权限的新模型请求返回 503 AI_PAUSED，越权为 403，二者调用数均不增加。暂停中提交、规则评价及人工复核可用。移除文件后授权建议恢复，关闭学生辅助不阻止教师 AI 批改。最终每组仅一份提交、两次评价（含人工复核），未见需修改的教学业务缺陷。
- DD-030 和旧答案见 `manual release protects`、`V08 V15`、`V22 V08` 与 `slow model work`。覆盖事件序号缺口、关停后零新增、排除撤权和旧切割、固定答案、显式重批和迟到结果。外部质量与计费未测。

## C · 017 升级和双实例恢复

[legacy016](../../tests/legacy.ts) 先按历史文件安装至 016，保留已提交的文书、签名、评价和原定稿，另建未交副本。运行 `016 to 017`，正式迁移两遍，迁移表 17 行，名称和校验和一致。旧偏好 true、旧 due 的轮次 null、授权 0 条、发送 0 次。主动登记两次后只投递当前轮 1 次，旧通知仍是 0 次。未改历史 SQL。

[隔离启动脚本](../../scripts/phase-two.mts) 的 --seed-final 在空库执行一次，含原 --seed 样本和[两条业务链](../../scripts/recovery.mts)。--verify-final 使用已有数据，重新以两个合成微信身份登录并退出，读取历史、重放操作、验证拒绝及投递。不会重建样本。普通 --serve 不启动调度。固定教师及裁定者样本会话为一小时，请一次完成演练；新一轮请用新空库。提醒保留 12 小时窗口。

### 备份与复验步骤

沿用上面的 PowerShell 环境和两个独立集群。目标 55438 必须预先建好空库，且仅有默认 public 架构；若有其他对象，换新库。临时备份及输出均留在仓库外，不提交。保持源库无其他写入。

```powershell
$env:PGPORT='55437'
Confirm-ArgLab 55437
$dump=Join-Path $env:TEMP ("arg-"+[guid]::NewGuid().ToString('N')+".dump")
$seed=node scripts/phase-two.mts --seed-final
if ($LASTEXITCODE) { throw 'Seed failed' }
$source=node scripts/phase-two.mts --verify-final
if ($LASTEXITCODE -or !$source -or ($source -join '|') -ne ($seed -join '|')) { throw 'Source changed' }
pg_dump -Fc -n public -f $dump arg_test
if ($LASTEXITCODE) { throw 'Dump failed' }

$env:PGPORT='55438'
Confirm-ArgLab 55438
$tables=psql -X -At -v ON_ERROR_STOP=1 -c "select count(*) from pg_tables where schemaname='public'"
if ($LASTEXITCODE -or $tables -ne '0') { throw 'Not an empty target' }
pg_restore --exit-on-error --no-owner -n public -d arg_test $dump
if ($LASTEXITCODE) { throw 'Restore failed' }
pnpm --filter @arg/server migrate
if ($LASTEXITCODE) { throw 'Migration failed' }
$restored=node scripts/phase-two.mts --verify-final
if ($LASTEXITCODE -or ($source -join '|') -ne ($restored -join '|')) { throw 'Evidence differs' }
$restored
```

首次未给 pg_restore 加 -n public，因空库已有 public 而按预期中止。复查目标业务表为零后，按上面命令仅恢复该架构内对象，不覆盖源库。2026-12-21 20:43 实测，自定义备份 100705 字节，目标库最后为 017.sql，迁移表 17 行。源库和恢复库执行 --verify-final 返回的两行 JSON **逐项相同**。两个实例均通过 Nest 发请求，另读 SQL 核对原导出字节、授权和行数。表内仅列本次 ID 前八位，新库运行生成不同值。

| 对象                                  | 源 55437                                   | 目标 55438                                |
| ------------------------------------- | ------------------------------------------ | ----------------------------------------- |
| 甲分派 / 提交 / 提交版本 / 最新暂存   | b01089a7 / 45fdb626 / ca51fa0e / 99c5f543  | b01089a7 / 45fdb626 / ca51fa0e / 99c5f543 |
| 乙分派 / 提交 / 提交版本 / 最新暂存   | 921fde63 / e371d134 / 3a4f7c47 / a3b3c15a  | 921fde63 / e371d134 / 3a4f7c47 / a3b3c15a |
| 原定稿 / 版本 / 导出                  | e269673d / 21fc853d / fcbea23d             | e269673d / 21fc853d / fcbea23d            |
| 修订 / 版本 / 导出                    | d5763756 / aa51f677 / f88790a1             | d5763756 / aa51f677 / f88790a1            |
| 教学提交 / 初评、复核、重批的答案引用 | 31f1225f / 3dd13aa6、3dd13aa6、4a507ead    | 31f1225f / 3dd13aa6、3dd13aa6、4a507ead   |
| A / B 提醒                            | ce06cd3e 已发送 1 次，1ba9de21 未授权 0 次 | 状态和次数相同，重新调度 0 次发送         |
| 已撤权分派 85d454fc                   | 读、保存、提交均 403                       | 相同，零新增                              |
| 版本 / 提交 / 回执 / 定稿 / 评价      | 26 / 6 / 16 / 3 / 4                        | 26 / 6 / 16 / 3 / 4                       |
| 导出 / 下载 / 通知 / 授权             | 2 / 2 / 62 / 1                             | 2 / 2 / 62 / 1                            |

### 工作台接手 E18

在同一联调机先用 PGPORT=55437 执行 `node scripts/phase-two.mts --serve`，工作台开发代理连本机 127.0.0.1:4311，使用 [合成身份与登录说明](phase-two.md#两端共用一套数据)。核对后停止进程，切换 PGPORT=55438 再运行 --serve，清缓存并重新登录。请勿把本机端口暴露到公网。使用自己本轮完整输出定位，勿复制别人的身份凭据。

- “恢复 · 双人裁定”中，demo-student 与 other 各查本人 chain-submit、chain-later。reviewer 取 comparison，旧定稿和修订均引用同两份提交，当前定稿为修订。教师分别导出 JSON，下载后与各自固定版本相同；演练脚本已实际下载，恢复时直接核对存储内容，避免增加下载记录。
- “恢复 · 固定答案”中，demo-student 按 chain-practice 查已发布反馈。teacher 查询成绩历史，初评、人工复核仍引用原稿，显式重批才使用修订稿。学生无权读取教师历史。备用旧样本 phase-submit-8 应仍为 0a56c8fc，当前草稿 829346a0。
- 两次连接均以同一条 HTTP 请求核对，不以缓存界面作证。记录时间、版本、状态码和截短 ID。客户端连接仍待工作台确认。

## D、E · 维护与验收索引

PASS 只表示表内后端范围。源代码均在 [src](src)，未说明的测试名均在 [server.test.ts](../../tests/server.test.ts)。旧版测试证据见 [phase-two](phase-two.md)。客户端与外部结果另列。

| 范围  | 主要入口与复跑线索                                                                                        | 结果与边界                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| BE-01 | contracts.ts、routes.ts、scripts/mock.mts；subscription contract、handoff.test.ts                         | PASS。OpenAPI 0.9.0、生成类型、既有样例与共用请求一致，未新增协议                                                                    |
| BE-02 | identity.ts、device-login.ts；device login、E01 E02                                                       | PARTIAL。独立会话、拒绝、撤销、过期、一次消费及生产隔离通过。正式微信路径待验                                                        |
| BE-03 | documents.ts、assignments.ts；V19、V02 V07                                                                | PASS。并发冲突分叉和历史回执保留，真实大文书编辑由工作台验证                                                                         |
| BE-04 | tasks.ts、invitations.ts、access.ts；V03 V15、V24 delegate                                                | PASS。三来源、补派、兼任、撤权、授权范围与旧入口受测。双群外部验证见 BE-09                                                           |
| BE-05 | review.ts、assignments.ts；E07 E14、V23 graph、two reviewers、--verify-final                              | PASS。竞争、争议、证据和修订可追溯，不代替页面确认版本复验                                                                           |
| BE-06 | validation.ts、共享 cutAgreement；segmentation.test.ts、reversed M、V03 research                          | PASS。80% 可人工确认，错误草稿可存可交，定稿和导出阻断。正式指南待验                                                                 |
| BE-07 | teaching.ts、matching.ts；V08 feedback、manual release protects、V08 V15、V22 V08、tests/matching.test.ts | PARTIAL。12 组权限、事件停采、固定答案与显式重批通过；规则匹配已补嵌套、方向、歧义与标签回归，尚未实现分项匹配率/学情分母，AI 为替身 |
| BE-08 | ai.ts；server-ai.test.ts、slow model work、V08 feedback                                                   | PARTIAL。无效引用、暂停、撤权和过期结果受测。真实模型效果、费用待验                                                                  |
| BE-09 | notifications.ts、wechat-token.ts、private-message.ts；wechat-token.test.ts、E12 late、restricted proof   | PARTIAL。续期替身、资格、两份提醒、迟到结果、失败重试通过。双群和真机送达待验                                                        |
| BE-10 | exchange.ts、diagram.ts；JSON and ZIP、V22 V08、--verify-final                                            | PARTIAL。历史下载授权、回导、两版 JSON 与跨库恢复通过。正式指南和工作台恢复读回待验                                                  |
| BE-11 | db.ts、migrations；016 to 017、postgres.test.ts、server-boundaries.test.ts、class of 60                   | PASS。校验和、防重、事务、边界及 180 份批派通过，未做生产压测                                                                        |

### 六项牵头场景

| 编号 | 后端已验证                                                                                                                              | 交接动作                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| E01  | 同人独立会话，竞态消费 200/410，单端退出后 401/200                                                                                      | 组长确认 DD-026 正式路线，保留生产隔离和旧生产会话重新登录要求 |
| E07  | 两连接下提交先得提交和回执各 1，关闭先各 0，epoch 1。重开保留旧定稿，旧提醒不能沿用                                                     | 两端刷新核对阶段与已交版本                                     |
| E13  | E10 E13 复用旧会话，读、历史、回执、通知、保存、提交、下载 403，版本、回执、提交、下载无增长。V14 主动另存仍可读                        | 两端清理失权详情，保留合法个人副本                             |
| E14  | 同操作重放返回原回执，不同版本重用相同号为 409 OPERATION_CONFLICT，后续草稿不变                                                         | 工作台按 history 中非空 operationId 找回，不能用草稿替换交付   |
| E18  | C 节两库、业务和发送状态逐项相同                                                                                                        | 工作台按 C 节先后连接对照                                      |
| E19  | V24 delegate 撤代建后旧读写 403。原任务 1、邀请 3、委派记录 1，所有者不变，代建关闭，上传和规范权限保留；兼任两份的提交与比对权限仍独立 | 工作台移除代建入口，不能误清兼任分派                           |

### 外部待验与接管

| 场景                   | 阻塞条件与接手人                   | 下一步及通过标准                                                                                                                                                                      |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 微信登录、双群私密邀请 | 组长与小程序端，正式资格、设备和群 | 真实换码后核对本人身份和异群拒绝。未核验不能降级为普通邀请。电脑确认只在隔离环境验证                                                                                                  |
| E12 订阅               | 小程序端与组长，模板弹窗及真机     | GET /subscriptions/config，用户接受后按实际副本、epoch 和模板 POST /subscriptions。A、B 均有站内记录，仅 A 收微信。403 清失权详情，409 刷新后由用户重新决定。站内已读不等于外部已送达 |
| E17 AI                 | 工作台与组长，获准材料、模型和预算 | POST /assignments/{id}/suggestions 和 /items/{item}/grade。核对调用次数、人工复核和历史，503 AI_PAUSED 后停止新请求，恢复后重新操作。无权 403，版本变化 409 不得写入旧结果            |
| 正式指南与恢复库       | 指南授权方、工作台                 | 验证获准文件及图示回导，按 C 节读回版本、定稿与评价，核对实际界面                                                                                                                     |
| 集成与发布             | 组长，审核通过后                   | 核对主线、复跑检查、确认生产禁用测试设备登录，由组长决定发布并观察真实令牌续期                                                                                                        |

异常只记录时间与时区、构建 SHA、路径模板、HTTP 状态、脱敏错误码、截短业务 ID 和期望/实测条数。由组长按时间核对服务器记录。不得提交真实账号、凭据、模型正文、微信请求全地址或数据库转储。
