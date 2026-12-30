# ARG 桌面宿主

从仓库根目录构建并启动同一套工作台。

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/workbench build
pnpm --filter @arg/desktop start
```

第一次启动时 Electron 可能下载当前平台的运行时。运行 `pnpm --filter @arg/desktop exec install-electron` 可以在启动前完成下载。打包命令为 `pnpm --filter @arg/desktop pack`，输出目录是 `apps/desktop/release`。在 Windows 和 macOS 各自运行 `pnpm --filter @arg/desktop dist` 可构建对应平台的安装包。 macOS 签名与发布凭据由负责人管理。

## 云端联调与验收

- 正式工作台使用统一云端文书模型（DD-066）：首次启动进入欢迎页，通过微信小程序扫码确认登录后读取云端文书；断网或保存失败时暂存未确认编辑，联网或同账号重开自动核对回执与基础版本后补存。暂存数据按账号隔离保存于 Electron 用户数据目录下的 `pending`，不构成本地文书库或离线模式。主进程按账号串行执行暂存记录的保存、精确操作号/窗口清理与清空，避免多窗口并发整批覆盖。当前应用界面一次只打开一个主窗口（macOS 激活时在无窗口时重新打开），跨窗口持久化并发语义由主进程 IPC 验收覆盖。
- Mock 联调渲染器用 `pnpm --filter @arg/workbench build --mode arg-demo`，宿主使用 `ARG_DESKTOP_API_BASE=http://127.0.0.1:4310`。真实隔离 Nest 联调可使用默认构建，并在宿主进程设置 `ARG_DESKTOP_API_BASE=http://127.0.0.1:4311`（本地回环 HTTP 可用任意空闲端口）。在工作台发起 Electron 设备确认并用手机确认。正式环境仍由后端控制是否开通。
- 需要独立用户目录和测试配置时设置 `ARG_DESKTOP_USER_DATA=/absolute/isolated/dir`，避免接触日常会话和业务缓存；`ARG_DESKTOP_DOWNLOAD_DIR` 可把下载导出文件定向到隔离目录。实际运行验收脚本：`node scripts/electron-acceptance.mts`（需先构建工作台并连接隔离 `arg_test` PostgreSQL，自动启动临时服务并在独立用户目录操作真实 Electron 窗口）。
- [main.cjs](main.cjs) 负责窗口、资源加载、按账号的原子文件保存、IPC 来源校验（仅主框架 `arg://workbench/`）、原生菜单（保存当前版本、版本历史、前进后退）和加密会话存储。[preload.cjs](preload.cjs) 仅向工作台暴露本机暂存读写、登录会话读写和菜单命令订阅能力。登录会话使用 Electron `safeStorage` 加密后写入用户数据目录 `session.bin`；系统安全存储不可用时不写明文，只在当前进程内存中保留会话。退出或服务端返回 401 时清除。
- 登录后不提供已清理的旧版本机文书迁移或本地文书库入口；导出与导入仍由工作台文件对话框完成，外部链接交给系统浏览器打开。
