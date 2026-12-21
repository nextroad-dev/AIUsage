import type { Repos } from '@/db/repos';
import type { RelayType } from '@/providers/relay/inspect';

const KEY = 'relay-meta';

/** Lightweight, non-secret diagnostics about a relay account's last recognised software. */
export interface RelayMeta {
  type?: RelayType;
  version?: string;
  latencyMs?: number;
  checkedAt: number;
}

function cleanMeta(m: RelayMeta): RelayMeta {
  const out: RelayMeta = { checkedAt: m.checkedAt };
  if (typeof m.type === 'string') out.type = m.type;
  if (typeof m.version === 'string' && m.version.trim()) out.version = m.version;
  if (typeof m.latencyMs === 'number' && Number.isFinite(m.latencyMs)) out.latencyMs = m.latencyMs;
  return out;
}

function parseMeta(raw: unknown): RelayMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const m = raw as Partial<RelayMeta>;
  if (typeof m.checkedAt !== 'number' || !Number.isFinite(m.checkedAt)) return undefined;
  return cleanMeta(m as RelayMeta);
}

export async function getRelayMetas(repos: Repos): Promise<Record<string, RelayMeta>> {
  const raw = await repos.settings.getJson<Record<string, unknown>>(KEY, {});
  const out: Record<string, RelayMeta> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, entry] of Object.entries(raw)) {
    const meta = parseMeta(entry);
    if (meta) out[id] = meta;
  }
  return out;
}

export async function getRelayMeta(repos: Repos, accountId: string): Promise<RelayMeta | undefined> {
  return (await getRelayMetas(repos))[accountId];
}

export async function setRelayMeta(
  repos: Repos,
  accountId: string,
  meta: RelayMeta,
): Promise<void> {
  const all = await getRelayMetas(repos);
  all[accountId] = cleanMeta(meta);
  await repos.settings.setJson(KEY, all);
}

export async function deleteRelayMeta(repos: Repos, accountId: string): Promise<void> {
  const all = await getRelayMetas(repos);
  delete all[accountId];
  await repos.settings.setJson(KEY, all);
}

export async function clearRelayMetas(repos: Repos): Promise<void> {
  await repos.settings.setJson(KEY, {});
}
