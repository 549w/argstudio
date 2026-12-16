# ARG 后端

NestJS 和 PostgreSQL 提供一套 HTTP API。接口入口见 [OpenAPI](../../packages/contracts/openapi.json) 和 [TypeScript 类型](../../packages/contracts/api.d.ts)。业务职责按 [设计说明书](../../docs/design/sdd/architecture.md) 划分。[验收记录](acceptance.md) 区分了实际服务、替身和未验证部分。

## 从空库启动

在仓库根目录运行命令。使用 Node 24.14 以上的 24 系列或 26、pnpm 12.4.2、PostgreSQL 17 及以上。用独立数据库账号和已创建的空数据库，迁移账号需要建表权限。配置项见 [.env.example](.env.example)。通过进程环境或 Node 的 `--env-file` 注入，启动命令不会自动读取文件。

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/server build
pnpm --filter @arg/server migrate
pnpm --filter @arg/server start
```

开发时可用 `pnpm --filter @arg/server dev`。默认只监听 127.0.0.1 的 4311 端口。Mock 使用 4310。浏览器开发代理转到前者即可切换服务。请求为 JSON，认证头使用 `Authorization: Bearer <token>`。单次请求上限 10 MB，含 Base64 开销。请勿在公开环境启用联调身份。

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

- 个人或组织库通过 POST /documents 创建，GET /documents/{copy} 读取当前版和历史。POST /uploads 保存私有 PDF、Word 或文本原件。文书正文提取、人工校正由工作台负责。上传的二进制文件本身不会变成可编辑题面。
- POST /tasks 一次发布并锁定规范。materials 的 from 可选 document、library + version、assignment + version 或 item + decision。targets 按 actor、duty 和可选 kind 筛选。追加文书使用 /tasks/{task}/items，补派及教师确认再练习使用 /tasks/{task}/invitations。列表按 taskId、organizationId 与分派 id 核对，不能依赖同名标题。GET /invitations 读取待接邀请。
- GET /tasks/{task}/progress 获取逐文书 epoch。POST /items/{item}/schedule 调整或关闭提交。裁定者从自身分派的 /comparison 取得有效提交与当前定稿，保存裁定副本后，以 epoch、targets、expectedFinal、version、reason 提交 /decisions。目标变化后重新比较。工作流的切割统一仅带入边界，原稿可查。要素、关系与图示的复核意见由 /reviews 分类记录。
- 教学在创建时指定 teaching 并为每题提供 answer。/items/{item}/policy 修改策略，/answer 换答案，/grade 显式重批或写复核意见，/release 手动公开。学生只从本人分派的 /feedback 获取获准结果。规则批改在提交事务内运行，AI 批改在首次获准查询或教师主动批改时调用。/events 采集过程，/items/{item}/replay/{copy} 提供事件、缺号及版本。/tasks/{task}/learning 提供班级与个人明细，客户端可按 metadata 筛选。
- POST /exports 固定 entries 和 format，POST /exports/{job}/build 生成，GET /exports/{job} 返回状态，POST /exports/{job}/download 再鉴权并登记。当前为显式两步生成，进度为 0 或 100。单 JSON 用于结构交换。批量 ZIP 需要受控 GUIDE_DIR 下的版本号.json 和版本号.docx，前者须与 notation 一致，后者由负责人提供获准原件。包中含清单、逐份 JSON、Excel 和版本指南。图像由工作台渲染，未接收前端图片装配。POST /imports 接受 document 或 zip 的 Base64，创建独立文书。

## 身份与外部服务

- 内部账号由管理端预置 people.id、display。微信登录仅匹配经核验的 people.wechat，格式为应用 ID、冒号、OpenID。仅配置 WECHAT_APP_ID 和 WECHAT_APP_SECRET 后开放 code 校验。未绑定时拒绝，不能按显示名合并。正式扫码及跨端绑定路线待负责人确认。
- 只有用户订阅且服务端配置 WECHAT_ACCESS_TOKEN、WECHAT_TEMPLATE_ID、WECHAT_TEMPLATE_FIELD 时才尝试微信投递。短效令牌由部署侧管理。模板字段和落地页待真机核对。通知失败保留站内记录，定时任务按当前截止与 epoch 检查。对话内容、原文及答案不放入推送。
- AI_ENABLED 默认关闭。负责人批准后配置 HTTPS 的 AI_URL（兼容 Chat Completions 的完整路径）、AI_MODEL、AI_API_KEY 和 AI_APPROVED_SHA256（逗号分隔的获准原文 UTF-8 摘要，批准范围须含相应标注及答案）。配置 AI_PAUSE_FILE 后，创建该文件即可暂停新调用。凭据、真实语料及指南均不要提交。建议需经人确认，AI 不写最终版本。

## 数据归属和恢复

身份与空间维护 people、sessions、spaces、members、join_codes。文书维护 library、library_writes、revisions、notations、uploads。协作维护 tasks、cases、invitations、assignments、submissions、operations、decisions、reviews。教学维护 lessons、grades、events。通知与交换维护 notices、subscriptions、exports、downloads。跨模块 SQL 读写清单见 [边界测试](../../tests/server-boundaries.test.ts)。SQL 静态检查仅覆盖当前查询写法，仍须在评审时检查权限和参数绑定。

迁移按文件名排序，事务内串行并校验历史文件摘要。加新迁移，避免改写旧文件。升级前备份，恢复到另一空库核对，原库留存到验证完成。以下为同一 PostgreSQL 实例下使用客户端工具的参考操作，备份文件需置于受控目录。

```sh
pg_dump -Fc -f arg.dump arg
createdb arg_restore
pg_restore --exit-on-error --no-owner -d arg_restore arg.dump
```

恢复后检查 migrations、revisions、submissions、decisions 的引用，切到隔离端口，核对回执及当前 head，确认旧请求重放不会重复提交。正式切换前按策略作废旧会话并隔离外部通知。演练实际使用停库后的数据目录副本，未执行上面的逻辑备份命令。

## 契约维护

修改路由、Zod 请求定义和 src/contracts.ts 响应映射后，在根目录运行以下命令。原八个联调操作的定义保留在 OpenAPI 中。其余路由从服务端生成，客户端只依赖公共类型。

```sh
pnpm --filter @arg/server contracts
pnpm exec prettier --write packages/contracts/openapi.json
pnpm contracts:generate
pnpm check
```
