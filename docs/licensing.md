# ARG 许可与第三方声明

## 项目许可

ARG 的原创代码、随附的原创技术文档和合成示例采用 [Apache License 2.0](../LICENSE)，署名见 [NOTICE](../NOTICE)。分发时附带许可原文、保留适用声明，并在修改过的文件中显著说明改动。品牌使用见 [TRADEMARKS.md](../TRADEMARKS.md)。

第三方作品按各自条款使用。用户上传的文书、作业、标注、个人数据和部署配置不在许可范围内。此说明不为早期历史提交中的外部课程材料另行授予权利。如发现署名、来源或权利问题，请联系维护者。

## 源码和素材

| 素材/目录 | 来源与性质 | 当前工作树处置与授权状态 |
|---|---|---|
| `assets/brand/arg-wechat.svg`、`arg-wechat-144.png`、`index.html`、`cursor.html` | 项目自有 ARG 字标/图标探索稿 | 保留；品牌使用见 TRADEMARKS.md |
| `apps/miniprogram/miniprogram/assets/icons/*.svg` | 项目自绘线性图标 | 保留；已核对无附加元信息 |
| `apps/miniprogram/miniprogram/assets/tab/*.png`、`share-cover.png` | 项目自有生成的标签栏与分享封面资源 | 保留；人工哈希清单已登记 |
| `packages/contracts/examples/*.json`、`apps/workbench/fixtures/synthetic-payment-dispute.txt` | 合成文书/合成身份样例（劳务案已全虚构） | 保留 |
| `docs/design/p2-p3/ARG-SDD-v0.3.pdf`、`docs/design/sdd/relation-review.pdf`、`support-review.png` 及 `docs/design/sdd/*` | 课程阶段设计说明与自绘论证图评审材料 | 保留；含课程阶段上下文，已核对无个人作者元数据 |
| `docs/design/ARG-SDD-v0.2.*`、`docs/design/design-baseline.md`、`docs/design/sdd/*.md` | 持续更新的项目设计基线/SDD | 保留 |
| `prototypes/design-iteration-01/*` | 项目自有交互原型 | 保留（已移除装饰渐变） |
| `docs/design/examples/labor.html`、`docs/design/examples/*` | 合成劳务案/设计评审样例 | 保留 |

微信小程序的 `apps/miniprogram/typings/types/wx/` 保留了腾讯 2021 年的 MIT 声明。界面使用系统字体，第三方组件自带资源按其许可处理。

## 分发清单

安装锁定依赖后执行 `pnpm run notices:check`。生成器 [ops/notices.mjs](../ops/notices.mjs) 按端遍历本机已安装的生产依赖，按包名和版本去重，收集许可、署名和版权文本。缺少文本时中断。清单可能包含经打包器裁剪的依赖，不代表逐字节的软件成分分析。更新依赖时还需检查包内嵌入的第三方资源及许可变化。

| 交付物 | 随附位置 |
|---|---|
| 源码 | 根目录 `LICENSE`、`NOTICE` 和原文件的版权声明 |
| Web、服务端 | 各自执行 build 后，在 dist 下生成 `LICENSE.txt`、`NOTICE.txt` 和 `THIRD-PARTY-NOTICES.txt` |
| Electron | 由 extraResources 复制 Web 声明到 resources/workbench。保留 Electron 随附的 LICENSE 与 Chromium 第三方许可文件，签名前检查各平台安装包 |
| 小程序 | 关于 ARG → 开源许可。升级依赖或修改许可后运行 `node ops/notices.mjs miniprogram --update` 并提交生成的 notices.ts |

开发工具不随应用分发时不计入运行清单。若分发开发镜像、完整依赖缓存、第三方二进制或新增字体等资产，须另查这些内容。旧版安装包不因本次变更自动获得新声明。

## 特殊来源

- **elkjs 0.12.2** 选用 EPL-2.0。保留组件自己的许可，未修改上游源文件。在分发文本中提供[对应源码与构建说明](https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d)和 [ELK](https://github.com/eclipse-elk/elk) 源码入口。升级时核对确切版本，若修改组件则须提供对应修改版源码。
- **jszip** 选用 MIT 路径，保留其包内文本。**exif-parser 0.1.12** 的 MIT 许可取自包内 LICENSE.md。**busboy** 和 **streamsearch** 保留各自的 LICENSE。
- **buffers 0.1.1** 由服务端 exceljs → unzipper → binary 引入。npm 包不附许可文本。依据 [Debian 对该版本的版权记录](https://sources.debian.org/copyright/license/node-buffers/0.1.1-2/) 补入 James Halliday 的署名和 MIT 条款。该记录给出了上游许可提交。binary 和 chainsaw 按各自包元数据的 MIT、MIT/X11 声明及作者信息补入文本。
- **qrcode-generator 2.0.4** 按 dist/qrcode.js 文件头补入署名和 MIT 文本。**eastasianwidth 0.2.0** 按[维护者的说明](https://github.com/komagata/eastasianwidth/blob/master/LICENSE-NOTES.md)保留完整署名。**saxes 5.0.1** 采用[同版本上游许可证](https://github.com/lddubeau/saxes/blob/v5.0.1/LICENSE)，包括继承的 sax 声明。
- **@tokenizer/token、isarray、pg-types、pgpass** 从各自版本 README 中提取许可段。平台专用的 **@napi-rs/canvas** 二进制包缺少独立文件时使用相同版本父包的许可证。
- **TDesign** 的许可由小程序构建清单保留。页面中的第三方声明与安装版本不一致时检查失败。
