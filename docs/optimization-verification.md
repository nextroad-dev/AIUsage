# 状态、查询、服务接入与体验优化验收

## 本轮范围

- 保留 React Query 的服务端/数据库查询职责和现有 Context；源码中没有 Zustand 使用，移除未使用的直接依赖并保持 manifest/lock 一致。
- `loadView` 定向加载单账户，复用已读取的账户；总览批量读取 health/favorite，每块最多 400 个参数。不改数据库 schema、凭据格式或历史账户结构。
- 全量刷新最多 4 个 worker。可识别的 provider 失败保留 failed outcome 与 backoff；未知基础设施错误在队列全部 settle 后继续 reject，不伪装成空成功。快照/健康写入失败不误归类为网络失败。
- 修复独立审查发现的 OAuth 边界：Codex / Antigravity 的 HTTP 错误及明确无效 token 响应规范化为 provider 错误；429 保留 Retry-After 和注入时钟；未知读取/凭据存储异常继续传播。
- 新增 NanoGPT、Novita AI、Venice AI、AI/ML API、Vercel AI Gateway 只读余额接入；字段、币种、来源强弱与 live 验证边界见 [接入契约](provider-integrations.md)。
- 总览增加本地搜索、筛选叠加、数量及无结果恢复；添加页解释接入要求；首页和详情页区分加载、存储错误、空状态，并安全反馈手动刷新失败。保留现有主题样式，中英新文案、标签与交互有测试覆盖。

## SQL 读取量化

测试：`src/data/__tests__/load.performance.test.ts`。同一 Node 内存 SQLite fixture，对比保留在测试中的优化前数据流与当前实现，统计 driver 的 `first` / `all` 调用，并断言完整 AccountView、预测及 burnStats 一致。

| 场景 | 优化前 | 优化后 | 读取减少 |
| --- | ---: | ---: | ---: |
| 1 个自动账户的总览 | 13 | 12 | 7.7% |
| 10 个自动账户的总览 | 76 | 48 | 36.8% |
| 10 个自动账户中打开一个详情 | 76 | 12 | 84.2% |

这些是该 fixture 的 SQL 读取次数，不是跨设备耗时、FPS、内存、启动速度或电量的性能承诺。总览的快照和预测历史仍按账户读取；全局价格等现有聚合设置仍整体读取。

## 自动验证结果

OAuth 队列阻塞修复前，曾在当时生产代码修改完成后串行执行以下检查；均完成并正常退出。环境为 Linux、Node v24.22.1。后续超时修复的最终复验见下文。

| 检查 | 结果 |
| --- | --- |
| TypeScript 全项目 `tsc --noEmit` | 通过 |
| 项目标准 lint（`expo lint`） | 通过 |
| 修改过的 32 个 TS/TSX 文件主动 LSP 检查 | 0 个 error，32 个均获得有效结果 |
| 全量 Jest，`--runInBand --ci --detectOpenHandles` | 67 suites / 829 tests 通过，正常退出 |
| 独立 probe mapping 测试 | 6 / 6 通过 |
| Expo iOS JS export，单 worker、禁用 bytecode | 通过 |
| Expo Android JS export，单 worker、禁用 bytecode | 通过 |
| manifest / lock 根依赖一致性 | 通过，无 Zustand 条目 |
| `git diff --check` | 通过 |
| 独立源码审查 | 数据/刷新、provider/UI 两路；OAuth P1 修复后复核关闭，最后 UI 增量复核无问题 |

此前普通 Jest 运行曾出现“结束后 1 秒未退出”的警告，之后也正常退出。使用 `--detectOpenHandles` 的两次全量运行均正常退出，未报告持续未释放句柄；没有使用 `--forceExit`、跳过测试或改生产代码来隐藏警告。此前延迟警告的来源尚未确定，不能据此推断原生运行时绝无资源泄漏。

额外尝试 `eslint .` 时，超出项目标准 lint 范围的既有 `tools/probe/lib.mjs:87` 命中 `expo/no-dynamic-env-var`，另有 3 个既有 warning。该脚本本轮未修改；没有为此扩大修改范围。上表“lint 通过”明确指项目的 `expo lint`，不是 `eslint .`。

### 复现命令

以下直接调用项目已安装的入口，与对应 npm script 使用相同的 TypeScript / Expo / Jest；单进程和内存上限用于控制验证资源。

```sh
node --max-old-space-size=768 node_modules/typescript/bin/tsc --noEmit
CI=1 node --max-old-space-size=768 node_modules/expo/bin/cli lint
node --max-old-space-size=768 node_modules/jest/bin/jest.js --runInBand --ci --detectOpenHandles
node --test --test-reporter=tap tools/probe/test/mapping.test.mjs
CI=1 NODE_OPTIONS=--max-old-space-size=768 node node_modules/expo/bin/cli export --platform ios --no-bytecode --max-workers 1 --output-dir /tmp/aiusage-export-ios
CI=1 NODE_OPTIONS=--max-old-space-size=768 node node_modules/expo/bin/cli export --platform android --no-bytecode --max-workers 1 --output-dir /tmp/aiusage-export-android
git diff --check
```

JS export 只证明两端 Metro/React Compiler 转换及资源解析可完成。`--no-bytecode` 仅用于这次验证，没有修改应用构建配置，不能当成 Hermes 编译、APK/IPA 构建、安装或真机运行结果。导出文件保存在 `/tmp`，未加入仓库。

## OAuth 队列阻塞修复复验（2026-12-23）

独立审计发现，前四个过期 Codex 账户的 token 请求若一直不返回，会占满新增的四 worker 队列，阻塞后续健康账户。周期 budget 只限制调用方等待，不能解除这个阻塞。

修复为 token 请求与成功响应体读取设置共享的 10 秒截止时间。超时先以 `TimeoutError` 结束调用，再触发 abort；即使底层忽略取消，刷新任务也能结束，迟到响应不会保存或覆盖凭据。各结束路径清理定时器，保留原有 HTTP、Retry-After、未知异常及旧凭据处理语义，不增加自动重试。

最终复验使用“原暂存内容 + 本次三个修复文件”的隔离副本，未混入共享工作区期间新增的其他改动；环境为 Linux、Node v24.22.1。

| 检查 | 结果 |
| --- | --- |
| 新增超时单元测试 | 18 项通过，覆盖请求/响应体挂起、共享截止时间、abort 竞争、迟到结果与定时器清理 |
| 新增队列集成回归 | 2 项通过；同一测试对修复前暂存版本均失败；覆盖第五账户持久化、旧数据保留及下一轮恢复 |
| 全项目 TypeScript / 标准 lint | 通过 |
| 全量 Jest，`--runInBand --ci --detectOpenHandles` | 68 suites / 849 tests 通过，正常退出，未报告持续未释放句柄 |
| 独立 probe mapping 测试 | 6 / 6 通过 |
| iOS / Android JS export | 均通过，单 worker、禁用 bytecode |
| 独立修复复核 | 原 P2 阻塞路径关闭，未发现修复新增的 P0/P1/P2 |

Jest 仍输出部分 React `act(...)` 和 Expo Go 通知兼容性警告，未屏蔽日志或使用 `--forceExit`。真实服务端可能在超时前已经轮换 token；若响应丢失，仍可能需要重新登录。忽略 abort 的底层网络连接不保证立即终止，截止时间保证的是刷新任务能及时结束。

## 尚未验证 / 发布前检查

本环境没有可用的 Xcode、Android emulator 或 adb，没有使用真实服务凭据，也没有进行付费模型请求。项目仅配置 iOS / Android；Web 预览因不支持该平台被拒绝，未为预览新增 Web 平台。

- [ ] 在 iOS / Android 执行原生构建、安装及冷启动，确认已有账户、历史及凭据兼容。
- [ ] 两种语言、浅色/深色、小屏及大字体下检查搜索框、筛选条、账号卡片、错误提示和添加页，确认无遮挡和截断。
- [ ] VoiceOver / TalkBack 检查搜索标签、清除按钮、选中筛选、刷新状态及错误通知；测试断言不等于读屏真机验收。
- [ ] 本地账户搜索叠加筛选、清除、无结果恢复，以及初始化失败/加载中/首次空状态、刷新失败/恢复的真实交互检查。
- [ ] 用用户自行保管的最小权限 Key 验证五家余额，与同一时间和同一 Key/账户范围的控制台数值核对；币种分开，不求和重复账户。
- [ ] 特别重新获取 Venice 当前官方 reference，核对 USD / DIEM 字段、Key 权限及作用域；当前环境只有服务商发布内容的镜像佐证，不能宣称已直接核验官方页面。
- [ ] 真实 OAuth 临期/过期、429/恢复、网络离线/恢复、后台刷新和双端小组件检查；Antigravity 仍保留既有实验性边界。

本验收不包含发版或应用版本号变更。自动回归和源码审查通过，不代表上述设备与真实账户检查已经完成。
