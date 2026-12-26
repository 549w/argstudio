# ARG 后端与 Vue 发布

主线的服务端、工作台、共享包、构建配置或发布脚本有变动时，ARG checks 在隔离 PostgreSQL 上运行全仓检查，再由 `ops/source.sh` 仅打包构建所需源码、清单和锁文件。生产主机验证身份和摘要后，在独立目录运行 `ops/build-production.sh` 构建两端并离线装配服务端生产依赖。文档单独变更不发布。PR 仅运行检查。小程序和桌面安装包维持原流程。

## 服务器构建环境

管理员安装与工作流配套的 `ops/release.py` 到 `/usr/local/sbin/arg-release`。使用无登录权限的系统账号 `arg-build`，私有缓存目录 `/var/cache/arg-build` 由该账号持有，权限 0700。Node 位于 `/opt/arg/ad0f7da/node`，管理员在 `/opt/arg/toolchain` 安装与根清单一致的 pnpm 12.4.2。构建仅能写入临时工作目录、私有缓存及隔离的临时目录。systemd 限制内存 1152 MiB、CPU 150%、运行时间 850 秒。构建不加载生产环境文件。生成的压缩包继续由独立上传账号解包检查，再执行迁移审批、备份、切换和探针。修改构建输入时同步更新源码清单。

## 验收

在 Actions 查看对应提交的 verify 和 deploy。部署需要主线工作流短期身份和专用上传密钥。服务器校验包摘要、仓库、工作流路径、分支与运行序号。SSH 强制执行固定接收程序。主机密钥指纹变更须通过独立的管理员连接核实。禁止在日志中打印令牌或环境文件。

服务器管理员可执行以下只读检查。第一条应返回发布的完整提交号，第二条校验运行目录、三个未登录 API 的 401、线上首页及其直接引用的 JS 和 CSS。

```sh
readlink /opt/arg/current
sudo /usr/bin/python3 -I /usr/local/sbin/arg-release check
systemctl is-active arg-api nginx arg-recover.timer
```

## 故障处理

- 构建、身份、磁盘和解包检查失败时保留当前版本。在 Actions 查看失败步骤并修复。重新执行前确认目标仍是主线最新版本。
- 切换失败时恢复原链接并重启后端。异常中断后 arg-recover.timer 每分钟检查一次 pending 标记。恢复也失败时检查 arg-api 和 arg-recover 服务状态，保留现场，勿删除 pending。
- 手动回退到上一成功版本用 `sudo /usr/bin/python3 -I /usr/local/sbin/arg-release rollback`，随后重新验收。回退同时切换 API 和 Vue，期间 API 可能短暂不可用。主线仍须修复或撤回出错改动，避免下次发布重新带入。
- 现有迁移禁止改写。新增迁移需确认旧服务兼容升级后的数据库，再由服务器管理员把目标完整 SHA 写入 /opt/arg/approved-migrations 并重跑发布。切换前自动备份并检查备份目录。应用回退不恢复数据库，不兼容迁移需单独安排。备份保存在 /opt/arg，单独管理保留期。
- 迁移 022 归一化教学策略并移除旧键：升级后直接回退到更早服务时，旧服务缺少 `mode/grading/studentAI` 语义，且其策略写入不维护 `lesson_policy_history`。因此含 022 的数据库不要直接回滚应用；需要回退时先评估教学数据影响或恢复升级前备份。迁移 021、023–027 为附加表/列或索引，旧服务读写兼容；027 的待激活邀请对旧服务表现为已撤销邀请，不扩大权限。
- 保留 current 和 previous 对应的自动发布版本。初始版本 /opt/arg/ad0f7da 提供固定 Node 运行时，不能删除。低于 1200 MiB 可用空间暂停发布。运行时、受限接收程序、服务配置不随应用包更新。修改 ops/release.py 后由管理员复核并独立安装，先运行 `python3 ops/test_release.py`，需要 PyJWT 和 cryptography。

## 远程 MCP 与反向代理

同一域名需提供 HTTPS `/mcp` 及 OAuth 元数据。现有 nginx 将 `/api/` 去前缀转发到后端；新增以下同域位置并原样保留路径转发到 Nest（不额外改写前缀）：

```nginx
location = /.well-known/oauth-protected-resource { proxy_pass http://127.0.0.1:4311; }
location = /.well-known/oauth-protected-resource/mcp { proxy_pass http://127.0.0.1:4311; }
location = /.well-known/oauth-authorization-server { proxy_pass http://127.0.0.1:4311; }
location /oauth/ { proxy_pass http://127.0.0.1:4311; client_max_body_size 64k; }
location = /mcp { proxy_pass http://127.0.0.1:4311; client_max_body_size 512k; proxy_read_timeout 60s; }
```

服务端设置 `ARG_PUBLIC_ORIGIN=https://arg.imjhy.com`（与对外域名一致，用于 OAuth 资源/受众与发现文档）。浏览器授权页为 `/oauth/authorize`，客户端只需配置 `https://arg.imjhy.com/mcp`。`/mcp` 仅接受 POST，非浏览器客户端可不带 Origin；浏览器带 Origin 时只接受同源或 `ARG_ALLOWED_ORIGINS` 中的来源。日志与环境文件不得记录访问令牌、刷新令牌或授权码。

OAuth 令牌交换与撤销同时支持标准 `application/x-www-form-urlencoded`（可带 UTF-8 charset）和保留的 JSON 兼容请求；`/oauth/register`、`/oauth/consent` 与设备登录辅助接口使用 JSON。反代必须原样保留 `Content-Type`、`Authorization`、`Origin`、`MCP-Protocol-Version`、`WWW-Authenticate` 及 `Cache-Control: no-store`/`Pragma: no-cache`，不缓存 `/oauth/token` 与 `/mcp`，不将 `/oauth/` 或 `/mcp` 改写为 `/api/` 前缀。`/mcp` 上限 512 KiB、`/oauth/token`/`/oauth/revoke` 上限 64 KiB 已由服务端限制，代理层保持一致即可；授权页 HTML 由服务端带 CSP（内联脚本/样式、`frame-ancestors 'none'`）。

部署包含本轮代码与迁移 027（OAuth 客户端/授权归属、教学策略历史、分享场景可空邀请、开放邀请待激活状态）。旧迁移 001–026 未改写；本轮新增迁移 027 仅追加 `invitations.activated_at`（既有行默认为当前时间，旧服务读写兼容），并为待激活开放邀请建立部分索引。升级前按既有流程备份并验证，由管理员把目标完整 SHA 写入 `/opt/arg/approved-migrations` 审批迁移摘要后发布。本轮未修改生产 nginx、环境变量、数据库或域名配置；管理员上线时需核对以上转发项与 `ARG_PUBLIC_ORIGIN`。
