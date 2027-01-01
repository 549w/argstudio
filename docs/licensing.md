# 许可证与来源清单（NOTICE 草案）

> **状态：未选定许可证，未就绪。** 本仓库当前没有 `LICENSE` 文件，也未代任何权利人选择许可证或签署授权。在维护者/权利人明确确认前，不得将本项目描述为“已开源”，不得将仓库切换为 Public。仓库可见不等于具备开源许可。
>
> **历史与仓库原则**：整改、验收与未来开源都沿用同一个原 GitHub 仓库（`549w/argstudio`）和同一条开发历史，不另建“干净快照”仓库、不压平/重写历史、不抹去真实贡献。工作树中移除的文件仍保留在历史对象中；其中可能含个人部署信息、课程过程材料或旧验收附件，必须由负责人在公开前逐项决定处置与授权依据，未解决前保持 Private。

## 1. 权利人待确认项（阻断发布）

公开前需要负责人逐项确认并书面记录：

1. **代码著作权归属**：项目由课程团队/多位贡献者协作完成，需确认各贡献者是否同意公开、以何主体与何许可证发布。Git 历史保留作者提交信息（含 GitHub noreply 邮箱）；保留历史署名不等于授予公开再分发许可，也不能把已公开的正常署名一概当作秘密而任意抹除。
2. **课程材料与内部历史**：内部三端任务书、协作规范、规划过程稿、内部验收材料、微信注册咨询稿、过时验收截图与录屏已从工作树移除，但**仍在同一仓库 Git 历史中**。是否公开、由谁授权、是否需要最小范围集中处置（例如敏感凭据撤销、定向历史清理且需单独影响评估与负责人授权）须逐项决定；本轮不改写历史，也不另建替代仓库。设计基线/SDD 及其中的课程阶段材料（含 `docs/design/p2-p3/*`、`docs/design/sdd/*` 中的 PDF/PNG 设计说明）需确认不含未授权的课程评分、个人信息或第三方受限内容。
3. **示例与指南来源**：内置劳务案示例已替换为完全虚构的法院、案号、当事人与日期（保持长度、Unicode 跨度与预期关系），仍请确认不存在与真实判决或课程的实质性相似。`docs/requirements/` 若存在于个人本机，不入库、不随任何发布包分发。
4. **品牌与商标**：“ARG / Argument Studio”名称、A 字标、微信图标与品牌页为项目自有设计；公开使用前需确认无第三方商标冲突，且不包含第三方受保护 Logo。
5. **第三方依赖与再分发**：直接依赖在各自 `package.json` 声明并通过 pnpm 锁文件拉取；仓库不再分发其源码，但公开 Release、Electron/Web 生产包、小程序或容器镜像分发时仍需按各依赖许可证附带必要声明。`elkjs`、`lightningcss`、`caniuse-lite` 及锁文件中缺少许可证字段的传递包须在正式发布前本地逐一核对；详见第 4 节与 [NOTICE 草案](NOTICE.draft.md)。
6. **字体**：界面只使用系统字体栈（`-apple-system`、`Songti SC`、`STSong`、`ui-monospace` 等回退），仓库未打包第三方字体文件。
7. **图标、图片与媒体**：小程序 `assets/icons/*.svg`、`assets/tab/*.png`、`share-cover.png`、`assets/brand/*`、设计示意图与当前 PDF 为项目自有/生成或课程设计材料（已在 `.github/privacy-review.json` 按哈希登记人工核对）；已从工作树移除的旧验收截图/录屏仍存在于 Git 历史，公开前需负责人决定是否保留或另行处置，不能仅凭“工作树已删”认定无风险。`lucide-react` 通过 npm 依赖使用，不在仓库内再分发源码。

## 2. 仓库内素材与来源

| 素材/目录 | 来源与性质 | 当前工作树处置与授权状态 |
|---|---|---|
| `assets/brand/arg-wechat.svg`、`arg-wechat-144.png`、`index.html`、`cursor.html` | 项目自有 ARG 字标/图标探索稿 | 保留；需权利人确认 |
| `apps/miniprogram/miniprogram/assets/icons/*.svg` | 项目自绘线性图标 | 保留；已核对无附加元信息 |
| `apps/miniprogram/miniprogram/assets/tab/*.png`、`share-cover.png` | 项目自有生成的标签栏与分享封面资源 | 保留；人工哈希清单已登记 |
| `packages/contracts/examples/*.json`、`apps/workbench/fixtures/synthetic-payment-dispute.txt` | 合成文书/合成身份样例（劳务案已全虚构） | 保留 |
| `docs/design/p2-p3/ARG-SDD-v0.3.pdf`、`docs/design/sdd/relation-review.pdf`、`support-review.png` 及 `docs/design/sdd/*` | 课程阶段设计说明与自绘论证图评审材料 | 保留待权利人确认；含课程阶段上下文，已核对无个人作者元数据 |
| `docs/design/ARG-SDD-v0.2.*`、`docs/design/design-baseline.md`、`docs/design/sdd/*.md` | 持续更新的项目设计基线/SDD | 保留待权利人确认 |
| `prototypes/design-iteration-01/*` | 项目自有交互原型 | 保留（已移除装饰渐变） |
| `docs/design/examples/labor.html`、`docs/design/examples/*` | 合成劳务案/设计评审样例 | 保留 |

已从工作树移除、但仍保留在同一仓库 Git 历史中的内容（不销毁、不改写历史）：内部三端任务书/协作规范（`docs/onboarding/*`、`docs/collaboration.md`）、规划与过程稿（`docs/planning/*`）、内部验收记录（`apps/server/acceptance.md`、`phase-two.md`、`final.md`、`apps/workbench/final-acceptance.md`）、微信注册咨询稿、旧验收截图与录屏（`apps/workbench/evidence/final/*`）。这些对象在当前提交中不再活跃，但在历史中仍可被检索；公开前需负责人确认信息处置方案。

## 3. 候选许可证（待权利人选择）

未选定许可证前不对任何许可证作承诺，不代签 `LICENSE`。常见候选及注意点：

- **MIT / BSD-2-Clause / BSD-3-Clause**：宽松、兼容性高，适合希望低门槛复用的学术/课程项目；需保留版权与许可声明。
- **Apache-2.0**：宽松且包含专利授权与 NOTICE 要求，适合希望明确专利条款的场景。
- **MPL-2.0**：文件级弱 copyleft，适合希望改进回馈但允许较大集成的场景。

兼容性提示：当前依赖含 `EPL-2.0 OR GPL-3.0-or-later`（`elkjs`）、`(MIT OR GPL-3.0-or-later)`（`jszip`）、`MPL-2.0`（构建工具 `lightningcss`）、`CC-BY-4.0`（`caniuse-lite` 数据）及少量 WTFPL/ISC 包，正式发布前需按所选许可证逐项核对声明与再分发义务；不要在没有权利人授权时添加 `LICENSE` 或签署 CLA/DCO。

## 4. 第三方依赖说明（离线盘点）

- 依赖版本固定在 `pnpm-lock.yaml`；仓库不含 `node_modules`、私有包清单或本地数据库，也不把本地依赖缓存计入隐私扫描覆盖率。
- 2026-12-31 离线核对本地安装树（`node_modules/.pnpm`，未联网、未上传清单）：直接外部依赖 **50 个**（41 MIT、5 Apache-2.0、1 ISC、1 BSD-2-Clause、1 BSD-3-Clause、1 `EPL-2.0 OR GPL-3.0-or-later`；另有 5 个私有 workspace 包），全部直接依赖可读取到许可证字段。
- 安装树中共 **889** 个去重后的 `(name, version)` 包实例；声明许可分布大致为 MIT 725、ISC 57、Apache-2.0 41、BSD-3-Clause 15、BSD-2-Clause 15、BlueOak-1.0.0 14、0BSD 2、MPL-2.0 2、WTFPL 系列 3、Unlicense/CC-BY-4.0/Python-2.0/PSF-2.0/EPL/GPL 等单项，另有 **2 个传递包缺少可读取许可字段**（`buffers@0.1.1`、`exif-parser@0.1.12`）。完整逐包清单保存在仓库外审计记录中，正式发布前须补齐其 LICENSE 文本并生成 NOTICE。
- `elkjs@0.12.2` 为双许可证；`jszip@3.10.2` 为 MIT 或 GPL 双许可；`lightningcss` 为 MPL-2.0；`caniuse-lite` 为 CC-BY-4.0；`sanitize-filename`/`truncate-utf8-bytes`/`utf8-byte-length` 为 WTFPL 或 ISC/MIT 组合。发布二进制/生产包/Electron 应用时需按所选许可证附带对应声明与版权文本。
- 传递依赖与各包内 LICENSE 全文尚未生成最终 NOTICE，需在正式发布前从锁文件安装结果本地生成、人工复核并补充到 [NOTICE 草案](NOTICE.draft.md)；本清单不虚构已完成完整法务审核。
- 依赖安全审计应在本地离线/授权环境进行，记录时间与数据库时效，不把私有锁文件或包清单上传到未授权第三方服务；本轮未运行联网漏洞数据库审计。

## 已核对的第三方文件

- `apps/miniprogram/typings/types/wx/` 中的八份声明保留了 Tencent 2021 年版权与 MIT 许可全文。应随源码保留原声明。项目使用这些声明进行编译，已安装的 npm 类型包接口有差异。
- `exif-parser@0.1.12` 的包元数据缺失许可字段，安装包内的 `LICENSE.md` 包含 MIT 许可及版权声明。分发该依赖时保留原文。
- `buffers@0.1.1` 的本地安装包缺少明确许可文本。服务端依赖链为 `exceljs → unzipper → binary → buffers`。发布前需确认上游授权或替代路径，并核查具体制品是否包含该包。
