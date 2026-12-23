# 测试与覆盖率

运行 `npm run check` 执行类型检查、ESLint 和全量 Jest 覆盖率检查。仅运行覆盖率时使用：

```sh
npm run test:coverage -- --ci --detectOpenHandles
```

Jest 对 `src/**/*.{ts,tsx}` 统计语句、分支、函数和行覆盖率，包括尚未被测试导入的源文件。仅排除测试目录、测试文件和 TypeScript 声明文件。四项全局门槛均为 100%，任一项不足时命令失败；GitHub Actions CI 执行同一覆盖率命令。

报告写入 `coverage/v8/`：`index.html` 可浏览各文件，`coverage-summary.json` 提供汇总，`lcov.info` 可供外部工具读取。报告是本地产物，不提交到仓库。

使用 V8 收集覆盖率，避免 Babel 插入的计数器破坏需要序列化执行的 Expo 小组件闭包。Jest 的 Babel 转换保留项目 Hermes 目标支持的原生 async，并将动态导入转换为测试环境可执行的模块调用；此配置仅影响 Jest。

测试覆盖服务商解析、凭据保存与回滚、超时和刷新并发、数据库与通知、页面交互，以及原生模块适配边界。100% 表示统计范围内的源码已在测试中执行，不涵盖 Kotlin、Swift、系统 UI 或真实服务商账号的端到端行为，也不保证不存在缺陷。
