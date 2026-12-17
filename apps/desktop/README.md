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
- 本地联调时运行 `pnpm --filter @arg/workbench build --mode arg-demo`，启动桌面前设置 `ARG_DESKTOP_API_BASE=http://127.0.0.1:4310`，另开终端运行 `pnpm mock`。宿主转发同源 `/api`。正式包使用默认构建，电脑端微信登录待服务端接入。
- 登录联调账号后，选择个人设备可在联网时自动上传已经关联分派的修改。公用设备可用“云端保存”逐份同步。独立本机文书的账号绑定和上传等待对应接口。
- [main.cjs](main.cjs) 负责窗口、资源加载和按账号的原子文件保存。[preload.cjs](preload.cjs) 仅向工作台暴露本机文书库读写能力。
