// English source text -> Chinese. Keep in sync with t('...') calls and the dynamic strings that
// are translated at render time (registry notes, meter labels, service messages).
// A test enforces coverage.
export const zh: Record<string, string> = {
  'Latest successful update {ago}': '最近成功更新：{ago}',
  'No successful updates yet': '尚未成功更新',
  'Up to date: {current}/{total} · Need refresh: {n}': '较新：{current}/{total} · 待刷新：{n}',
  'Cached reading · {ago}': '缓存读数 · {ago}',
  'Reading time unavailable': '读数时间不可用',
  'No accounts were due for refresh.': '没有需要刷新的账号。',
  'Retry after {time}': '请在 {time} 后重试',
  'Open {name}': '打开 {name}',
  'Retry failed accounts only': '仅重试失败账号',
  'Refresh was skipped. Please wait before retrying.': '已跳过刷新，请稍候重试。',
  'The service returned an error. Please try again later.': '服务返回错误，请稍后重试。',
  'Read {time}': '读取于 {time}',
  'Old data': '旧数据',
  'Refresh failed': '刷新失败',
  'Read time unknown': '读取时间未知',
  'Enter a number greater than 0, or leave blank to clear.':
    '请输入大于 0 的数字，或留空以清除设置。',
  'Admin API key': 'Admin API Key',
  'API balance · AI Gateway API key': 'API 余额 · AI Gateway API Key',
  'Shows the API USD balance only, not Nano currency or subscription quota.':
    '仅显示 API 美元余额，不包含 Nano 代币或订阅额度。',
  'Shows available balance, including available credit; components are not added again.':
    '显示可用余额（含可用授信），不重复累加各余额项。',
  'USD and DIEM balances are separate units. Accepts inference or admin API keys.':
    'USD 与 DIEM 余额单位不同，分别显示。支持推理或管理员 API Key。',
  'Shows the account balance in USD, not estimated model credits.':
    '显示账户美元余额，而非估算的模型点数。',
  'Needs an AI Gateway API key. Shows remaining USD balance, excluding Token Pass credit.':
    '需要 AI Gateway API Key，显示剩余美元余额，不含 Token Pass 额度。',
  'DIEM balance': 'DIEM 余额',
  'Refresh could not finish. Please try again.': '刷新未能完成，请重试。',
  'Search accounts': '搜索账号',
  'Account name or provider': '账号名称或服务商',
  'Showing {shown} of {total} accounts': '显示 {shown} / {total} 个账号',
  'Clear search': '清除搜索',
  'No accounts match "{query}" in this view.': '此视图中没有与“{query}”匹配的账号。',
  'Show all accounts': '显示全部账号',
  'Loading accounts': '正在加载账号',
  'Provider name or alias': '服务商名称或别名',
  'Sign in / API key': '登录 / API Key',
  'Subscription quotas and API billing are separate. Check the connection requirements below.':
    '订阅额度与 API 计费相互独立，请先查看下方的接入要求。',
  'Experimental desktop OAuth sign-in. Mobile compatibility is not verified.':
    '实验性 PC OAuth 登录，手机兼容性尚未验证。',
  'Antigravity OAuth client configuration is missing from this build.':
    '此构建缺少 Antigravity OAuth 客户端配置。',
  'Experimental: sign in to Google in the browser to read Antigravity quotas.':
    '实验性功能：在浏览器登录 Google，读取 Antigravity 额度。',

  'Subscription quota · ChatGPT sign-in': '订阅剩余额度 · ChatGPT 登录',
  'Copilot quota · GitHub sign-in or personal access token':
    'Copilot 额度 · GitHub 登录或个人访问令牌',
  'Key usage · Sign in or use an API key (management key for balance)':
    'Key 用量 · 登录或使用 API Key（查账户余额需管理 Key）',
  'Relay balance · Site address and API key': '中转站余额 · 站点地址和 API Key',
  'Model quotas · Experimental browser sign-in': '模型额度 · 实验性浏览器登录',
  'Credits and ClinePass quota · API key': '积分余额与 ClinePass 额度 · API Key',
  'Organization API spend · Admin API key': '组织 API 花费 · 需组织 Admin API Key',
  'Subscription quota · API key': '订阅额度 · API Key',
  'API balance · API key': 'API 账户余额 · API Key',
  'Point balance · API key': '积分余额 · API Key',
  'API credits · API key': 'API 积分余额 · API Key',
  'Quota and credits · API key': '额度和积分 · API Key',
  'At this cycle’s average pace, quota may run out before reset.':
    '按本周期平均速度，额度可能在重置前用完。',

  'The signed-in account does not match the existing account.': '登录的账号与原账号不一致。',
  'Reconnect account': '重新连接账号',
  'Check and reconnect': '验证并重新连接',
  'The credential was rejected. Reconnect this account.': '凭据已失效，请重新连接此账号。',
  'Make sure you sign in to the same account. The service may not provide an identity to verify.':
    '请确保登录的是同一个账号，服务商可能无法提供可核验的身份信息。',
  'Reset date: {date}': '重置日期：{date}',
  'Usage history': '用量趋势',
  'Not enough readings to show a trend.': '读数不足，暂时无法显示趋势。',
  'Last 35 days': '最近 35 天',
  'Reading {date}: {value}': '{date} 读数：{value}',
  'Quota display': '额度显示',
  All: '全部',
  'Filter accounts': '筛选账号',
  Favorites: '收藏',
  'Needs attention': '需要关注',
  'No accounts in this view.': '此视图中没有账号。',
  'Add to favorites': '加入收藏',
  'Remove from favorites': '取消收藏',

  // notifications: short titles, the account in the body
  'Sign in again': '需要重新登录',
  '{name}: the login was rejected, usage cannot update.': '{name}：登录已失效，用量无法更新。',
  'Plan ends {date}': '套餐 {date} 到期',
  '{name}: ends or renews within a day.': '{name}：1 天内到期或续费。',
  '{name}: ends or renews in {n} days.': '{name}：{n} 天后到期或续费。',
  '{meter} at {pct}': '{meter}已用 {pct}',
  '{name}: resets in {time}.': '{name}：{time}后重置。',
  '{meter} has reset': '{meter}已重置',
  '{meter} reset time reached': '预计{meter}已到重置时间',
  '{name}: the expected reset time has arrived. Refresh to confirm your quota.':
    '{name}：预计已到重置时间，请刷新确认额度。',
  'Codex quota reset early': 'Codex 额度已提前重置',
  'Show details': '展开详情',
  Quota: '额度',
  'Send a test notification': '发送测试通知',
  'Test notification': '测试通知',
  'Alerts from AI Usage look like this.': 'AI Usage 的提醒会这样显示。',
  'Could not send the notification': '通知发送失败',
  'Check the notification permission.': '请检查通知权限。',
  'Show less': '收起',
  'Tell me when Codex resets early': 'Codex 提前重置时通知我',
  '{name}: the quota is available again.': '{name}：额度已恢复。',
  // Codex Reset public data
  'Reset chance': '重置概率',
  'Next 6 hours': '未来 6 小时',
  'Next 24 hours': '未来 24 小时',
  'Turn off reset chance': '关闭重置概率',
  'Codex reset chance': 'Codex 重置概率',
  '6H reset chance': '6H重置概率',
  '24H reset chance': '24H重置概率',
  'Reset odds and the latest global reset status are fetched directly from codex.lunarwerx.com, an independent service, not OpenAI. It shows 6-hour and 24-hour reset probabilities. While this switch is on, a global reset from the last 24 hours may also trigger a local notification. Your API keys, ChatGPT access tokens, account IDs and personal usage are never sent to this site. Predictions do not guarantee your personal quota will recover. Allow public requests while this switch is on, including background refresh when available?':
    '重置概率和最近一次全局重置状态直接从 codex.lunarwerx.com 获取，它是独立第三方服务，并非 OpenAI。这里显示未来 6 小时和 24 小时的重置概率；开启期间，过去 24 小时内的全局重置也可能触发一条本地通知。你的 API Key、ChatGPT 登录令牌、账户 ID 和个人用量都不会发送给该网站。预测不保证你的个人额度恢复。是否同意在开关开启期间请求这些公共数据，包括系统允许的后台刷新？',
  'Global reset occurred {ago}': '{ago}发生过全局重置',
  'Codex global reset occurred': 'Codex 已发生全局重置',
  'A global reset happened {ago}. Refresh to check your quota. (Source: codex.lunarwerx.com)':
    '约 {ago}发生过全局重置，可刷新查看个人额度。（来源：codex.lunarwerx.com）',
  'Turn on': '开启',
  Low: '较低',
  Possible: '有可能',
  High: '较高',
  Now: '现在',
  'Outdated data': '数据已过期',
  // compact meter rows
  Due: '待重置',
  'Enable Codex Reset?': '开启 Codex Reset？',
  'Agree and enable': '同意并开启',
  'Could not save the public data setting': '公共数据设置未能保存',
  'Try changing the switch again.': '请重新操作开关。',
  'Today {time}': '今天 {time}',
  'Yesterday {time}': '昨天 {time}',
  Unknown: '未知',
  'No public data available.': '暂无可用的公共数据。',
  'Source updated {time}': '来源更新时间：{time}',
  'Outdated data — showing the last available copy.': '数据已过期，当前显示最后可用的缓存。',
  'Codex Reset is rate limited. Retry later.': 'Codex Reset 请求受限，请稍后重试。',
  'Codex Reset request timed out.': 'Codex Reset 请求超时。',
  'Codex Reset returned unrecognized data.': 'Codex Reset 返回的数据无法识别。',
  'Codex Reset data unavailable. This does not indicate a Codex outage.':
    'Codex Reset 数据暂不可用，这不代表 Codex 服务故障。',
  // units / relative time
  used: '已用',
  balance: '余额',
  'of {limit}': '共 {limit}',
  'just now': '刚刚',
  '{n}m ago': '{n} 分钟前',
  '{n}h ago': '{n} 小时前',
  '{n}d ago': '{n} 天前',
  '{n}d': '{n}天',
  '{n}h': '{n}小时',
  '{n}m': '{n}分',
  'Updated {ago}': '{ago}更新',
  'Resets in {time}': '{time}后重置',
  'Reset due': '已到重置时间',

  // navigation / titles
  Usage: '用量',
  Settings: '设置',
  'Add account': '添加账号',
  Add: '添加',
  Accounts: '账号',

  // overview
  'Add your first account': '添加第一个账号',
  'Open this account to sign in again.': '请打开此账号重新登录。',
  'Tap refresh to load usage.': '点击刷新以加载用量。',
  Refresh: '刷新',
  General: '通用',
  On: '开启',
  Account: '账号',
  Background: '后台',
  // API relays
  'API relay': '中转站',
  'Updated 1 account': '已刷新 1 个账号',
  'Updated {n} accounts': '已刷新 {n} 个账号',
  '1 account could not be refreshed': '1 个账号刷新失败',
  '{n} accounts could not be refreshed': '{n} 个账号刷新失败',
  'Refresh took too long. Some accounts may update a little later.':
    '刷新超时，部分账号可能稍后才会更新。',
  Dismiss: '关闭',
  Subscriptions: '订阅套餐',
  'Open platforms': '开放平台',
  Relays: '中转站',
  Other: '其他',
  '+{n} more': '还有 {n} 项',
  'New version {version} available': '有新版本 v{version}，点击下载',
  'Dismiss this version': '不再提示此版本',
  'Tip the author': '打赏作者',
  Afdian: '爱发电',
  Close: '关闭',
  // pay-as-you-go API accounts are all "<brand> Open Platform" / "<品牌> 开放平台"
  'OpenAI Open Platform': 'OpenAI 开放平台',
  'Anthropic Open Platform': 'Anthropic 开放平台',
  'Kimi Open Platform': 'Kimi 开放平台',
  'DeepSeek Open Platform': 'DeepSeek 开放平台',
  'Runway Open Platform': 'Runway 开放平台',
  "Needs an Admin API key (sk-admin-…) from platform.openai.com > Settings > Admin keys. Shows the organization's spend this month and today.":
    '需要 Admin API Key（sk-admin-…），在 platform.openai.com 的 Settings > Admin keys 中创建。显示组织本月与今日的花费。',
  "Needs an Admin API key (sk-ant-admin…) from platform.claude.com > Settings > Admin keys. Shows the organization's spend this month and today.":
    '需要 Admin API Key（sk-ant-admin…），在 platform.claude.com 的 Settings > Admin keys 中创建。显示组织本月与今日的花费。',
  'This key has no quota limit, so only spending can be shown: no remaining amount and no alerts. Set a quota for this key on the Tokens page of the relay site, then detect again.':
    '这个 Key 没有设置额度上限，只能显示已用金额：无法计算剩余额度，也无法在快用完时提醒你。请到中转站后台的「令牌」页面为该 Key 设置额度上限，然后重新识别。',
  'This key has no quota limit, so only spending can be shown: no remaining amount and no alerts. Set a quota limit for this key in the relay site, then detect again.':
    '这个 Key 没有设置额度上限，只能显示已用金额：无法计算剩余额度，也无法在快用完时提醒你。请到中转站后台为该 Key 设置额度上限，然后重新识别。',
  'Price currency': '月费货币',
  'New API, Sub2API, One API and other OpenAI-compatible relays: enter the site address and key, the rest is detected.':
    '支持 New API、Sub2API、One API 及其他 OpenAI 兼容中转站：只需填写站点地址和 Key，其余自动识别。',
  'User ID (optional)': '用户 ID（可选）',
  'For account-wide balance': '用于查询账户总余额',
  'Account-wide balance': '账户总余额',
  'Or enter a System Access Token with your User ID to view the total account balance.':
    '或输入系统访问令牌与用户 ID，查看账户总余额。',
  'Site address': '站点地址',
  Detect: '智能识别',
  Detected: '识别结果',
  'Enter a valid address, e.g. https://api.example.com':
    '请输入有效地址，例如 https://api.example.com',
  'Could not reach this address.': '无法连接这个地址。',
  'Use https://. Plain http:// is only allowed for addresses on your own network.':
    '请使用 https://。http:// 仅允许用于本机或局域网地址。',
  'Unrecognised software': '未识别的程序',
  Used: '已使用',
  Total: '总额度',
  Unlimited: '不限额',
  'This site does not expose a balance for this key, so it cannot be tracked.':
    '该站点没有开放这个 Key 的余额查询，暂时无法追踪。',
  'The key was rejected.': 'Key 被拒绝。',
  'Key is valid': 'Key 有效',
  'Key could not be checked': '无法验证 Key',
  'OpenAI compatible': '兼容 OpenAI',
  'Key quota': 'Key 额度',
  'Key usage': 'Key 用量',
  'Theme color': '主题色',
  Blue: '蓝色',
  Indigo: '靛蓝',
  Violet: '紫色',
  Pink: '粉色',
  Orange: '橙色',
  Green: '绿色',
  Teal: '青色',
  'Search providers': '搜索提供商',
  'No provider matches "{query}".': '没有找到与“{query}”匹配的提供商。',
  'Browser sign-in is not in this build, so a sign-in code is used instead. Install the current development build to sign in through the browser.':
    '当前版本不包含浏览器登录，已改用登录码登录。安装最新的开发版即可使用浏览器登录。',
  'Browser sign-in is not in this build. Use an API key, or install the current development build to sign in through the browser.':
    '当前版本不包含浏览器登录。请使用 API Key，或安装最新的开发版以使用浏览器登录。',
  Details: '详情',
  'No usage data.': '暂无用量数据。',

  // status badges
  Manual: '手动',
  'Not loaded yet': '尚未加载',
  'Login expired': '登录已失效',
  Unsupported: '不支持',
  Error: '出错',
  'Error, data from {ago}': '出错，数据来自 {ago}',

  // add flow
  'Manual (automatic support coming)': '手动（自动采集待支持）',
  'Manual only': '仅手动',
  'API key': 'API Key',
  'Sign in': '登录',
  'Custom API': '自定义 API',
  JSON: 'JSON',
  'JSON spec + API key': 'JSON Spec + API Key',
  'Paste or edit the spec JSON': '粘贴或编辑 Spec JSON',
  Template: '模板',
  'Spec JSON': 'Spec JSON',
  Balance: '余额',
  Percent: '百分比',
  'Monthly quota': '每月额度',
  'Show a remaining balance from a JSON field, such as account credits.':
    '从 JSON 字段显示剩余余额，例如账户额度。',
  'Show usage against a limit, optionally with a reset time.':
    '显示用量与上限的对比，可选显示重置时间。',
  'Show a percentage used, such as a session or weekly window.':
    '显示已用百分比，例如会话或每周窗口。',
  'Track by hand for now': '暂时手动记录',
  'No usable data source': '没有可用的数据来源',
  'Unknown provider.': '未知的服务商。',
  'Automatic collection for this provider is not available yet. You can track it by hand and it will switch over later.':
    '此服务商暂不支持自动采集。可先手动记录，之后会切换为自动。',
  Name: '名称',
  Region: '区域',
  'Check and add': '检查并添加',
  'Could not add this account': '无法添加此账号',
  'Could not save the account. Please try again.': '无法保存账号，请重试。',
  Found: '已发现',
  Plan: '套餐',
  Custom: '自定义',
  'Plan name': '套餐名称',
  'Monthly price': '每月价格',
  'Limit ({unit})': '额度（{unit}）',
  Optional: '可选',
  'Current window started (minutes ago)': '当前窗口开始于（几分钟前）',
  'Resets every week on': '每周重置于',
  'Resets on day of month': '每月重置日',
  Sun: '日',
  Mon: '一',
  Tue: '二',
  Wed: '三',
  Thu: '四',
  Fri: '五',
  Sat: '六',

  // detail
  'Loading…': '加载中…',
  'This account no longer exists.': '此账号已不存在。',
  'Entered by hand': '手动录入',
  Meters: '计量项',
  '7 d': '7 天',
  'Record usage': '记录用量',
  'Set used (%)': '设置已用（%）',
  'Set used amount': '设置已用量',
  Save: '保存',
  'Refresh now': '立即刷新',
  'Edit plan': '编辑套餐',
  Rename: '重命名',
  'Remove account': '删除账号',
  'Remove this account?': '删除此账号？',
  Remove: '删除',
  Cancel: '取消',

  // language & appearance
  Language: '语言',
  Appearance: '外观',
  'Language & appearance': '语言与外观',
  'Follow system': '跟随系统',
  Light: '浅色',
  Dark: '深色',
  Chinese: '中文',
  English: '英文',
  Manage: '管理',

  // settings
  Data: '数据',
  'Delete all data': '删除所有数据',
  'Delete all data?': '删除所有数据？',
  'This removes every account, stored credential and usage history from this device. It cannot be undone.':
    '这会从本机删除所有账号、凭据和用量历史，且无法撤销。',
  'Delete everything': '全部删除',
  'Some data could not be deleted': '部分数据未能删除',
  'The remaining accounts are still listed. Try again, or remove them one by one.':
    '未删除的账号仍会显示。请重试，或逐个删除。',
  About: '关于',
  'Version {version}': '版本 {version}',

  // regions
  International: '国际',
  China: '中国',

  // meter labels (providers / templates)
  '5-hour window': '5 小时窗口',
  Weekly: '每周',
  Monthly: '每月',
  Tokens: 'Token',
  'Credits balance': '额度余额',
  'Key spend limit': 'Key 花费上限',
  'Spend: today': '花费：今天',
  'Spend: this week': '花费：本周',
  'Spend: this month': '花费：本月',
  'Points balance': '积分余额',
  'Available balance': '可用余额',
  'Recharged balance': '充值余额',
  'API credit balance': 'API 额度余额',

  // provider notes
  'No public usage endpoint for personal subscriptions.': '个人订阅没有公开的用量接口。',
  'Usage token lives in the desktop CLI; not reachable from iOS.':
    '用量令牌保存在桌面 CLI 中，iOS 无法读取。',
  'Credentials live in the Kiro CLI; not reachable from iOS yet.':
    '凭据保存在 Kiro CLI 中，iOS 暂时无法读取。',
  'Quota is stored in a local IDE file; no remote endpoint.':
    '额度保存在本机 IDE 文件中，没有远程接口。',
  'No official API.': '没有官方 API。',
  'Automatic data covers the API organization only; web subscription credits are manual.':
    '自动数据只覆盖 API 组织；网页订阅的积分需手动记录。',
  'No verified usage endpoint yet. Enter limits from your dashboard; manual windows use your reset anchors, not exact rolling usage.':
    '暂无已验证的用量接口。请从控制台填入额度；手动窗口以你设置的重置时间为准，而非精确滚动用量。',
  'No verified balance endpoint yet. Track monthly spend by hand; this is not your remaining credit balance.':
    '暂无已验证的余额接口。请手动记录每月花费；这不是剩余额度。',

  // alerts & background
  Alerts: '提醒',
  'Usage alerts': '用量提醒',
  'Notify when usage reaches': '用量达到以下比例时通知',
  'Allow notifications': '允许通知',
  'Background refresh': '后台刷新',
  'iOS decides when this runs, so alerts can arrive late. Opening the app always checks too.':
    '何时运行由 iOS 决定，提醒可能延迟。打开 App 时也会检查。',
  Default: '默认',
  Off: '关闭',

  // OAuth/API-key only and historical compatibility
  OAuth: 'OAuth',
  'Historical account (read-only)': '历史账号（只读）',
  'Connect with OAuth or an API key. Only providers with usage collection are listed.':
    '使用 OAuth 或 API Key 连接。仅列出已实现用量采集的服务商。',
  'This provider has no supported OAuth or API-key usage connection.':
    '此服务商尚无支持的 OAuth 或 API Key 用量连接。',
  'Only OAuth or API-key credentials are supported.': '仅支持 OAuth 或 API Key 凭据。',
  'Monthly credits remaining': '月度额度剩余',
  'Purchased credits remaining': '购买额度剩余',
  'Free credits remaining': '赠送额度剩余',
  'Sign in with browser': '使用浏览器登录',
  'Sign in to ChatGPT in the browser; you come back here automatically.':
    '在浏览器中登录 ChatGPT，完成后会自动返回此处。',
  'Authorize in the browser and you come back here automatically. OpenRouter creates an API key stored in this device’s Keychain.':
    '在浏览器中授权，完成后会自动返回此处。OpenRouter 将创建 API Key，仅保存在本机钥匙串。',
  'Waiting for the browser…': '等待浏览器完成…',
  'Browser sign-in is not in this build. Install the current development build.':
    '此版本不包含浏览器登录，请安装最新的开发构建。',
  'Could not start the local sign-in listener. Close other apps and try again.':
    '无法启动本机登录监听，请关闭占用端口的应用后重试。',
  'The sign-in session expired. Start again.': '登录会话已过期，请重新开始。',
  'The authorization was rejected or expired. Start again.': '授权被拒绝或已过期，请重新开始。',
  'Could not complete authorization. Start again.': '无法完成授权，请重新开始。',

  // device sign-in
  'The code expired. Start again.': '验证码已过期，请重新开始。',
  'Sign-in was declined.': '登录被拒绝。',
  'Sign-in was cancelled.': '登录已取消。',
  'Open the page below and enter this code:': '打开下面的页面并输入此验证码：',
  'Sign-in code': '登录验证码',
  'Open sign-in page': '打开登录页面',
  'Waiting for approval…': '等待授权…',
  Token: '令牌',
  'GitHub token': 'GitHub 令牌',
  'GitHub sign-in is not configured in this build. Paste a personal access token instead.':
    '此版本未配置 GitHub 登录。请改为粘贴个人访问令牌。',
  'Device-code sign-in is not enabled for this ChatGPT account.':
    '此 ChatGPT 账号未启用设备码登录。',
  'Session window': '会话窗口',
  'Premium requests': '高级请求',
  Chat: '聊天',
  Completions: '补全',

  // web sign-in
  'No signed-in session found yet. Finish signing in on the page, then try again.':
    '还没有检测到登录状态。请先在页面中完成登录，然后再试一次。',
  'That text does not contain the expected session cookie.':
    '这段文字里没有找到所需的会话 Cookie。',
  'Provider sign-in page': '服务商登录页面',
  'This preview build cannot read protected cookies. If sign-in is not detected, paste the cookie instead.':
    '此预览版本无法读取受保护的 Cookie。如果检测不到登录，请改为粘贴 Cookie。',
  Cookie: 'Cookie',
  'Copy the Cookie header (or the session cookie value) from your desktop browser’s developer tools while signed in.':
    '登录状态下，从电脑浏览器的开发者工具中复制 Cookie 请求头（或会话 Cookie 的值）。',
  'Back to sign-in page': '返回登录页面',
  'I’ve signed in': '我已登录',
  'Paste a cookie instead': '改为粘贴 Cookie',
  'On-demand': '按需用量',

  // service messages
  'The credential was rejected. Re-enter or re-authorize this account.':
    '凭据被拒绝。请重新输入或重新授权此账号。',
  'The service is rate limiting requests. Will retry later.': '服务正在限流，稍后会重试。',
  'The request timed out.': '请求超时。',
  'Could not reach the service.': '无法连接到服务。',
  'Automatic collection is not available for this provider.': '此服务商暂不支持自动采集。',
  'The key was accepted but the response was not recognized. The service may have changed, or this key type has no usage data.':
    'Key 有效，但无法识别返回内容。服务可能已改版，或此类 Key 没有用量数据。',
  'The response was not recognized. The service may have changed.':
    '无法识别返回内容，服务可能已改版。',

  // concise copy (band layout): short, user-facing wording
  Remaining: '剩余',
  'Open in the browser': '在浏览器中打开',
  'No accounts yet': '还没有账号',
  'Tell me when a login expires': '登录失效时提醒我',
  'Open iOS Settings': '打开系统设置',
  'Open system settings': '打开系统设置',
  'Notifications are off. Turn them on in system settings.': '通知已关闭，请在系统设置中开启。',
  'Local storage is unavailable. Restart the app.': '本地存储不可用，请重启 App。',
  'This removes every account, credential and usage history from this device.':
    '将删除本机上的所有账号、凭据与用量历史。',
  'Notifications are off. Turn them on in iOS Settings.': '通知已关闭，请在系统设置中开启。',
  'Allow notifications to get alerts.': '开启通知以接收提醒。',
  'Background refresh is restricted on this device.': '此设备的后台刷新受限。',
  'Its credentials and usage history are deleted.': '其凭据与用量历史会一并删除。',
  'The credential was rejected. Remove and add the account again.':
    '凭据已失效，请删除后重新添加。',
  'Stored in the device Keychain. Prefer a read-only key.':
    '仅保存在本机钥匙串，建议使用只读 Key。',

  // provider notes (kept to one short line each)
  'Balance needs a management key; other keys show their own usage.':
    '余额需要管理 Key；其他 Key 仅显示自身用量。',
  'API organization only, not web subscription credits.': '仅覆盖 API 组织，不含网页订阅额度。',
  'Experimental endpoint used by the official CLI; it may change.':
    '官方 CLI 使用的实验接口，可能变更。',
  'Needs an OpenCode Go subscription; shows Go quota only.':
    '需要 OpenCode Go 订阅，仅显示 Go 用量。',
  SiliconFlow: '硅基流动',
  '302.AI': '302.AI',
  'Enable balance-query permission on the API key in the 302.AI console.':
    '请在 302.AI 控制台为 API Key 开启余额查询权限。',
  'Connect any HTTPS JSON usage endpoint using a declarative spec.':
    '使用声明式 Spec 连接任意 HTTPS JSON 用量接口。',
  'Balance is not available yet.': '暂不支持查看余额。',
  'Anthropic terms block third-party usage collection.': 'Anthropic 条款不允许第三方读取用量。',
  'Cookie sign-in removed; existing accounts are read-only.':
    '已移除 Cookie 登录，已有账号仅可查看。',
  'No usage connection yet.': '暂不支持自动采集。',
  'Shows your Cline credits and, with ClinePass, the 5-hour, weekly and monthly limits. Create an API key at app.cline.bot under Settings > API Keys.':
    '显示 Cline 额度余额；订阅了 ClinePass 时还会显示 5 小时、每周和每月用量。请在 app.cline.bot 的 Settings > API Keys 中创建 API Key。',
  // subscriptions, forecasts, reset notices, widget
  'Subscriptions per month': '每月订阅合计',
  'Next plan end': '最近到期',
  'Next plan end: {name}, {date}': '最近到期：{name}，{date}',
  'Tell me when a window resets': '窗口重置时通知我',
  'Remind me before a plan ends': '套餐到期前提醒我',
  '{n} days before': '提前 {n} 天',
  Subscription: '订阅',
  Currency: '货币',
  'Runs out in {time} at this pace': '按当前速度约 {time}后用完',
  'within a day': '不到 1 天',
  '{n} days left': '剩 {n} 天',
  'Plan until {date} ({left})': '套餐有效至 {date}（{left}）',
  '{label} ({detail})': '{label}（{detail}）',
  'Open AI Usage to add an account.': '打开 AI Usage 添加账号。',
  Resets: '重置',
  '5h': '5小时',
  Day: '日',
  Week: '周',
  Month: '月',

  // in-place reconnect / update connection
  'Update connection': '更新连接',
  'Update key': '更新密钥',
  Update: '更新',
  'Check and update': '检查并更新',
  'Could not update this connection': '无法更新此连接',
  'Could not update the connection. Please try again.': '无法更新连接，请重试。',
  'This account cannot be updated here.': '无法在这里更新此账号。',
  'Start fresh history': '从新历史开始',

  // biometric app lock
  'AI Usage': 'AI Usage',
  'Unlock AI Usage': '解锁 AI Usage',
  'Unlock to continue': '解锁以继续',
  Unlock: '解锁',
  'Authentication failed. Try again.': '验证失败，请重试。',
  'Biometric lock unavailable': '生物识别锁不可用',
  'Set up Face ID, Touch ID or fingerprint in system settings first.':
    '请先在系统设置中设置面容 ID、触控 ID 或指纹。',
  'Turn off app lock': '关闭应用锁',
  Security: '安全',
  'App lock': '应用锁',

  // balance, budget, pace and renewal alerts
  '{meter} is low': '{meter}余额不足',
  '{name}: {remaining} left (below {threshold}).': '{name}：仅剩 {remaining}（低于 {threshold}）。',
  '{meter} reached budget': '{meter}已达预算',
  '{name}: spent {used} of {limit}.': '{name}：已花费 {used}，预算 {limit}。',
  '{meter} running fast': '{meter}消耗过快',
  '{name}: runs out in {time} at this pace.': '{name}：按当前速度将在 {time}后用尽。',
  'Today {today}': '今日 {today}',
  'Avg {avg}/day': '日均 {avg}',
  '~{days}d left': '约剩 {days} 天',
  'Warn when pace will run out before reset': '按当前速度将在重置前用尽时提醒我',
  'Low balance alert ({unit})': '低余额提醒（{unit}）',
  'Budget limit ({unit})': '预算上限（{unit}）',

  // subscription cycles, manual renewal, currency display and account order
  'Convert totals to': '将合计折算为',
  'Enter a rate between 0 and 1000': '请输入 0 到 1000 之间的汇率',
  'USD to CNY rate': '美元兑人民币汇率',
  'Move down': '下移',
  'Move up': '上移',
  Pause: '暂停',
  Paused: '已暂停',
  Resume: '恢复',
  'Billing cycle': '计费周期',
  'Enter a valid date as YYYY-MM-DD': '请输入有效日期（YYYY-MM-DD）',
  'Yearly price': '每年价格',
  Yearly: '每年',
  'Renewal / end date': '续费 / 到期日期',
  'Approx. {amount}/mo': '折合约 {amount}/月',
  'Pause refresh': '暂停刷新',
  'Resume refresh': '恢复刷新',

  // encrypted backup & restore
  Backup: '备份',
  'Backup & restore': '备份与恢复',
  Export: '导出',
  'Include API keys and tokens': '包含 API Key 和令牌',
  Password: '密码',
  'At least 10 characters': '至少 10 个字符',
  'Confirm password': '确认密码',
  'Use a password with at least 10 characters.': '密码至少需要 10 个字符。',
  'Passwords do not match.': '两次输入的密码不一致。',
  'Create encrypted backup': '创建加密备份',
  'Backup ready ({n} accounts)': '备份已就绪（{n} 个账号）',
  'Could not create the backup. Please try again.': '无法创建备份，请重试。',
  Share: '分享',
  'Encrypted backup': '加密备份',
  Restore: '恢复',
  'Backup text': '备份文本',
  'Paste encrypted backup JSON': '粘贴加密备份 JSON',
  'Backup password': '备份密码',
  'Import mode': '导入方式',
  Merge: '合并',
  'Replace all': '全部替换',
  'Replace all data?': '替换所有数据？',
  'This removes every account and saved setting on this device, then restores the backup.':
    '这会删除此设备上的所有账号和已保存的设置，然后恢复备份。',
  'Replace and restore': '替换并恢复',
  'Verify backup': '验证备份',
  'Restore backup': '恢复备份',
  'Paste the backup text and enter its password.': '粘贴备份文本并输入其密码。',
  'Could not read the backup.': '无法读取备份。',
  'Could not restore the backup. Please try again.': '无法恢复备份，请重试。',
  'Wrong password, or the backup was modified.': '密码错误，或备份已被修改。',
  'This backup was made by a newer version of AI Usage.': '此备份由更新版本的 AI Usage 创建。',
  'This is not a valid AI Usage backup.': '这不是有效的 AI Usage 备份。',
  '{n} accounts ({k} with credentials)': '{n} 个账号（其中 {k} 个含凭据）',
  'Restored {imported} accounts': '已恢复 {imported} 个账号',
  '{n} accounts need sign-in or key update.': '{n} 个账号需要重新登录或更新密钥。',
};
