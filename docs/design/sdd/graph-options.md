# 论证画布技术评审 02

2026-12-13 · [返回架构](architecture.md) · 负责人已确认 X6 与 elkjs，备选方案仅供复评。已查阅官方资料及 npm 发布包，未运行编辑器或性能测试。版本号记录本次核验对象，实施时按锁文件复验。

## 决策与范围

Web 与 Electron 共用 **Vue 3 + TypeScript + AntV X6 3.1.8**。正文图元用原生 SVG。用户主动排版时按需加载 **elkjs 0.12.2**，在 Worker 中执行 ELK Layered。小程序不承载编辑器。**LogicFlow** 为首个备选，Vue Flow 留作 Vue 组件集成对照。只实现一个编辑器。

按 SRC-01 §3.6、§5.1.1 和 DD-007、008、022、023 排序，优先保证关系身份和草稿可编辑，其次是纸面图与屏幕语义一致，再比较前端接入、升级和验证代价。项目以编号、符号、连线为主，少量富交互菜单由 Vue 在画布外承接。若将来节点主要是表单或复杂 Vue 卡片，应重评此权重。

## 发布包复核

| 方案与包声明许可 | 可以复用 | 对 ARG 的实际代价 |
|---|---|---|
| [X6 3.1.8](https://www.npmjs.com/package/@antv/x6/v/3.1.8) · MIT | [连接示例](https://x6.antv.antgroup.com/en/examples/showcase/practices)含吸附、校验和目标高亮。内含选择、对齐、导航和[导出插件](https://x6.antv.antgroup.com/en/tutorial/plugins/export)。SVG 序列化前可处理克隆 | Vue 需负责挂载、事件回收、切文书销毁和增量同步。导出依赖已挂载视图，需检查异步渲染和视口外图元 |
| [LogicFlow core 2.2.5](https://www.npmjs.com/package/@logicflow/core/v/2.2.5) + [extension 2.3.1](https://www.npmjs.com/package/@logicflow/extension/v/2.3.1) · Apache-2.0 | 自定义锚点、源端和目标端规则。Snapshot 可导出 SVG、PNG、JPEG，支持 partial=false。扩展声明兼容 core ^2.2.5 | 默认 SVG 克隆把样式放入 foreignObject，需验证目标排版软件，必要时内联样式。整图导出可作为 X6 失败时的对照 |
| [Vue Flow core 1.48.2](https://github.com/bcakmakoglu/vue-flow/releases/tag/v1.48.2) · MIT | Vue 插槽和[多连接点](https://vueflow.dev/learn/customization/handles)便于制作关系组件，动态调整后需更新节点内部尺寸 | [官方图片示例](https://vueflow.dev/examples)用 html-to-image 输出 PNG。核心类型中的 toObject 导出数据。未找到等价的纯矢量整图接口，需另行验证节点、边、字体与标记的统一导出 |
| [JointJS core 4.3.5](https://www.npmjs.com/package/@joint/core/v/4.3.5) · MPL-2.0 | 可定制 SVG 图形 | [官方 SVG 导出](https://docs.jointjs.com/learn/features/export-import/svg/)属于 JointJS+，不能按开源核心现成功能估算。自行序列化也需承担兼容测试 |

源码复核位置均相对 npm 包根目录。X6 的 `src/graph/options.ts` 默认异步渲染、关闭虚拟渲染和边到边连接，吸附需显式配置。先保持非虚拟模式。其 `src/renderer/scheduler.ts` 在限制渲染区时会卸载视图，`src/plugin/export/index.ts` 的 toSVG 克隆当前 SVG，再处理样式和 beforeSerialize。只扩大 viewBox 无法补齐未挂载内容。应等当前版本渲染完成再导出。若实测必须虚拟化，优先用同一图元定义在独立的全量视图导出，核对覆盖后销毁。LogicFlow 的 `es/tools/snapshot/index.js` 中 cloneSvg 默认添加样式，另见核心 `es/model/node/BaseNodeModel.d.ts`。Vue Flow 核对了 `dist/types/store.d.ts` 和样式分层。

维护上按实际用到的接口复测。[X6 发布记录](https://github.com/antvis/x6/releases)有端口重绘后边更新的修复，[LogicFlow 发布记录](https://github.com/didi/LogicFlow/releases)有大图快照修复。升级时固定样例重测这两处。许可按发布包声明登记，分发时保留相应声明并复查传递依赖。

## 给开发成员和 Agent 的边界

- ARG 文书持有身份、操作数、草稿、版本和持久化布局。X6 维护当前可见图形。文书接口和数据库不传 X6 JSON。列表和拖线调用同一编辑命令，画布回显不重复发命令。业务撤销由文书统一处理，不并行启用两套历史。
- J、M 用可连接图元。S 的起点实心圆可作为带独立身份的锚点，视觉上贴合来源对象。A 反对 S 时连接该锚点。辅助连线和端口只记录所属关系及操作数位置，不生成额外命题。先验证此映射，避免把任意边上的几何落点当作语义。拖线时提示可用目标，放下后按 DD-008 保留可解释的残缺草稿。
- [ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html)能表达端口约束和正交布线，适合控制同一关系多个操作数的方向。先取位置，再按需要采用折点，避免两个路由器重复改线。[elkjs](https://github.com/kieler/elkjs) 的 Worker 入口需分别验证浏览器路径和桌面打包路径。包声明 EPL-2.0 OR GPL-3.0-or-later。若小图收益有限而集成或延迟不达标，用 [Dagre 3.1.5](https://github.com/dagrejs/dagre)（MIT）对照，排版失败可独立换库。
- Agent 按锁定版本的类型生成适配、事件清理和回归断言。避免混用旧版独立插件示例。前端成员核对拖拽、吸附和误选，负责人审查缩印与真实操作。无需为备选库预建通用插件框架。

## 用一个案例验收三件事

1. **能画对、改对。** 取指南第 7 章两张图。对 S(M(J(P4,P5),P2),P6)，内层 J 与 M 分别可选。按方案 B 分别绘制，缩印后仍可区分。用 J(M1,M2) 检查相反的嵌套方向。对 I(P1,P2) 保留同框和两个锚点。用 A(P3,S(P1,P2)) 反复移动 P1，确认攻击目标仍是 S。实心圆和箭头命中区域应易于点选，拖线靠近多个目标时预览将选中的关系。业务撤销一次应恢复完整表达式。
2. **能排好、读清。** 优先手动，普通编辑不全图重排。主动触发时用 [elkjs](https://github.com/kieler/elkjs) 分层布局作对照，可在 Worker 运行。给无向组合的布局辅助方向不写回模型。排版期间用户已移动节点时丢弃过期结果。检查交叉线、编号遮挡、空心圆辨识、选中态与正式导出之间的区别。
3. **能带走。** 缩放到只见局部，分别导出单个论证和整图（两种范围为测试方案）。在独立查看器检查缩放、裁切、字体、箭头、透明度。检查 SVG 是否仍包含真实文字与矢量路径，是否依赖外部 CSS、HTML 或整图位图。移除选框、辅助线和悬浮菜单。PNG 和 JPG 比较相同范围下的清晰度。失败则评估从同一几何表示单独生成 SVG 的维护成本。

## 成本与停止条件

在同一台机器的 Web 与 Electron 上，用原样例和复制放大的 10 倍、50 倍合成图分别测量。记录实际命题数、关系数和图元数，区分冷启动、拖动帧时间、编辑到三视图更新 p95、排版耗时、导出耗时、反复切换后的内存。合成图只测压力，不代表真实案件规模。沿用第 9 章建议的局部更新 p95 目标。未实测不排名。

优先验收语义、可编辑性和导出保真。若 X6 通过，且无明显交互或维护问题，无需再完整实现第二套编辑器。若最小复现确认关系命中不稳定、无法完整导出，或必须维护引擎分支才能满足上述要求，先用相同案例复测 LogicFlow。若主要障碍在 Vue 组件生命周期，再评估 Vue Flow。Agent 负责可重复的断言与对比材料，产品负责人决定图元取舍、手感与最终视觉。

## 组合与匹配的视觉评审

[交互对照稿](relation-review.html) · [静态对照稿](relation-review.pdf)。同一条 R2 分别采用共用图元、独立图元和选中时展开。请法律用户在无交互的缩印图上指出 J 的两个输入和 M 的匹配对象，并判断 P2 是否为推论。负责人已选 B，保留 A、C 供追溯。记录误读以调整符号细节。

## §6.3.4 支持线连接实际提供理由的对象

[连线语义对照](support-review.svg)纠正了先前把三种起点视为等价画法的错误。指南 §7 R3 的支持来源是 M(J(P4,P5),P2)，故从 M 连至 P6（图 B）。图 A 在 ARG 中表示 P2 直接支持 P6。图 C 暗示框内整体提供支持，单凭虚框不能确定其逻辑结构，不能用框代替 M。

验证时让两次匹配共用 P2，分别支持不同结论。移动 P2、重新排版或导出后，两条支持线仍须各自连接原来的匹配图元。字形、配色和间距留至开发后期打磨。
