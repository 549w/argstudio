# ARG 运维与发布脚本

公开仓库的 CI（`.github/workflows/check.yml`）运行增量历史检查、隔离 PostgreSQL 上的 `pnpm check`、运维测试和小程序类型检查，权限为 `contents: read`，不持有部署密钥、不上传制品、不发布、不引用 Secrets。生产发布改由受控私有环境或服务器侧按**已核验提交**执行，权限与配置全部位于仓库外；本目录的 `source.sh`、`deploy-from-checkout.sh`、`build-production.sh`、`site-config.mjs`、`release.py` 供管理员复用。公开仓库不含部署工作流、SSH 主机信息、上传密钥或真实域名。

## 隐私放行门禁（仓库外本地规则）

- 公开检查：`pnpm run privacy:check`（即 `node scripts/privacy-check.mjs`）只使用通用检测器，覆盖已跟踪 HEAD/暂存/未暂存/未跟踪文件、忽略项列出、二进制/图片/PDF/Office/压缩包/视频分类、人工复核哈希清单、超长行/大文件/编码拆分与禁止路径。不读取任何个人规则或私人凭据。
- 私有放行：维护者在**仓库外**创建 JSON 规则文件（建议路径 `/etc/arg/privacy-local-rules.json`，`chmod 600`，仅本人/发布账号可读），格式：

```json
{
  "version": 1,
  "rules": [
    { "id": "synthetic-example", "pattern": "SYNTHETIC_[A-Z_]{8,}" }
  ]
}
```

  示例仅使用虚构模式；真实规则不得写入仓库、PR 或公开 CI。规则文件必须位于仓库外、为非符号链接普通文件且组/其他用户无任何权限，否则检查失败。通过 `ARG_PRIVACY_LOCAL_RULES=/etc/arg/privacy-local-rules.json node scripts/privacy-check.mjs --repo . --require-local-rules`（发布前另加 `--history`）加载；未指定 `--local-rules` 或 `--require-local-rules` 时公开 CI **不会**读取该环境变量。缺失、权限过宽、位于仓库内或格式错误都会以非零状态阻断，不会回退为通过。
- 轮换：更新规则时直接编辑仓库外文件并重新运行私有放行命令；确认旧规则失效、新规则命中的虚构反例与真实候选均符合预期。规则文件不进入 Git，也不随发布包分发。
- 人工复核清单：`.github/privacy-review.json` 仅登记公共二进制对象的哈希、类别、`status: reviewed` 与理由；修改对象后旧哈希失效，必须重新核对并登记，否则 `manual-review-required` 阻断。历史中存在但已从工作树删除的旧验收附件不会自动通过。

## 发布脚本

- `ops/deploy-from-checkout.sh <verified-sha> <out.tar.gz>`：在受控构建主机上运行。要求 GitHub CLI 具备只读代码与 Actions 读取权限。校验检出 `HEAD` 等于已核验提交且工作树干净，打包前后两次确认该提交仍为指定仓库 main 最新版本且最近一次 push 检查成功，运行通用 + 仓库外本地规则的隐私检查，按 `ops/source.sh` 白名单打包，再扫描实际发布包。公开 CI 不调用。
- `ops/source.sh <bundle.tar.gz>`：只打包构建所需源码、清单和锁文件（不含测试记录、文档草稿、私有配置）。
- `ops/build-production.sh`：在独立构建目录运行，构建服务端与 Web，并产出可切换的生产包。默认使用 `/var/cache/arg-build/store` 离线/缓存依赖，可用 `ARG_BUILD_STORE_DIR` 指向构建账号持有、权限 `0700` 的私有 pnpm store。**国内自有生产 Web 构建强制要求站点备案配置**：默认读取 `/opt/arg/site-config.json`（可用 `ARG_SITE_CONFIG_FILE` 指定路径），格式只允许公共字段 `{"icp": "省份+ICP备+数字+号"}`，不接受空白、非法、占位值或额外字段。校验发生在安装依赖和写入输出之前；失败时不会产出新包，旧服务不受影响。`apps/workbench/vite.config.ts` 在 `ARG_RELEASE=1` 时再次强制校验注入值，直接绕过脚本也不会产出无备案或非法备案的构建。构建后由 `ops/site-config.mjs --verify-dist` 校验产物。该配置只向访客展示备案文本，禁止放入任何密钥或环境文件。
- `ops/site-config.mjs`：`<config.json>` 输出已校验备案号；`--verify-dist <dir> <icp>` 解析 `index.html`，要求存在应用挂载点与入口脚本，只递归跟踪实际引用的 JS/CSS 模块（含动态导入与 CSS `@import`），剥离注释后要求可执行 JS 中命中配置备案号，拒绝仅注释、空白首页、未引用脚本/陈旧文件、混合或错误备案号、缺失资源与目录逃逸；`--verify-absent <dir>` 要求默认构建所有文本资产不含任何备案号。
- `ops/release.py`：管理员安装到应用发布树外（例如 `/usr/local/sbin/arg-release`）。它从服务器私有 `release-config.json`（默认 `/opt/arg/release-config.json`，可用 `ARG_RELEASE_CONFIG` 指定）读取部署参数：`repository`、`repository_id`、`ref`、`workflow_path`、`site_host`；不含任何个人域名或账号默认值。支持服务器侧 `deploy-local <bundle> <sha>`（以及保留的受控上传模式）。两者都必须满足：
  - `/opt/arg/approved-commit` 内容严格等于待部署的 40 位完整 SHA（管理员审核 CI 结果与提交后写入）；旧提交、旧工作流重跑或其他提交一律拒绝。
  - 两条入口均需独立批准的 `approved-bundle`，缺失、提交号不符、包摘要不符均拒绝。完成或撤销批准后由管理员移走审批文件，避免重复使用。
  - 上传/本地运行序号严格递增（`/opt/arg/last-run`），重复运行号被拒绝。
  - 构建脚本与提交前校验一致；`verify_web_filing` 解析首页并递归核对实际引用的可执行模块；切换后探针逐字节核对线上首页、全部递归引用资源与构建产物一致，并核对线上脚本包含站点备案号，同时检查 API 未登录返回 401。任一步失败都会恢复旧版本链接并重启旧服务。
  - 迁移只追加：前后迁移哈希必须满足旧集合为子集；新增迁移需管理员审核兼容性后把完整 SHA 写入 `/opt/arg/approved-migrations`，切换前通过 `pg_dump` 备份并校验备份；应用回滚不恢复数据库。
  - 关键操作写入 `/opt/arg/deploy.log`（UTC 时间、事件、SHA、摘要、运行序号或失败类型/消息；不写令牌）。
- 通用开发与第三方自托管不需要 `ops/build-production.sh`：直接运行 `pnpm --filter @arg/workbench build` 即可，默认不显示备案项；如需展示自管站点的备案号，请以 `ARG_RELEASE=1 VITE_ARG_SITE_ICP=<真实备案号> pnpm --filter @arg/workbench build` 构建自有 Web（加载时强制校验；仅读取该单一变量，不注入整份环境）。桌面端与小程序不继承站点备案配置。

## 从旧自动部署迁移与合并顺序

原 `main` 的 `.github/workflows/check.yml` 含推送 `main` 后自动打包并 SSH 上传部署的任务，使用 `ARG_UPLOAD_KEY`、OIDC 与固定主机信任。候选整改删除部署任务与仓库内主机公钥，改为上述服务器侧路径：

1. 合并顺序：正常合并本分支到原仓库 `main` 时，合并提交采用候选版 `check.yml`（仅只读检查、无部署任务），因此合并本身不会触发自动部署。不要先合并单独的“只删部署任务”中间提交再去掉保护，也不要通过空提交或强制推送改写旧工作流历史。
2. 旧工作流重跑：历史提交仍保留旧部署任务，具备权限者可能重跑旧运行。服务器侧现在要求 `/opt/arg/approved-commit` 精确匹配待部署 SHA 且运行序号严格递增，旧运行无法在新流程下自动发布；上线切换前仍建议负责人按决策清单撤销旧的 `ARG_UPLOAD_KEY`、清理旧 Actions Secret 与旧制品（本轮不修改 GitHub 配置）。
3. 生产发布步骤（全部由管理员在授权后执行，本轮不执行线上操作）：
   - 在受控构建主机检出同一原仓库的已核验提交（干净工作树），设置 `ARG_RELEASE_REPOSITORY=owner/repo` 和仓库外 `ARG_PRIVACY_LOCAL_RULES`（`0600`），运行 `ops/deploy-from-checkout.sh <sha> /secure/arg.tar.gz`，记录退出码与包摘要。
   - 通过可信独立渠道核对打包端打印的提交号和包 SHA-256，在服务器用 `sha256sum /secure/arg.tar.gz` 再验一次。核对 CI、主线版本与人工评审后，将打包端输出的 `<完整提交号> <包 SHA-256>` 一行写入 `/opt/arg/approved-bundle`。不得仅根据收到的文件自行生成批准记录。另写入 `/opt/arg/approved-commit`（及必要时 `/opt/arg/approved-migrations`）。
   - 在服务器以 root 运行 `sudo /usr/bin/python3 -I /usr/local/sbin/arg-release deploy-local /secure/arg.tar.gz <sha>`；检查输出与 `/opt/arg/deploy.log`、`readlink /opt/arg/current`、`arg-release check`。
   - 若失败或需回退：运行 `sudo /usr/bin/python3 -I /usr/local/sbin/arg-release rollback`，再执行 `arg-release check` 并在隔离预览验证真实 DOM；保留 `/opt/arg/deploy.log`、`pending` 标记与备份，不删除现场。
4. 回滚演练（离线）：`python3 ops/test_release.py` 覆盖失败切换恢复、异常中断恢复、手动回滚、备案结构反例、审批门禁与迁移备份；正式发布前在服务器用虚构配置重复演练并记录结果。不得以删除部署能力代替上述流程。

## 服务器构建环境（参考部署）

管理员安装 `ops/release.py` 到服务器发布树外。使用无登录权限的系统账号 `arg-build`，私有缓存目录 `/var/cache/arg-build` 由该账号持有，权限 `0700`。构建仅能写入临时工作目录、私有缓存及隔离的临时目录。systemd 限制内存 1152 MiB、CPU 150%、运行时间 850 秒。构建不加载生产环境文件，只读取无敏感内容的站点配置。生成的压缩包由独立上传账号解包检查，再执行迁移审批、备份、切换和探针。修改构建输入时同步更新 `ops/source.sh` 清单。

## 服务器私有配置

首次部署前由服务器管理员创建（均在公开仓库之外）：

```json
// /opt/arg/release-config.json
{"repository":"<owner/repo>","repository_id":"<numeric id>","ref":"refs/heads/main","workflow_path":".github/workflows/<private-deploy>.yml","site_host":"<your-host>"}
```

```json
// /opt/arg/site-config.json —— 仅公共站点展示值，对访客公开；权限需可被 arg-build 读取
{"icp":"<真实备案号>"}
```

```text
/opt/arg/approved-bundle      # 完整提交号和包 SHA-256，空格分隔，root 所有，0600
/opt/arg/approved-commit      # 管理员审核后写入的 40 位提交 SHA，root 可读写，0600
/opt/arg/approved-migrations  # 仅含新增迁移且已审核时写入同一 SHA，0600
/opt/arg/deploy.log           # 发布审计日志，root 0600
```

`release-config.json` 描述发布身份；公开仓库不包含部署工作流、SSH 主机密钥、上传密钥或真实域名。`site-config.json` 仅保存备案号，不要放入任何令牌、密码或整份环境文件。

## 验收与回滚

服务器管理员可执行以下只读检查：

```sh
readlink /opt/arg/current
sudo /usr/bin/python3 -I /usr/local/sbin/arg-release check
systemctl is-active arg-api nginx arg-recover.timer
```

`arg-release check` 验证 API 运行目录、三个未登录 API 的 401、线上首页与全部递归引用资源字节一致，以及线上脚本含配置的备案号。缓存或代理返回旧资源时探针会失败并触发恢复旧版本，因此缓存更新可在切换前被拦截。

- 构建、身份、提交审批、磁盘、备案配置、产物或探针检查失败时保留当前版本。修复后重试并确认目标仍是已核验提交。
- 切换失败时恢复原链接并重启后端。异常中断后 `arg-recover.timer` 每分钟检查一次 pending 标记。恢复也失败时检查 `arg-api` 与 `arg-recover` 服务状态，保留现场，勿删除 pending。
- 手动回退到上一成功版本使用 `sudo /usr/bin/python3 -I /usr/local/sbin/arg-release rollback`，随后重新验收。回退同时切换 API 和 Web，期间 API 可能短暂不可用。主线仍须修复或撤回出错改动，避免下次发布重新带入。
- 现有迁移禁止改写。新增迁移需确认旧服务兼容升级后的数据库，再由服务器管理员把目标完整 SHA 写入 `/opt/arg/approved-migrations` 并重跑发布。切换前自动备份并检查备份目录。应用回退不恢复数据库，不兼容迁移需单独安排。备份保存在 `/opt/arg`，单独管理保留期。
- 修改 `ops/release.py` 后由管理员复核并独立安装，先运行 `python3 ops/test_release.py`（离线单测无需 PyJWT；线上验签还需部署 `PyJWT` 与 `cryptography`），并用虚构值验证备案配置缺失/非法/占位阻断与回滚。

## 隔离预览验证（不接触生产凭据）

1. 将候选生产包解包到隔离临时目录，静态运行 `node ops/site-config.mjs --verify-dist <web-dir> <虚构备案号>` 与 `--verify-absent <default-dist>`。
2. 对真实构建产物启动本机静态预览（只绑定 `127.0.0.1` 随机端口），用系统 Chrome 打开首页、登录态、试用与编辑器路由，验证 DOM 中备案链接**恰好可见一次**、文本正确、`href=https://beian.miit.gov.cn/`、`rel=noopener noreferrer`、未被 CSS 隐藏；再验证默认无备案构建完全不显示链接/空位。
3. 对空白首页 + 未引用脚本仅注释含备案号、错误备案号、缺少模块、旧资源、失败回滚，使用 `ops/test_release.py` 与 `tests/site-filing.test.ts` 的反例离线验证；线上预览需等待授权，本轮不执行。

## 远程 MCP 与反向代理

同一域名需提供 HTTPS `/mcp` 及 OAuth 元数据。现有 nginx 将 `/api/` 去前缀转发到后端；新增以下同域位置并原样保留路径转发到 Nest（不额外改写前缀）：

```nginx
location = /.well-known/oauth-protected-resource { proxy_pass http://127.0.0.1:4311; }
location = /.well-known/oauth-protected-resource/mcp { proxy_pass http://127.0.0.1:4311; }
location = /.well-known/oauth-authorization-server { proxy_pass http://127.0.0.1:4311; }
location /oauth/ { proxy_pass http://127.0.0.1:4311; client_max_body_size 64k; }
location = /mcp { proxy_pass http://127.0.0.1:4311; client_max_body_size 512k; proxy_read_timeout 60s; }
```

服务端设置 `ARG_PUBLIC_ORIGIN=https://<your-host>`（与对外域名一致，用于 OAuth 资源/受众与发现文档）。浏览器授权页为 `/oauth/authorize`，客户端只需配置 `https://<your-host>/mcp`。`/mcp` 仅接受 POST，非浏览器客户端可不带 Origin；浏览器带 Origin 时只接受同源或 `ARG_ALLOWED_ORIGINS` 中的来源。日志与环境文件不得记录访问令牌、刷新令牌或授权码。

OAuth 令牌交换与撤销同时支持标准 `application/x-www-form-urlencoded`（可带 UTF-8 charset）和保留的 JSON 兼容请求；`/oauth/register`、`/oauth/consent` 与设备登录辅助接口使用 JSON。反代必须原样保留 `Content-Type`、`Authorization`、`Origin`、`MCP-Protocol-Version`、`WWW-Authenticate` 及 `Cache-Control: no-store`/`Pragma: no-cache`，不缓存 `/oauth/token` 与 `/mcp`，不将 `/oauth/` 或 `/mcp` 改写为 `/api/` 前缀。`/mcp` 上限 512 KiB、`/oauth/token`/`/oauth/revoke` 上限 64 KiB 已由服务端限制，代理层保持一致即可；授权页 HTML 由服务端带 CSP（内联脚本/样式、`frame-ancestors 'none'`）。

### 浏览器放行检查

构建机及发布机需安装 Chromium 和中文字体。构建机可使用 CHROME_PATH 指向 Chrome。生产发布机需提供 /usr/bin/chromium、可用的浏览器沙箱，以及可执行 Node 的 arg-build 非特权账户。首次升级先由管理员把审核过的 ops/verify-filing.mjs 安装到 /usr/local/lib/arg/verify-filing.mjs，文件和父目录仅允许管理员写入。先在隔离环境验证当前包和回滚包。未安装检查器或浏览器会阻断发布。

两条打包路径都在静态检查后启动独立浏览器。服务器在切换当前版本指针前对最终解包目录再执行一次管理员安装的检查器，手动回滚同样检查。浏览器只访问临时本地预览，验证入口及任务、文书路由在未登录状态下呈现唯一、可见、链接正确的备案项。此检查不代替登录后的多角色验收与上线后的线上探针。

源码目录没有 Git 元数据时，默认 repo 模式跳过安装的 node_modules；发布制品仍用 --archive 单独全量检查。--history 仅可用于非浅克隆且有提交的 Git 仓库。私有规则文件必须有至少一条有效规则。
