# 手机接受邀请，电脑继续标注

**契约迁移提醒。** 以设计基线 DD-015 和最新三端交接为准。旧样例的 `space` 为待移除字段，不能用来展示、授权或定位分派。后端与两端一起更新定义、类型、Mock 和断言。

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
- [劳务案](../../docs/design/examples/labor.json)展示已标注内容。初始分派清空标注、关系和布局。区间按 Unicode 码点从零计，左闭右开。关系可引用另一关系，草稿空端点用 null。结构校验不能代替定稿与导出前的语法诊断。

[完整请求与断言](../../tests/handoff.test.ts)可用 `pnpm exec vitest run tests/handoff.test.ts` 独立运行。

后端牵头维护公共 API，工作台和小程序两位负责人共同设计、验证。按本次分工连续完成实现、自测和可用的联调。首个场景只用于串通各端，无需逐接口、逐页面或逐阶段等批准。见[接口协作](../../docs/collaboration.md#接口协作)。

## 后端联调增量

沿用上方身份。GET /me 返回 id 和 displayName，跨端按 id 识别用户。GET /notifications 返回站内事件及 taskId、assignmentId，点击后重新获取授权。邀请及分派增加 inviter、role、organizationId、stage、closed、deadline。个人空间 organizationId 为空，deadline 为空表示手动结束。分派的 submittedVersionId 独立于当前 versionId，未交时为空。Mock 仅演示劳务案和固定身份。
