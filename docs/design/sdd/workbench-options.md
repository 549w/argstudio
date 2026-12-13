# 工作台技术路线评审 01

2026-12-13 · DD-033 / T-06 · 候选分析，未批准选型，未安装或运行框架。返回[体系结构 §5.2](architecture.md#52-技术选型评审)。

## 推荐优先验证的组合

以 Vue 3、TypeScript、Vite 实现一套工作台。浏览器直接运行，桌面用 Electron 加载同一前端构建产物。默认三栏，优先用 Dockview 验证自由停靠，独立维护文书身份与路径。论证画布优先比较 Vue Flow 和 X6。以下判断依据官方文档及仓库，工作量与风险为本项目的工程判断。

**选择依据**　四人团队中只有一位成员初期专职完整工作台。最频繁的操作是选取裁判理由、命名及连接论证要素、对照版本。三个视图共同编辑一份有身份的文书。每个视图独立持有一份可改数据会使撤销、自动保存和回放互相冲突。平台复用的价值取决于能否减少这些操作的维护成本。

## 1 工作台骨架

| 候选 | 直接得到的能力与证据 | ARG 仍需承担的成本及适用条件 |
|---|---|---|
| Vue 组合，对照 | [Vue](https://github.com/vuejs/core)、[Vite](https://github.com/vitejs/vite)、[Reka UI](https://github.com/unovue/reka-ui) 均为 MIT。[Splitter](https://reka-ui.com/docs/components/splitter) 支持拖动、键盘调整、保存布局 | 自行维护当前文书、路径、选择、焦点、关闭保护与恢复。适合固定区域，页面结构可完全由产品决定 |
| Vue + Dockview，首选验证 | [开源功能表](https://dockview.dev/docs/overview/licence/)包括 Vue 3、可停靠网格、嵌套布局、自定义标签。[许可按包区分](https://github.com/dockview/dockview/blob/master/LICENCE.md)，核心与 Vue 包为 MIT，Enterprise 为商业许可 | 需处理面板销毁与重建、焦点、布局失效后的复位；面板状态不能充当文书状态 |
| Eclipse Theia | [架构](https://theia-ide.org/docs/architecture/)提供浏览器和桌面同源方案、前后端进程及依赖注入。[Widget](https://theia-ide.org/docs/widgets/)提供停靠和生命周期，内容可自定。[框架许可](https://github.com/eclipse-theia/theia/blob/master/README.md)列出 EPL-2.0 及次级许可 | 需要验证 Vue 挂载与卸载、框架后端与业务 API 分工、移除开发工具后剩余价值。若需要大量独立工具窗与命令贡献，优先于直接维护 IDE 分支 |
| Code-OSS 分支 | [仓库](https://github.com/microsoft/vscode)标明源码 MIT；[代码结构](https://github.com/microsoft/vscode/wiki/Source-Code-Organization)说明平台服务、编辑器、工作台与桌面入口。可复用编辑器组、菜单、命令与多端工作台 | 深度改造导航和文档模型会提高跟随上游的合并成本。若走[自定义编辑器](https://code.visualstudio.com/api/extension-guides/custom-editors)路线，还要协调 Webview、文档和宿主历史。现阶段没有兼容 VS Code 扩展的需求 |
| 其他复用层 | [OpenSumi](https://github.com/opensumi/core) 面向 IDE 产品；[monaco-vscode-api](https://github.com/CodinGame/monaco-vscode-api)提供替换 Monaco 服务的途径，二者仓库均标 MIT | 前者仍需适配 IDE 宿主，后者在需要 Monaco 服务时有意义。法律文书的格式、选区和关系标注仍需独立验证 |

**取舍变化**　原建议按固定三栏估算。负责人选择自由停靠后，比较条件改为同一操作链：将画布拖至原文下方、把列表并入另一组、关闭后重新打开、重启还原。轻量方案需自行组合拖放、分区树、落点预览、空组回收、尺寸约束与持久化。若引入另一套停靠库，应按停靠框架重新比较。

## 2 一套前端怎样覆盖两端

[Electron](https://github.com/electron/electron)（MIT）携带 Chromium 和 Node.js。[进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)允许将窗口和本机能力交给主进程。建议桌面仅通过受限桥接提供本机保存、恢复及文件选择；编辑器不直接调用系统接口。浏览器与桌面共用命令、选区映射、渲染、任务请求和视觉组件。桌面壳不能消除签名、升级、本机数据保护或浏览器兼容测试成本。

| 方式 | 价值 | 决策条件 |
|---|---|---|
| Vite 网页构建 + 独立 Electron 入口 | 同一份网页产物可作为复用检查点；[electron-vite](https://electron-vite.org/)可辅助主进程、预加载和渲染进程开发 | 先查静态资源相对路径、路由刷新、登录回跳和离线启动。避免长期维护两份渲染入口配置 |
| [Quasar CLI + Vite](https://quasar.dev/quasar-cli-vite/developing-electron-apps/preparation) | 共用 src，桌面入口放在 src-electron，[仓库 MIT](https://github.com/quasarframework/quasar) | 希望让框架管理多端构建时优先试。要核对项目约定与定制视觉的成本 |
| [Tauri](https://github.com/tauri-apps/tauri)（MIT / Apache-2.0） | 复用系统 WebView，使用 Rust 宿主。Windows 与 macOS 分别使用 WebView2 和 WKWebView，见[平台说明](https://v2.tauri.app/reference/webview-versions/) | 若安装体积成为硬约束，再比较两端选区、高亮、字体和导出的差异及 Rust 维护成本 |

许可为上游源码声明摘要。发布前按锁定版本核查依赖、字体、图标和实际分发物。不能将 Code-OSS 的许可直接套用于微软发行版。

## 3 决定开发风险的三个原型

### 文书选区

用指南劳务案跨两个有不同样式的文本节点圈选 P4、P5。建议把文本坐标与排版节点分离。[CSS Custom Highlight API](https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API)支持高亮范围而不改写 DOM 结构，编号仍需独立渲染。插入前序命题、改变栏宽、重开文书后核对原文偏移和选区。若不满足目标浏览器范围，对照分段渲染。不能在未测试前承诺 Word 或 PDF 原版面往返。

### 图形语义

| 样例 | [Vue Flow](https://github.com/bcakmakoglu/vue-flow)（MIT） | [AntV X6](https://github.com/antvis/X6)（MIT） | 通过标准 |
|---|---|---|---|
| A(P3,S(P1,P2)) | 自定义实心圆作为 S 的可连接节点 | [EdgeAnchor](https://x6.antv.antgroup.com/en/api/registry/edge-anchor) 可让边连到另一条边，还需对齐实心圆 | 移动 P1 后 A 仍指向 S，选中可定位 S，不能错误指向 P2 |
| S(M(J(P4,P5),P2),P6) | 自定义节点和连线，比较分离与共用图元 | 用相同语义数据映射到图元，控制锚点 | 单独选中 M 不误选 J，删除再撤销恢复身份，导出后仍能阅读层次 |
| I(P1,P2) 与两个独立论证 | 两者都需定制同框编号与选择 | 同左 | 同框仍可回到两个原文位置，自动排版不改变关系 |

自动排版可选 [elkjs](https://github.com/kieler/elkjs)（[EPL-2.0](https://github.com/kieler/elkjs/blob/master/LICENSE.md)），用于按方向及端口计算位置。仅显式触发时运行，布局结果只更新几何信息。分别核对 SVG、PNG、JPG 的字号、箭头和裁切，避免只凭画布截图验收。

### 会话与恢复

在两个组织各打开一份同名文书。改变第一份布局，选中 R3，切换第二份再返回。只撤销第一份的最后一次编辑。重启后恢复两条不同路径，断网保存后制造另一设备冲突。两端比较文书版本、选择目标和副作用，禁止把布局持久化成功当作业务保存成功。

## 4 负责人决策与停止条件

负责人选定方案 A。外层标签切换整份文书，内部用 Dockview 开源版停靠。跨文书混排与两级分屏会增加边框、焦点和路径辨识成本，缺少足够的业务收益。建议提供恢复默认三栏入口。若核心操作失败，先定位适配问题，再复议替代方案。

记录项包括可复现输入、浏览器和系统版本、共用代码与端侧差异、误选次数、样例恢复结果、首屏和交互耗时、内存、包体、升级所需补丁。没有这些证据前不宣称性能达标或成本最低。

## 5 Agent 开发下的成本判断

以下为相对风险判断，未经工时实测。按同一验收标准比较四人团队需要维护的行为。

| 工作 | Agent 可加速的部分 | 必须验证的边界 |
|---|---|---|
| Theia 集成 | 生成 Widget、依赖注入配置、Vue 挂载代码 | 浏览器远程后端和桌面本地进程的运行差异，卸载清理、打包与升级。是否需要这些服务决定收益 |
| Dockview | 生成面板注册、布局快照、主题样式 | 关闭面板不丢草稿；失效布局能复位；切换文书同步路径与命令目标 |
| 轻量 Vue | 生成分栏组件、拖放事件和测试 | 同等自由度下需维护嵌套分区、拖放取消、重排、键盘焦点与布局迁移的组合 |
| 两条 Vue 路线共同承担 | 编辑命令、保存队列、版本比对、自动测试 | 同一工作副本的多个视图共用编辑历史。撤销删除命题要恢复原身份及依赖关系。迟到的旧保存响应不得把新编辑标为已保存 |

[Dockview 功能表](https://dockview.dev/docs/overview/licence/)将保存与恢复布局列入免费功能，布局历史列入 Enterprise。建议用初始布局实现复位。文书撤销独立于布局历史，拖动面板不应挤占标注撤销。仅保存视图位置与必要引用，恢复时重新读取有权访问的内容。

**验收场景**　打开不同组织的两份同名文书。将甲的画布移至原文下方，切换乙，确认路径、列表、原文与画布一起切换。乙的面板不能拖入甲。返回甲，布局与选区仍在；撤销只影响甲的标注。关闭面板和复位布局不改变论证图节点坐标。Agent 核对版本与引用，负责人评审拖动手感、误操作恢复和视觉一致性。
