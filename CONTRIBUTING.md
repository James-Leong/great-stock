# 贡献指南

感谢你对 Great Stock 的关注！欢迎通过 Issue 或 Pull Request 参与贡献。

- 先在 Issue 中讨论想法和实现方案。
- Fork 仓库并基于 `main` 创建特性分支。
- 运行与验证：`npm ci && npm run compile`；调试用 VS Code F5。
- 遵循语义化提交（可选）：feat/fix/chore/docs/test/build 等。
- 请更新 README/CHANGELOG 中相关文档与改动记录。

开发建议：
- 避免将敏感信息提交到仓库（URI/密码等）。
- TypeScript 开启严格模式，保持 `npm run compile` 通过。
- 编写最小但有效的测试/样例（未来会补充自动化测试）。