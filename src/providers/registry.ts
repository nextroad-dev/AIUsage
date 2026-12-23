import type { AuthMethod, Credential, ProviderPlugin } from '@/core/types';
import type { HttpProviderSpec } from '@/core/spec-engine';
import { antigravityPlugin } from '@/providers/antigravity';
import { clinePlugin } from '@/providers/cline';
import { codexPlugin, codexSpec } from '@/providers/codex';
import { copilotPlugin } from '@/providers/copilot';
import { customSpecPlugin } from '@/providers/custom-spec';
import { anthropicPlatformPlugin, openaiPlatformPlugin } from '@/providers/platform-costs';
import { relayPlugin } from '@/providers/relay';
import { specs } from '@/providers/specs';

export type Automation = 'spec' | 'plugin' | 'unsupported';
export type ConnectFlow =
  | 'antigravityBrowser'
  | 'apiKey'
  | 'codexDevice'
  | 'codexBrowser'
  | 'githubDevice'
  | 'openrouterPkce'
  | 'relay'
  | 'customSpec';
export type ConnectionAuth = Exclude<AuthMethod, 'manual' | 'webviewSession'>;

export interface ProviderMeta {
  id: string;
  name: string;
  automation: Automation;
  auth: ConnectionAuth[];
  spec?: HttpProviderSpec;
  plugin?: ProviderPlugin;
  connect?: ConnectFlow;
  regions?: { key: string; label: string }[];
  discoveryHint?: string;
  aliases?: string[];
  note?: string;
}

const REGIONS = [
  { key: 'intl', label: 'International' },
  { key: 'cn', label: 'China' },
];

// Unsupported metadata is retained for old account names, never as a connection option.
export const providers: ProviderMeta[] = [
  {
    id: 'antigravity',
    discoveryHint: 'Model quotas · Experimental browser sign-in',
    name: 'Google Antigravity',
    automation: 'plugin',
    auth: ['oauthPkce'],
    plugin: antigravityPlugin(),
    connect: 'antigravityBrowser',
    note: 'Experimental desktop OAuth sign-in. Mobile compatibility is not verified.',
  },
  {
    id: 'codex',
    discoveryHint: 'Subscription quota · ChatGPT sign-in',
    aliases: ['OpenAI', 'ChatGPT Plus'],
    name: 'ChatGPT / Codex',
    automation: 'plugin',
    // deviceCode stays accepted so existing device-code accounts keep working; new connections
    // use the browser callback.
    auth: ['oauthPkce', 'deviceCode'],
    spec: codexSpec,
    plugin: codexPlugin(),
    connect: 'codexBrowser',
  },
  {
    id: 'copilot',
    discoveryHint: 'Copilot quota · GitHub sign-in or personal access token',
    name: 'GitHub Copilot',
    automation: 'plugin',
    auth: ['deviceCode', 'apiKey'],
    plugin: copilotPlugin(),
    connect: 'githubDevice',
  },
  {
    id: 'kimi-code',
    discoveryHint: 'Subscription quota · API key',
    name: 'Kimi Code',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.kimiCode,
    regions: REGIONS,
  },
  {
    id: 'kimi-balance',
    discoveryHint: 'API balance · API key',
    name: 'Kimi Open Platform',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.kimiBalance,
    regions: REGIONS,
  },
  {
    id: 'openrouter',
    discoveryHint: 'Key usage · Sign in or use an API key (management key for balance)',
    name: 'OpenRouter',
    automation: 'spec',
    auth: ['oauthPkce', 'apiKey'],
    spec: specs.openrouter,
    connect: 'openrouterPkce',
    note: 'Balance needs a management key; other keys show their own usage.',
  },
  {
    id: 'minimax',
    discoveryHint: 'Subscription quota · API key',
    name: 'MiniMax Token Plan',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.minimax,
    regions: REGIONS,
  },
  {
    id: 'zai',
    discoveryHint: 'Subscription quota · API key',
    name: 'GLM Coding Plan (z.ai)',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.zai,
    regions: REGIONS,
  },
  {
    id: 'runway',
    discoveryHint: 'API credits · API key',
    name: 'Runway Open Platform',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.runway,
    note: 'API organization only, not web subscription credits.',
  },
  {
    id: 'poe',
    discoveryHint: 'Point balance · API key',
    name: 'Poe',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.poe,
  },
  {
    id: 'deepseek',
    discoveryHint: 'API balance · API key',
    name: 'DeepSeek Open Platform',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.deepseek,
  },
  {
    id: 'command-goat',
    discoveryHint: 'Quota and credits · API key',
    name: 'Command Code',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.commandGoat,
    note: 'Experimental endpoint used by the official CLI; it may change.',
  },
  {
    id: 'openai-platform',
    discoveryHint: 'Organization API spend · Admin API key',
    name: 'OpenAI Open Platform',
    automation: 'plugin',
    auth: ['apiKey'],
    plugin: openaiPlatformPlugin(),
    note: "Needs an Admin API key (sk-admin-…) from platform.openai.com > Settings > Admin keys. Shows the organization's spend this month and today.",
  },
  {
    id: 'anthropic-platform',
    discoveryHint: 'Organization API spend · Admin API key',
    name: 'Anthropic Open Platform',
    automation: 'plugin',
    auth: ['apiKey'],
    plugin: anthropicPlatformPlugin(),
    note: "Needs an Admin API key (sk-ant-admin…) from platform.claude.com > Settings > Admin keys. Shows the organization's spend this month and today.",
  },
  {
    id: 'relay',
    discoveryHint: 'Relay balance · Site address and API key',
    name: 'API relay',
    automation: 'plugin',
    auth: ['apiKey'],
    plugin: relayPlugin(),
    connect: 'relay',
    note: 'New API, Sub2API, One API and other OpenAI-compatible relays: enter the site address and key, the rest is detected.',
  },
  {
    id: 'cline',
    discoveryHint: 'Credits and ClinePass quota · API key',
    name: 'Cline / ClinePass',
    automation: 'plugin',
    auth: ['apiKey'],
    plugin: clinePlugin(),
    note: 'Shows your Cline credits and, with ClinePass, the 5-hour, weekly and monthly limits. Create an API key at app.cline.bot under Settings > API Keys.',
  },
  {
    id: 'opencode-go',
    discoveryHint: 'Subscription quota · API key',
    name: 'OpenCode Go',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.opencodeGo,
    note: 'Needs an OpenCode Go subscription; shows Go quota only.',
  },
  {
    id: 'siliconflow',
    discoveryHint: 'API balance · API key',
    aliases: ['SiliconFlow', '硅基流动'],
    name: 'SiliconFlow',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.siliconflow,
    regions: [
      { key: 'cn', label: 'China' },
      { key: 'intl', label: 'International' },
    ],
  },
  {
    id: '302-ai',
    discoveryHint: 'API balance · API key',
    aliases: ['302AI', '302 AI'],
    name: '302.AI',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.ai302,
    regions: REGIONS,
    note: 'Enable balance-query permission on the API key in the 302.AI console.',
  },
  {
    id: 'nanogpt',
    discoveryHint: 'API balance · API key',
    aliases: ['Nano GPT', 'nano-gpt.com'],
    name: 'NanoGPT',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.nanoGpt,
    note: 'Shows the API USD balance only, not Nano currency or subscription quota.',
  },
  {
    id: 'novita',
    discoveryHint: 'API balance · API key',
    aliases: ['Novita AI', 'novita.ai'],
    name: 'Novita AI',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.novita,
    note: 'Shows available balance, including available credit; components are not added again.',
  },
  {
    id: 'venice',
    discoveryHint: 'API balance · API key',
    aliases: ['Venice AI', 'venice.ai'],
    name: 'Venice AI',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.venice,
    note: 'USD and DIEM balances are separate units. Accepts inference or admin API keys.',
  },
  {
    id: 'aimlapi',
    discoveryHint: 'API balance · API key',
    aliases: ['AI ML API', 'AI/ML', 'aimlapi.com'],
    name: 'AI/ML API',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.aimlApi,
    note: 'Shows the account balance in USD, not estimated model credits.',
  },
  {
    id: 'vercel-ai-gateway',
    discoveryHint: 'API balance · AI Gateway API key',
    aliases: ['Vercel', 'AI Gateway', 'ai-gateway.vercel.sh'],
    name: 'Vercel AI Gateway',
    automation: 'spec',
    auth: ['apiKey'],
    spec: specs.vercelAiGateway,
    note: 'Needs an AI Gateway API key. Shows remaining USD balance, excluding Token Pass credit.',
  },
  {
    id: 'custom-spec',
    discoveryHint: 'JSON spec + API key',
    aliases: ['Custom API', 'JSON Spec', '自定义 API'],
    name: 'Custom API',
    automation: 'plugin',
    auth: ['apiKey'],
    plugin: customSpecPlugin(),
    connect: 'customSpec',
    note: 'Connect any HTTPS JSON usage endpoint using a declarative spec.',
  },
  {
    id: 'opencode',
    name: 'OpenCode Zen',
    automation: 'unsupported',
    auth: [],
    note: 'Balance is not available yet.',
  },
  {
    id: 'claude',
    name: 'Claude / Claude Code',
    automation: 'unsupported',
    auth: [],
    note: 'Anthropic terms block third-party usage collection.',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    automation: 'unsupported',
    auth: [],
    note: 'Cookie sign-in removed; existing accounts are read-only.',
  },
  ...[
    ['gemini', 'Gemini'],
    ['perplexity', 'Perplexity'],
    ['grok', 'Grok / SuperGrok'],
    ['windsurf', 'Windsurf'],
    ['kiro', 'Kiro'],
    ['jetbrains', 'JetBrains AI'],
    ['augment', 'Augment Code'],
    ['factory', 'Factory / Droid'],
    ['amp', 'Amp'],
    ['suno', 'Suno'],
  ].map(([id, name]): ProviderMeta => ({
    id,
    name,
    automation: 'unsupported',
    auth: [],
    note: 'No usage connection yet.',
  })),
];

export const providerById = (id: string): ProviderMeta | undefined =>
  providers.find((p) => p.id === id);

/** Shared by discovery, direct routes and service-layer validation. */
export function isConnectableProvider(
  p: ProviderMeta | undefined,
): p is ProviderMeta & { automation: 'spec' | 'plugin' } {
  return !!p && p.automation !== 'unsupported' && !!(p.spec || p.plugin) && p.auth.length > 0;
}

export function supportsAuthMethod(providerId: string, method: AuthMethod): boolean {
  const p = providerById(providerId);
  return isConnectableProvider(p) && p.auth.some((m) => m === method);
}

export function supportsCredential(
  providerId: string,
  method: AuthMethod,
  cred?: Credential,
): boolean {
  if (method === 'manual' || method === 'webviewSession') return false;
  if (!supportsAuthMethod(providerId, method) || !cred) return false;
  if (method === 'deviceCode') return cred.type === 'oauth' && !!cred.accessToken.trim();
  if (method === 'apiKey') return cred.type === 'apiKey' && !!cred.key.trim();
  // The two browser flows differ: OpenRouter issues an API key, Codex returns OAuth tokens.
  return providerId === 'codex' || providerId === 'antigravity'
    ? cred.type === 'oauth' && !!cred.accessToken.trim()
    : cred.type === 'apiKey' && !!cred.key.trim();
}
