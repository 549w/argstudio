# ARG 桌面宿主

从仓库根目录构建并启动同一套工作台。

```sh
pnpm install --frozen-lockfile
pnpm --filter @arg/workbench build
pnpm --filter @arg/desktop start
```

第一次启动时 Electron 可能下载当前平台的运行时。运行 `pnpm --filter @arg/desktop exec install-electron` 可以在启动前完成下载。打包命令为 `pnpm --filter @arg/desktop pack`，输出目录是 `apps/desktop/release`。在 Windows 和 macOS 各自运行 `pnpm --filter @arg/desktop dist` 可构建对应平台的安装包。 macOS 签名与发布凭据由负责人管理。

## 离线与联调

- 用空白用户目录启动后，无需登录即可导入、编辑和保存本机文书。退出后重新启动，从“最近打开”恢复。工作台在界面上显示本机保存状态，文件按账号隔离存入 Electron 用户数据目录下的 `libraries`。
- Mock 联调渲染器用 `pnpm --filter @arg/workbench build --mode arg-demo`，宿主使用 `ARG_DESKTOP_API_BASE=http://127.0.0.1:4310`。真实隔离 Nest 联调可使用默认构建，并在宿主进程设置 `ARG_DESKTOP_API_BASE=http://127.0.0.1:4311`。在工作台发起 Electron 设备确认并核对六位码。正式环境仍由后端控制是否开通。
- 离线分叉联调使用两个独立的 Electron 用户目录和同一测试身份。两边先打开同一版本再断网各自修改并保存。A 上线先同步，B 上线保留冲突草稿，重启后仍可从本机文书打开。
- 登录联调账号后，选择个人设备可在联网时自动上传已经关联分派的修改。公用设备可用“云端保存”逐份同步。独立本机文书的账号绑定和上传等待对应接口。
- [main.cjs](main.cjs) 负责窗口、资源加载、按账号的原子文件保存和加密会话存储。[preload.cjs](preload.cjs) 仅向工作台暴露本机文书库读写与登录会话读写能力。登录会话使用 Electron `safeStorage` 加密后写入用户数据目录 `session.bin`；系统安全存储不可用时不写明文，只在当前进程内存中保留会话。退出或服务端返回 401 时清除。
