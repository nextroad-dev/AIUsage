<p align="center">
  <img src="assets/images/icon.png" width="96" height="96" alt="AI Usage 图标" />
</p>

<h1 align="center">AI Usage</h1>

<p align="center">
  一眼看清你的 AI 订阅还剩多少：用量、剩余额度、重置时间，全都在手机上。
</p>

<p align="center">
  <a href="https://github.com/nextroad-dev/aiusage/releases/latest">下载最新版</a> ·
  <a href="#支持的服务">支持的服务</a> ·
  <a href="#隐私">隐私</a> ·
  <a href="https://afdian.com/a/nextroad">赞助</a>
</p>

---

同时用着 ChatGPT、Copilot、OpenRouter、Kimi……每家的额度规则都不一样：5 小时窗口、每周上限、按月重置、预付余额。AI Usage 把它们放在同一个地方，告诉你**哪个快用完了、什么时候恢复**，免得在关键时刻被限流。

## 功能

- **中转站一键接入**：支持 New API、Sub2API、One API、LiteLLM、Veloera、Done Hub 等中转站，只需站点地址和 Key，自动识别程序类型、站点名称与版本，并显示探测耗时；可选填 System Access Token + User ID，查看账户总余额。
- **就地更新连接**：登录或 API Key 失效时直接更新凭据，无需删号重加，账号名称、月费与提醒设置全部保留；API Key / 中转站 / 自定义 API 重连时也可按需开启「从新历史开始」避免混入旧账号曲线。
- **所有订阅一屏看完**：每个账号的每个额度窗口（5 小时、每周、每月、余额）用横条显示已用与剩余，附重置倒计时；最需要注意的账号排在最前面。
- **刷新结果清楚可追溯**：首页分别显示最近成功更新时间与较新 / 待刷新账号数；旧数据保留实际读取时间与安全的失败原因。失败清单显示账号别名，可打开对应账号或仅重试失败账号；仍遵守服务商的限流等待时间，慢刷新最终完成后会自动更新本机展示。
- **账号收藏、搜索、筛选与用量趋势**：收藏常用账号，按账号名、服务商名称或别名搜索，并与首页的全部、收藏、需要关注、订阅套餐、开放平台或中转站筛选叠加；展开账号详情中的额度可查看当前周期内的本机历史读数趋势，采样间隔较长时曲线会断开。
- **用完预测**：按当前消耗速度估算什么时候会用完；如果早于重置就提前告诉你，并可在即将耗尽前收到提醒（可开关）。
- **余额与花费提醒**：支持低余额提醒、无上限花费预算上限与进度条，并结合近 7 天日均消耗显示预计可用天数。
- **Codex 全局辅助信息**：默认关闭。在 ChatGPT / Codex 详情页的「重置概率」点「开启」，同意独立第三方 [codex.lunarwerx.com](https://codex.lunarwerx.com/) 数据来源后，显示未来 6 / 24 小时的全局重置概率；首页与详情页同步展示，过去 24 小时内确认发生全局重置时还会显示绿色提示并发送一次本地通知。开关对所有 Codex 账号生效；取消同意或关闭后不请求该来源。不会向其发送 API Key、ChatGPT Token、账户 ID 或个人用量。它不是 OpenAI 官方个人额度 API；预测不保证个人额度恢复，也不会修改个人窗口重置时间。过期缓存会明确标注。
- **订阅管理**：显示服务商返回的套餐到期 / 续费日；支持月付 / 年付、手动填写到期日、本地 USD / CNY 参考汇率折算，为每个账号填月费并在首页汇总每月订阅花费；支持账号排序、暂停刷新，以及多账号时的分组筛选和多模型指标折叠。
- **新版本提示**：有新版时在用量页标题下显示一行文字，点一下前往下载；选择不再提示后，同一版本不再出现。
- **及时提醒**：用量超过你设的阈值、用满（100%）的窗口到预计重置时间、余额偏低、花费达到预算、套餐快到期、登录失效时，发本地通知提醒你。预计重置通知会提示刷新确认，不冒充已确认恢复；关闭提醒、暂停或删除账号后立即同步撤回相关待发通知，无需等待下一次联网刷新。
- **双端桌面小组件**：iOS 支持主屏和锁屏小组件；Android 提供原生 2×2 / 4×2 桌面小组件，不打开应用也能看余量，显示实际读取时间或旧数据 / 刷新失败提示；超过重置时间未刷新时保留上次确认用量并标明「待重置」，支持点击刷新。
- **安全与迁移**：面容 / 指纹应用锁（切到后台 30 秒后自动锁定）；纯本地零服务器加密备份与换机导入导出（PBKDF2 + AES-256-GCM），可选仅备份配置或包含加密凭据。
- **好用的细节**：中文 / English（可跟随系统）、浅色 / 深色、7 种主题色、首页额度可切换显示已用或剩余比例、流畅的动画与触觉反馈，并尊重系统的「减弱动态效果」。

## 下载与安装

前往 [Releases](https://github.com/nextroad-dev/aiusage/releases/latest) 下载最新版本。

### Android

下载 `AIUsage-*-arm64-v8a.apk`（绝大多数手机）；较旧的 32 位手机选 `armeabi-v7a`，不确定就选 `universal`（通用包，体积最大）。在手机上打开安装（首次需要允许「安装未知来源应用」）。

### iOS

下载 `AIUsage-*-unsigned.ipa`。这是**未签名**的安装包，需要用 [Sideloadly](https://sideloadly.io/) 或 [AltStore](https://altstore.io/) 配合你的 Apple ID 签名后安装：

1. 在电脑上安装 Sideloadly（Windows 还需要安装官网版 iTunes），用数据线连接 iPhone。
2. 把 IPA 拖进 Sideloadly，填入 Apple ID，点击 Start。
3. 在 iPhone「设置 → 通用 → VPN 与设备管理」中信任该开发者。
4. iOS 16 及以上需打开「设置 → 隐私与安全性 → 开发者模式」。

> 使用免费 Apple ID 签名时：应用 7 天后需要重新签名（数据会保留）；免费账号不支持 App Group，主屏小组件不会显示数据，其他功能正常。

## 支持的服务

| 服务                                                                   | 连接方式                                                 | 显示内容                                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| ChatGPT / Codex                                                        | 浏览器登录                                               | 5 小时窗口、每周窗口、额度余额、套餐有效期；独立第三方全局重置概率与近期全局重置提示               |
| GitHub Copilot                                                         | 个人访问令牌（Token）                                    | Premium 请求、Chat、代码补全用量                                                                   |
| OpenRouter                                                             | 浏览器登录 / API Key                                     | 额度余额、Key 限额、今日 / 本周 / 本月花费                                                         |
| Cline / ClinePass                                                      | API Key                                                  | ClinePass 的 5 小时 / 每周 / 每月用量与套餐到期日；额度余额（含组织余额）                          |
| **中转站**（New API、Sub2API、One API、LiteLLM、Veloera、Done Hub 等） | 站点地址 + API Key（可选 System Access Token + User ID） | Key 额度、已用、剩余余额（按站点设置的货币显示）；可选读取账户总余额，显示站点类型、版本与探测耗时 |
| OpenAI 开放平台                                                        | Admin API Key                                            | 组织本月与今日花费                                                                                 |
| Anthropic 开放平台                                                     | Admin API Key                                            | 组织本月与今日花费                                                                                 |
| Kimi Code                                                              | API Key                                                  | 5 小时窗口、每月额度                                                                               |
| Kimi 开放平台                                                          | API Key                                                  | 可用余额                                                                                           |
| MiniMax Token Plan                                                     | API Key                                                  | 5 小时窗口                                                                                         |
| GLM Coding Plan（z.ai）                                                | API Key                                                  | Token 用量                                                                                         |
| DeepSeek 开放平台                                                      | API Key                                                  | 可用余额                                                                                           |
| Poe                                                                    | API Key                                                  | 积分余额                                                                                           |
| Runway 开放平台                                                        | API Key                                                  | API 积分余额（不含网页订阅积分）                                                                   |
| Command Code                                                           | API Key                                                  | 5 小时 / 每周窗口与各类积分（实验性接口）                                                          |
| OpenCode Go                                                            | API Key                                                  | Go 订阅额度                                                                                        |
| SiliconFlow（硅基流动）                                                | API Key                                                  | 可用余额、充值余额（中国 / 国际站点）                                                              |
| 302.AI                                                                 | API Key                                                  | 可用余额（需在控制台为 Key 开启余额查询权限）                                                      |
| NanoGPT                                                                | API Key                                                  | USD 余额（不含 Nano 币余额与订阅额度）                                                              |
| Novita AI                                                              | API Key                                                  | 可用 USD 余额（含服务商计算的可用信用额度，非单独现金余额）                                          |
| Venice AI                                                              | API Key                                                  | 当前 Key 返回的 USD 与 DIEM 余额，分开显示                                                          |
| AI/ML API                                                              | API Key                                                  | USD 余额（v2 billing 接口）                                                                         |
| Vercel AI Gateway                                                      | AI Gateway API Key                                       | 剩余 USD 余额（不含 Token Pass）                                                                    |
| 自定义 API（JSON Spec）                                                | JSON Spec + API Key                                      | 按声明式 Spec 将任意 HTTPS JSON 接口映射为余额、百分比或用量                                       |

- **浏览器登录**：在系统浏览器里完成授权，自动回到应用，无需复制任何验证码。
- **OpenRouter** 浏览器授权会生成一个属于你的 API Key；查看整个账户余额需要 Management Key。
- **中转站**：只需填写站点地址和 Key，点「智能识别」后自动判断程序类型（New API / Sub2API / One API / LiteLLM / Veloera / Done Hub / OpenAI 兼容）、读取站点名称、版本、探测耗时和余额；可选填 System Access Token + User ID 查询账户总余额。之后刷新直接使用识别出的方式查询，失效时才重新识别。
- **自定义 API（JSON Spec）**：粘贴或编辑声明式 JSON Spec，把 HTTPS JSON 接口的返回字段映射为余额、百分比或用量；不会执行任何代码，只会请求 Spec 中列出的 URL。
- **OpenAI / Anthropic 开放平台**需要组织的 Admin API Key（普通项目 Key 无权读取费用）；两家都不提供余额接口，因此显示花费。
- **Antigravity（实验性）**：已加入复用 PC OAuth 的浏览器登录与额度采集实现，需配置匹配的桌面客户端参数并重新构建原生应用；Android/iOS 真实登录尚未验证。配置与验收步骤见 [接入说明](ANTIGRAVITY.md)。
- **新增开放平台接入**：NanoGPT、Novita AI、Venice AI、AI/ML API 和 Vercel AI Gateway 使用只读余额接口；已完成合成响应测试，尚未进行真实账号互通验证。字段单位、权限、来源及未测项见 [接入契约说明](docs/provider-integrations.md)。
- **暂不支持**：Claude / Claude Code 订阅（Anthropic 条款不允许第三方读取用量）、Cursor、OpenCode Zen、MiniMax 与智谱 GLM 的开放平台按量余额（暂无公开的余额接口）。

> 部分服务的用量接口并非官方公开 API，服务商调整后可能暂时失效；遇到问题欢迎提 [Issue](https://github.com/nextroad-dev/aiusage/issues)。

## 隐私

- **没有服务器**：应用直接向各服务商请求个人用量。全局重置模块直接读取 codex.lunarwerx.com 的公开数据，不发送 ChatGPT Token、账户 ID 或个人用量。
- **版本检查**：应用每隔几小时读取一次本仓库在 GitHub 上的最新 Release，用来提示新版本；请求不携带任何账号或用量信息。
- **凭据只存在本机**：API Key 和登录令牌保存在系统钥匙串（iOS Keychain / Android Keystore）中，不会上传。
- **用量历史只存在本机**：保存在应用的本地数据库里，可在「设置 → 数据」一键全部删除。
- **本地加密备份**：备份在设备上用你的密码加密（PBKDF2 + AES-256-GCM）后导出，可选择仅含配置或包含加密凭据；恢复同样在本机完成，不经过任何服务器。
- **无广告、无统计**：不收集任何使用数据。
- **第三方公共数据**：只有同意来源并开启开关后，应用才在前台及系统允许的后台刷新中读取 codex.lunarwerx.com 的公开数据；关闭会隐藏模块并中止进行中的公共请求。只请求预测这一个接口（`/api/v1/forecast`），至少间隔 5 分钟，缓存保存在本机；网络失败可显示旧数据，第三方不可访问不代表 Codex 故障。展示概率的区域提供可点击的 `Data: codex.lunarwerx.com` 署名并链接至 [codex.lunarwerx.com](https://codex.lunarwerx.com/)。
- 浏览器登录使用本机 `127.0.0.1` 临时回调，只在登录过程中短暂开启，授权完成后立即关闭。

## 常见问题

**为什么数据不是实时的？**
打开应用时会自动刷新，也可以点右上角的刷新按钮。后台刷新由系统调度，频率取决于你使用应用的习惯。

「最近成功更新」只代表最近一次成功读取的时间，不代表所有账号都已刷新。首页的较新 / 待刷新计数会排除暂停和历史只读账号；超过 6 小时或刷新失败的读数会明确标注，但仍保留上次确认值。较新也不代表实时数据。余额的日均消耗与预计可用天数以最后真实读数为计算锚点，离线时间不会被当成新的零消耗采样。

**「按当前速度约 X 后用完」准吗？**
只有一次读数时，应用可根据已知窗口的周期平均用量提示「可能在重置前用完」。同一周期内的真实读数相隔至少 15 分钟、且已用比例增加超过 2 个百分点后，应用才按实测速度估算剩余时间（同时参考整周期平均与近期消耗速度，取更紧迫者）。

**Codex 全局重置概率代表我的额度会恢复吗？**
不代表。它是 codex.lunarwerx.com 对额外全局重置的预测，不是个人额度倒计时。个人额度仍以账户接口及 ChatGPT / Codex 本身为准。过去 24 小时内来源确认发生过全局重置时，应用会在首页与详情页显示提示，并发送一次本地通知（受全局提醒开关与「Codex 提前重置时通知我」控制）。

## 参与开发

基于 React Native + Expo，Windows 上即可开发：

```bash
npm install
npm run check         # 类型检查 + lint + 全量测试，四项覆盖率均须为 100%
npm run test:coverage # 单独生成 src 覆盖率报告（coverage/v8/index.html）
npx expo start        # 启动开发服务器
```

- Expo Go 可以运行本应用，但浏览器登录回调、主屏小组件和后台刷新需要原生构建。
- `tools/probe` 可用真实账号验证服务商接口（`node tools/probe/probe.mjs list`）。
- 公共数据契约、缓存与限流、故障隔离及移动端验证清单见 [Codex Reset 集成说明](docs/codex-reset.md)。
- 本轮查询/刷新与界面优化的 SQL 计数、回归结果、复现命令和未完成的真机检查见 [优化验收说明](docs/optimization-verification.md)。
- 推送 `v*` 标签（如 `v1.0.3`）会通过 GitHub Actions 自动构建 Android APK 与未签名 iOS IPA，并发布到 Releases。发布前先在 `.github/changes/<标签>.md` 写好该版本的更新日志，并同步修改 `app.json` 中的 `version`；Release 说明会自动拼接更新日志与安装指南。

## 赞助

AI Usage 免费且没有广告。如果它对你有帮助，欢迎在 [爱发电](https://afdian.com/a/nextroad) 支持开发 ❤️
