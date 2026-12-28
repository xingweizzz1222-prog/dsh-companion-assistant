# 参与开发

## 本地构建

使用 Windows、Node.js 24 和 npm。在项目根目录执行以下命令。首次安装需要访问 npm。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd test
npm.cmd pack ./packages/plugin --offline --ignore-scripts
```

`npm.cmd test` 会构建后运行测试。只构建可用 `npm.cmd run build`。生成的安装包文件名为 `dsh-memory-plugin-0.1.0.tgz`。自行构建的包可能因环境不同而与发布包摘要不同。

有 6 项适配器测试可选。若本机装有 DSH Desktop 0.3.0-rc.3，运行测试前将 `DSH_TEST_ASAR` 设为该安装的 `resources/app.asar` 绝对路径。此组读取指定版本宿主适配器的转换逻辑，在模拟环境中验证响应。未设置时跳过 6 项，其余 525 项仍运行。测试不需要模型凭据，生成的临时数据位于 `runtime/`。

## 贡献补丁

从[架构说明](docs/architecture.md)定位代码。先添加能复现问题的虚构用例，再修改实现。提交时说明修改前后行为、验证环境、实际通过和跳过的项目。变更模型调用或数据流时请同步更新隐私文档。

请勿提交 .env 文件、真实消息、画像、日志、数据库、安装目录或本机宿主文件。测试输出和编译结果不纳入源码提交。保留 DSH 识别的包名和现有权限边界。

## 问题反馈

普通问题和功能建议可在 Issues 使用模板提交。提供版本、复现步骤、预期与实际行为，必要时给出虚构输入。涉及数据泄露或安全风险时请参阅 [SECURITY.md](SECURITY.md)。
