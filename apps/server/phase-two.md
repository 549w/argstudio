# 第二阶段后端联调记录

## 2026-12-21 主线与客户端进展

当前基线 36d2a5e，[契约 0.9.0](../../packages/contracts/README.md#订阅与通知)，数据库迁移 017。先备份再升级。016 之前的生产会话仍需重新微信登录。017 不会把旧的 allowed=true 转成推送授权。正式电脑登录待组长确认，公网 /sessions/device 保持 503，DD-026 仅在本机隔离环境试验。

- [组长复验记录](https://github.com/549w/argstudio/pull/11#issuecomment-7899664006)确认 #11、#10 已合入。0b448dc 让工作台切割提醒使用共享 cutAgreement。Chrome、Nest 和 PostgreSQL 已验证丢回包后重试只写一次、已解决争议不再阻断、多人定向练习去重及旧版 ZIP 回导。正式指南仍待授权。
- [平台交接](https://github.com/549w/argstudio/pull/11#issuecomment-7902429260)确认 0f2bd04 已启用统一自动续期，真实跨周期观察由组长负责。[截止通知交接](https://github.com/549w/argstudio/pull/11#issuecomment-7902739191)确认模板 28327 和迁移 017 已部署。无需发放手工令牌。手机首次成功换码、双群私密分享和真实收件需小程序端提供时间、状态和脱敏错误码，组长按时间查部署记录。不要提交密钥、登录码或完整抓包。
- [工作台 #12](https://github.com/549w/argstudio/pull/12) 的 89a934b 记录了同人独立会话、改期与重开、V8 回执、撤权后旧列表清除及同机两个 Electron 用户目录的离线分叉。该分支尚未合入本轮基线。下表保留首轮证据并单列后续复测，跨端结果不计入本轮后端独立实测。

## 2026-12-20 首轮环境

2026-12-20，Windows，Node 24.16.0、pnpm 12.4.2、PostgreSQL 17.5。主线 435c991，使用该提交的工作台和小程序服务层（各自最近修改 dec99c0、da7bb0d），未合入工作台 #10。后端契约 cb340f3，跨端测试 d304914，数据恢复 f61eca8，共享规则 a6eacf5，并发与教学 60327b2，身份隔离 f9ab9b2，契约样例 c4956b3。以下为首轮实测，原有路径见[前期记录](acceptance.md)。截图和录像待客户端真机走查。

## 两端共用一套数据

先按 [README](README.md) 安装、构建，使用独立本机数据库实例和全新的空库 arg_test。设置 PGUSER、PGPASSWORD 和实际 PGPORT。不要提供任何平台密钥，勿与正式数据库或带调度的服务共用。以下为 PowerShell，在根目录运行。

```powershell
$env:PGHOST='127.0.0.1'
$env:PGDATABASE='arg_test'
$env:ARG_TEST_PG='1'
$env:NODE_ENV='development'
$env:HOST='127.0.0.1'
pnpm --filter @arg/server migrate
node scripts/phase-two.mts --seed
node scripts/phase-two.mts --verify
node scripts/phase-two.mts --serve
```

- 每个空库仅 seed 一次，已含原有客户端场景。verify 会核对历史引用和重放的行数。serve 仅绑定 127.0.0.1:4311，进程内开启 WECHAT_DEVICE_LOGIN=isolated，关闭外部 AI，不运行定时投递。结束用 Ctrl+C。固定测试会话一小时有效，过期后换新空库复现。
- [契约与错误](../../packages/contracts/README.md)和[分支样例](../../packages/contracts/examples/phase-two.json)供适配。普通 Mock 仅覆盖设备登录关闭的响应。正向联调用上述服务。固定 Bearer 值 teacher、demo-student、other、reviewer、reviewer2、delegate、unrelated 分别用于教师、两名参与者、两名裁定者、待委派人和无关人。身份本身不授予任务权限。
- 手机服务层 POST /sessions/wechat 传 `{"code":"demo-code"}` 或 `{"code":"other-code"}`，只在该脚本映射到两名合成参与者。电脑用请求确认流程领取独立会话。禁止复制手机令牌。两端对照 /me 的 id。换人后清除旧列表。用任务、文书、分派和版本 ID 区分 t1 至 t4 同名样本。
- teacher 从 /tasks 找“劳务案 · 手机接收”，GET /tasks/{task}/invitations 应见定向、普通群和受限群三条。手机 GET /invitations 找定向入口，POST /invitations/{id}/accept 传 `{}`，电脑读取 /assignments/{id}，按当前基线保存、提交，手机重新拉取 /assignments 对照 submittedVersionId。受限项无有效证明不得改发普通邀请。
- “劳务案 · 恢复核对”用于只读核对。GET /operations/phase-submit-8 找提交，按 assignmentId 取 history，与 phase-save-9 的当前草稿区分。双裁定者共享任务，终稿保留所审提交。请在改变数据前完成恢复演练。

## 数据库复验

2026-12-20 在 435c991 上对空库连续迁移两次均止于 016.sql，migrations 共 16 条。旧库先备份，再按 README 迁移。升级 016 后旧会话标记 legacy，生产重新微信登录。以下步骤使用 PostgreSQL 同版本工具、独立的两个本机集群和仅含合成数据的空库，保持外部投递隔离。先在源库完成 seed，关闭联调客户端。备份放在仓库外，恢复目标须是另一实例的空库。

```powershell
$env:PGPORT='55437'
$baseline=node scripts/phase-two.mts --verify
pg_dump -Fc -f "$env:TEMP/arg-phase.dump" arg_test
# 由本机实例管理者重启源实例后再执行校验
node scripts/phase-two.mts --verify
$env:PGPORT='55438'
pg_restore --exit-on-error --no-owner -d arg_test "$env:TEMP/arg-phase.dump"
$restored=node scripts/phase-two.mts --verify
if ($LASTEXITCODE -or !$baseline -or $baseline -ne $restored) { throw 'Verify the restored references' }
```

本轮实际运行使用独立临时目录。逻辑备份 80320 字节，源库重启、第二实例恢复后两次输出与原记录逐项相同。下表标识截取前八位，每次运行会生成新值，比较同轮完整输出。

| 数据                          | 预期与实测                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------- |
| task 336f7c82 / copy a789615d | phase-submit-8 指向 4278e0e1，当前草稿 16252c9b                                  |
| 终稿 5d298d2b                 | epoch 3，保留所审提交 c5480817 和版本 cc954e0c                                   |
| 评价 20622550                 | 答案引用 5ae6bce4，报告引用的作答版本与提交一致                                  |
| 重放及权限                    | 无关人 403。版本 13、提交 3、定稿 1、评价 1、回执 7、通知 32，原提交重放前后相同 |

在构建出的 Nest 进程上，未配外部服务时设备登录及微信换码均返回 503。另在联调进程经 HTTP 实测手机换码、发起、核对、确认和领取均 200，第二次领取 410。手机接受后电脑保存并提交，手机读到同一提交版本。电脑退出后访问 /me 得 401，手机仍为 200。上述过程未操作真实微信或 Electron 窗口。

## 首轮完成矩阵与后续复测

复测入口为根目录 `pnpm check`，另在上述隔离库配置下运行 `pnpm exec vitest run tests/server.test.ts tests/server-boundaries.test.ts tests/segmentation.test.ts`。关联[原分工](../../docs/onboarding/server.md)、[设计验收](../../docs/design/sdd/review.md)。下表 PASS 仅指明确写出的后端检查，联合验收另表判定。

| 任务与设计                  | 后端证据和结论                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| BE-01 · V11                 | PASS。同源路由生成 OpenAPI 0.8.0 与类型，handoff 对照 Mock 和 Nest，含无管理权 403、设备关闭 503。新样例校验请求及响应，种子与恢复演练可重复。 |
| BE-02 · V10、11、24         | PARTIAL。登录来源、并发消费一次、到期、取消、拒绝、退出与生产隔离通过。DD-026 真机 BLOCKED。                                                   |
| BE-03 · V01、02、12、14、19 | PARTIAL。三来源锁定、规范版本、个人分叉与回执、撤权后仅保留主动另存通过。三类原始文书在实际编辑器的逐项回读待验。                              |
| BE-04 · V03、10、15、24     | PASS。定向与群邀请、多人补派、按类型、下一份、兼任权限、名单与委派分离、撤销重查受测。创建者或有效代理通过任务管理入口取得可分享邀请。         |
| BE-05 · V06、20–23          | PASS。切割转独立标注、争议证据和专家复核、并发定稿、旧稿与修订引用、改期和重新开放受测。沿用 cut、annotation 与意见类别。                      |
| BE-06 · V02、06、07         | PASS。切割提醒差异在 0b448dc 修复，#12 复测 80% 提醒可确认。错误嵌套可存可交，定稿与导出拒绝。                                                 |
| BE-07 · V08、13、14         | PARTIAL。固定答案、显式重批、录制开关、统计与反馈隔离通过。三种时机和两类批改在客户端的全部组合待验。                                          |
| BE-08 · V08、09             | PARTIAL。慢模型替身下可并发变更，回写重查会话、授权、答案和版本。外部模型 BLOCKED。                                                            |
| BE-09 · V10、15             | PARTIAL。私密凭据、跨邀请拒绝、退出和撤权、订阅重试及迟到回包通过。站内记录独立，外部重复送达仍可能发生。双群实测 BLOCKED。                    |
| BE-10 · V07、22             | PARTIAL。JSON、ZIP、嵌套关系、旧下载与撤权、逻辑恢复通过。正式指南及工作台真实图示待验。                                                       |
| BE-11 · V09、11             | PASS。模块边界与反例、旧库升级、两种锁顺序、慢模型与过期 ZIP 失败不覆盖新结果均通过。未测生产吞吐量。                                          |

单次本机观测，设置 ARG_REPORT_TIMING=1 后运行 `pnpm exec vitest run tests/server.test.ts --reporter=verbose --silent=false -t "class of 60|slow model|late ZIP"`。60 人各 3 份生成 180 个不同分派，分派约 44.4 ms，原请求重试约 6.6 ms，学情查询约 8.0 ms。重试 ID 一致，每篇返回 60 人。性能数值随环境变化。

## 联合验收与下一步

首轮环境同上。下表标注组长或 #12 的结果取自 12 月 21 日交接。每行左侧为已核对的预期与结果，右侧为需要对应负责人实际操作并补证的步骤。后端牵头 E01、07、13、14、18、19。全程保留同组提交号、请求状态和截短 ID，录屏时遮挡凭据和敏感正文。

| 编号 | 本端复测                                                                             | 联合状态与复测动作                                                |
| ---- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| E01  | 两端服务层同 id、独立会话，双轮询只有一次成功                                        | BLOCKED。三端在核准的微信路径用同人、重名两人各登录一次           |
| E02  | 手机接受后电脑按分派读取成功                                                         | PARTIAL。小程序实点普通、私密分享，工作台刷新                     |
| E03  | 同名任务待分派、补派、多份按 id 区分                                                 | PARTIAL。工作台分别选两份核对                                     |
| E04  | 重复接受返回原分派，过期和撤销受限                                                   | PARTIAL。手机重入旧卡片                                           |
| E05  | 版本与规范可回读                                                                     | PARTIAL。工作台导入、修改、重启后逐项比对                         |
| E06  | 提交 V8 再存 V9，手机进度仍是 V8                                                     | PARTIAL。工作台重交并在手机刷新                                   |
| E07  | 两条请求排队竞争，提交先得一份提交和回执，关闭先返回 409 且各零份。均已关闭、epoch 1 | PARTIAL。三端复测旧截止事件与重开后原定稿                         |
| E08  | 共享区间计数实测通过                                                                 | PARTIAL。工作台 #12 已实测 80% 下人工确认，双人完整路径待联合复核 |
| E09  | 依据变化及并发裁定未覆盖旧稿                                                         | PARTIAL。组长已验证争议闭合，#12 已查旧依据 409，署名仍需对照     |
| E10  | 答案版本和作答版本独立，另存与历史不泄露答案                                         | PARTIAL。工作台核对作答、重批和历史                               |
| E11  | 发布前本人导出无答案，不能读他人评价                                                 | PARTIAL。组长已验多人再练习去重，跨端学情待复核                   |
| E12  | 私密证明、退订和迟到结果用适配器替身复测                                             | BLOCKED。小程序真机查授权、送达、落地三项                         |
| E13  | 撤权后读旧回执、旧通知和继续操作受阻，未新增成果                                     | PARTIAL。三端保留旧页面，撤权后重试                               |
| E14  | 同基线冲突留分支，原操作重放无重复提交                                               | PARTIAL。组长已验丢回包后仅写一份，#12 查回 V8，待同库核对        |
| E15  | 仅验证服务端分叉恢复                                                                 | PARTIAL。#12 同机双目录已验，第二台实体机与 macOS 待验            |
| E16  | 导出版本、历史下载、回导与撤权通过                                                   | PARTIAL。组长已验旧版 ZIP 回导，正式指南待验                      |
| E17  | 替身验证暂停、慢响应与过期引用                                                       | BLOCKED。工作台和后端用授权材料重做暂停与人工复核                 |
| E18  | 上述重启及跨实例逻辑恢复 PASS                                                        | PARTIAL。工作台连接恢复实例对照历史与当前版本                     |
| E19  | 代建归属保留，撤销后管理列表 403                                                     | PARTIAL。#12 委派撤销后旧入口 403 且清空三条邀请，待对照同库条数  |
| E20  | 主动另存可保留，未另存者撤权后不可读                                                 | PARTIAL。工作台核对个人库来源及签名                               |

### 切割差异复测

435c991 上 labor.json 前五段与前四段加第六段，本机一般比对为 66.67%，服务端切割为 80%。自 0b448dc 起切割提醒走共享规则。前例应提示且可人工确认，前五段与前四段为 8/9 不提示，双空返回 null 并提示。一般内容比对仍独立。见[边界用例](../../tests/segmentation.test.ts)。
