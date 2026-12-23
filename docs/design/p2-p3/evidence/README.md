# 提交实验复核

后端快照为 0e4c3ba203e70c6106f4f541d9cec43a798a0af7（PR #2，2026-12-19 核验）。主线文档基准 f848ff085c73c8785d12b8122fb2c0739968f6d2。源码在团队私有仓库，正文不依赖在线资源。

复测需要已获源码访问权的工作区、Node 26、pnpm 12.4.2 和独立本机 PostgreSQL 17 空库 arg_test。仅在临时实例上使用，测试用户需有建 schema 权限。按本机环境配置 PGPORT、PGUSER 和凭据，不将密钥写入文档。在仓库根执行，先确认本地已有该快照。若附件单独解压，把 proof 设为随包测试文本的绝对路径。

```sh
proof="$PWD/docs/design/p2-p3/evidence/arg-proof.test.ts.txt"
dir=$(mktemp -d)
git archive 0e4c3ba203e70c6106f4f541d9cec43a798a0af7 | tar -x -C "$dir"
cp "$proof" "$dir/tests/arg-proof.test.ts"
cd "$dir"
pnpm install --frozen-lockfile --ignore-scripts
ARG_TEST_PG=1 PGHOST=127.0.0.1 PGDATABASE=arg_test pnpm exec vitest run tests/arg-proof.test.ts tests/server.test.ts --silent=false --reporter=verbose
```

每行独立运行。见 verification.txt，已将临时绝对路径替换为占位符。23514 是 rollback 故意触发的检查约束，预期返回 500。S、O、M 在响应后由独立 SQL 查询计数。closed 属观测字段，非三项计数断言。手动关窗后重试另见 server.test.ts 的 two reviewers 用例。测试源码以 .txt 随附，避免被主线 Vitest 当作当前实现运行。

retry 和 resubmit 分别为 reviewer 建立裁定分派 a2。测试通过 HTTP 读取 /assignments/a2/comparison，断言恰有一行、提交人正确、回执 ID 与预期交付对应、版本和原文书体均指向 ver-07、标注列表为空。retry 还核对后存的工作稿含标注，避免两版内容相同造成误判。rollback 检查 HTTP 500 与 INTERNAL_ERROR。日志中的 comparison 200 行来自这些断言通过后的输出。
