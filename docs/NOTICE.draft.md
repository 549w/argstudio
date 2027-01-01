# NOTICE 草案（未生效）

> **这是未生效的 NOTICE 草案，不是许可证，也不授予任何再分发权利。** 仓库尚未选定许可证，具体版权人与许可选项见 [docs/licensing.md](licensing.md)。本文件仅记录公开/分发前需要补齐的事项，不得据此宣称已完成开源许可合规。

## 项目与权利人

- 项目名称：ARG（Argument Studio）
- 权利人/贡献者：待负责人依据 Git 历史与课程团队分工逐项确认（本草案不虚构个人、学校或组织授权）。
- 拟发布许可证：未选择。在负责人签署前，仓库保留所有权利。

## 课程材料、示例与媒体

- 劳务合同纠纷案示例、合成支付纠纷样例与演示角色为合成数据，用于领域结构、Unicode 跨度与预期结果复现。
- `docs/design/p2-p3/*`、`docs/design/sdd/*`、`docs/design/design-baseline.md`、`docs/design/ARG-SDD-v0.2.*` 包含课程阶段设计内容，公开与再分发前需确认权利与授权范围。
- ARG 名称、字标、图标、截图/示意图与当前已登记哈希的 PNG/PDF 为项目自有或课程设计材料；旧验收截图/录屏已从工作树移除但仍在原仓库 Git 历史中，公开前由负责人决定处置。
- 界面使用系统字体栈，未打包第三方字体文件。

## 第三方软件声明（待补齐全文）

仓库包含微信类型声明，其他依赖按锁文件安装，但任何可执行产物/生产包/安装包需附带真实许可证与版权文本。当前待补齐项：

- 随制品分发的直接与传递依赖的完整 `LICENSE`/版权文本（从 `pnpm-lock.yaml` 对应安装结果本地生成，不上传私有清单）。
- 特别核对：`elkjs`（EPL-2.0 OR GPL-3.0-or-later）、`jszip`（MIT OR GPL-3.0-or-later）、`lightningcss`（MPL-2.0）、`caniuse-lite`（CC-BY-4.0）、WTFPL 系列包，以及缺少可读取许可字段的传递包 `buffers@0.1.1` 与 `exif-parser@0.1.12`。
- Electron/Chromium、AntV X6、React、NestJS、PostgreSQL 客户端、pdfjs-dist、fflate、exceljs、write-excel-file、TDesign、lucide-react、qrcode-generator 等运行时分发义务需在打包流程中一并生成并由权利人复核。

> 清单数量与特殊许可详见 [docs/licensing.md](licensing.md) 第 4 节；在权利人确认与完整 NOTICE 生成前，不得将本草案随 Release 作为最终法律声明发布。

## 已核对的第三方文件

- `apps/miniprogram/typings/types/wx/` 中的八份声明保留了 Tencent 2021 年版权与 MIT 许可全文。应随源码保留原声明。项目使用这些声明进行编译，已安装的 npm 类型包接口有差异。
- `exif-parser@0.1.12` 的包元数据缺失许可字段，安装包内的 `LICENSE.md` 包含 MIT 许可及版权声明。分发该依赖时保留原文。
- `buffers@0.1.1` 的本地安装包缺少明确许可文本。服务端依赖链为 `exceljs → unzipper → binary → buffers`。发布前需确认上游授权或替代路径，并核查具体制品是否包含该包。
