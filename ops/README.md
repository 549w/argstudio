# ARG 后端与 Vue 发布

主线的服务端、工作台、共享包、构建配置或发布脚本有变动时，ARG checks 在隔离 PostgreSQL 上运行全仓检查，再生成一个包含两端和生产依赖的包。文档单独变更不发布。PR 仅运行检查。小程序和桌面安装包维持原流程。

## 验收

在 Actions 查看对应提交的 verify 和 deploy。部署需要主线工作流短期身份和专用上传密钥。服务器校验包摘要、仓库、工作流路径、分支与运行序号。SSH 强制执行固定接收程序。主机密钥指纹变更须通过独立的管理员连接核实。禁止在日志中打印令牌或环境文件。

服务器管理员可执行以下只读检查。第一条应返回发布的完整提交号，第二条校验运行目录、三个未登录 API 的 401、线上首页及其直接引用的 JS 和 CSS。

```sh
readlink /opt/arg/current
sudo /usr/bin/python3 -I /usr/local/sbin/arg-release check
systemctl is-active arg-api nginx arg-recover.timer
```

## 故障处理

- 构建、身份、磁盘和解包检查失败时保留当前版本。在 Actions 查看失败步骤并修复。重新执行前确认目标仍是主线最新版本。
- 切换失败时恢复原链接并重启后端。异常中断后 arg-recover.timer 每分钟检查一次 pending 标记。恢复也失败时检查 arg-api 和 arg-recover 服务状态，保留现场，勿删除 pending。
- 手动回退到上一成功版本用 `sudo /usr/bin/python3 -I /usr/local/sbin/arg-release rollback`，随后重新验收。回退同时切换 API 和 Vue，期间 API 可能短暂不可用。主线仍须修复或撤回出错改动，避免下次发布重新带入。
- 现有迁移禁止改写。新增迁移需确认旧服务兼容升级后的数据库，再由服务器管理员把目标完整 SHA 写入 /opt/arg/approved-migrations 并重跑发布。切换前自动备份并检查备份目录。应用回退不恢复数据库，不兼容迁移需单独安排。备份保存在 /opt/arg，单独管理保留期。
- 保留 current 和 previous 对应的自动发布版本。初始版本 /opt/arg/ad0f7da 提供固定 Node 运行时，不能删除。低于 1200 MiB 可用空间暂停发布。运行时、受限接收程序、服务配置不随应用包更新。修改 ops/release.py 后由管理员复核并独立安装，先运行 `python3 ops/test_release.py`，需要 PyJWT 和 cryptography。
