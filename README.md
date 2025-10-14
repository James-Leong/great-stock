# Great Stock

一个用于 VS Code 的扩展，在编辑器底部 Panel 提供“行情”视图，从 MongoDB 读取股票行情；支持通过搜索框模糊搜索并选择要查看的股票，同时在底部状态栏展示所选股票的最新行情。

> 状态徽章（可在发布到 GitHub 后替换真实链接）：
>
> - 构建状态: ![CI](https://img.shields.io/github/actions/workflow/status/James-Leong/great-stock/ci.yml?branch=master)
> - 许可证: ![License](https://img.shields.io/badge/license-MIT-green)

## 项目简介

该扩展示例演示如何把外部数据（MongoDB 中的股票行情）绑定到 VS Code 面板（Webview 或 TreeView），并通过命令与工作区状态保存用户选择。适合作为学习 VS Code 扩展开发与 MongoDB 集成的起点。

## 快速开始

1. 安装依赖并编译 TypeScript：

```bash
npm install
npm run compile
```

## 查看插件日志（Output 面板）

本扩展将调试/运行日志写入独立的 Output 通道，便于仅查看本插件的日志而不被其他扩展的输出干扰。

- 在命令面板（F1 / Ctrl+Shift+P）中运行命令：`显示 Great Stock 输出`（命令 id: `great-stock.showLogs`）。
- 或者打开侧边栏菜单：View -> Output，然后在右上角的下拉列表中选择 `Great Stock`。

日志按行写入，前缀包含 ISO 时间戳与日志级别（例如 `[2025-10-14T08:00:00.000Z] [INFO] ...`）。

如果 Output 通道未打开，执行 `great-stock.showLogs` 会自动打开它。

## 配置日志级别

通过 settings（用户或工作区）可以控制扩展输出的详细程度：

- 配置项：`greatStock.logLevel`
- 可选值：`"error"`, `"warn"`, `"info"`, `"debug"`
- 默认：`"info"`

示例（在 settings.json 中添加）：

```json
{
	"greatStock.logLevel": "debug"
}
```

将日志级别设为 `debug` 可以在开发或排查问题时获取更多细节；设为 `error` 则仅记录错误以减少噪音。


2. 准备示例数据（本地 MongoDB，示例脚本位于 `data/init_mongo.js`）：

```bash
# 启动本地 MongoDB 服务后（会向 great_stock 数据库写入 asset_info 与 price_info 示例数据）
node data/init_mongo.js mongodb://localhost:27017
```

3. 在 VS Code 中运行扩展（调试）：

- 在项目中打开 VS Code，按 F5 启动 Extension Development Host。
- 在打开的 Extension Development Host 窗口底部 Panel 查找 "Stocks" -> "行情" 视图。
- 在“行情”视图的搜索框输入至少 2 个字符（股票代码或简称）开始搜索，方向键上下选择，回车确定。
- 选中后，面板会显示“已选择”的股票信息，底部状态栏也会切换为该股票并按配置自动刷新价格。

## 开发与调试

- 在 `src/` 下修改 TypeScript 源文件（例如 `extension.ts`, `stockViewProvider.ts`）。
- 使用断点调试：在需要调试的函数（如连接 Mongo 的 `connectMongo`、搜索的 `searchStocks`、选择的 `selectStock`）处设置断点，然后在 Extension Host 中触发相关交互。
- 查看扩展主机日志：Help -> Toggle Developer Tools 或者 View -> Output -> 选择 "Log (Extension Host)"。

推荐的编辑/编译流程：

```bash
npm run compile   # 编译 TypeScript
# 编辑后按 F5 在 Extension Host 中重新加载调试实例
```

## 配置

扩展通过 `greatStock` 配置段读取 MongoDB 连接信息。支持两种配置方式：

- 完整 URI（优先）：`greatStock.mongoUri`
- 或分项配置：`greatStock.mongoHost`, `greatStock.mongoPort`, `greatStock.mongoDb`, `greatStock.mongoUser`, `greatStock.mongoPassword`, `greatStock.mongoOptions`

示例（写入 workspace settings 或 user settings.json）：

```json
{
	"greatStock.refreshIntervalSeconds": 15,
	"greatStock.mongoUri": "",
	"greatStock.mongoHost": "localhost",
	"greatStock.mongoPort": 27017,
	"greatStock.mongoDb": "great_stock",
	"greatStock.mongoUser": "",
	"greatStock.mongoPassword": "",
	"greatStock.mongoOptions": ""
}
```

说明：若同时提供 `mongoUri`，扩展会优先使用完整 URI；若使用分项配置，用户名/密码会自动进行 URL encode。密码将优先从 VS Code SecretStorage 读取；若检测到 settings 中存在明文密码，会提示迁移到 SecretStorage 并清理配置。

自动刷新：

- `greatStock.refreshIntervalSeconds` 用于控制状态栏所选股票的自动刷新间隔（单位：秒）。
- 设为 0 可关闭自动刷新。
- 修改该设置会即时生效（无需重启扩展）。

## 可用命令

在命令面板（F1 / Ctrl+Shift+P）中可使用：

- `great-stock.setMongoUri` — 通过输入框临时设置 MongoDB URI
- `great-stock.clearSelection` — 清除当前已选择的股票（并清空状态栏显示）
- `great-stock.selectTicker` — 通过命令交互或参数直接选择股票（适合脚本/快捷方式）
- `great-stock.saveMongoPassword` — 将 Mongo 密码保存到 VS Code SecretStorage

## 示例：初始化数据

仓库包含 `data/init_mongo.js`，用于向指定 MongoDB 写入示例股票数据。用法：

```bash
node data/init_mongo.js <mongodb-uri>
```

例如：

```bash
node data/init_mongo.js mongodb://localhost:27017
```

注意：示例脚本会向数据库 `great_stock` 写入 `asset_info` 与 `price_info` 集合的示例数据（并保留 `stocks` 旧示例集合）。扩展默认查询 `asset_info` 与 `price_info`，运行脚本后即可直接在扩展中看到搜索与价格刷新效果。

## 常见问题与排查

- 无法连接：确保 MongoDB 服务可访问，检查 URI、端口、用户/密码。可使用 `node data/init_mongo.js <uri>` 验证写入权限。
- 扩展未激活：检查 `package.json` 中的 `activationEvents` 是否与视图或命令匹配。
- 依赖/模块问题：执行 `npm install`，确认本地环境有必要的构建工具（若出现二进制模块安装问题）。

错误信息通常会在 Extension Development Host 的 DevTools 控制台或输出面板中显示（"Log (Extension Host)"）。

## 安全建议

- 请勿将包含明文凭据的 `mongoUri` 或 `mongoPassword` 提交到公共仓库（本仓库已将默认用户名/密码清空）。
- 推荐在生产环境通过 VS Code SecretStorage 或外部凭据管理服务保存敏感数据。在 README 中保留了迁移到 SecretStorage 的意图说明，但扩展需要额外实现来完成该流程。

## 贡献

请阅读 `CONTRIBUTING.md` 与 `SECURITY.md`，以及 `CHANGELOG.md` 了解变更历史。

欢迎提交 issue 或 PR：

- 建议改进：Webview 中显示连接状态、重试与打开设置按钮；把密码保存到 SecretStorage 并在首次激活时提供迁移提示；添加 CI（如 GitHub Actions）来自动化构建和测试。

## 打包与发布

可使用 `vsce` 打包扩展：

```bash
npm install -g vsce
vsce package

CI 会对编译与打包进行基础检查；如需自动发布可新增工作流并在仓库 Secrets 中配置 `VSCE_PAT`。
```

这会生成 `great-stock-<version>.vsix`，可以在 VS Code 中通过 "Extensions: Install from VSIX..." 安装。

## 许可证

MIT，详见 `LICENSE`。

