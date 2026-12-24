import { z } from 'zod';

import { mergeAlertSettings, type AlertSettings } from '@/alerts/evaluate';
import { withAccountLock } from '@/authkit/account-lock';
import type { AccountService } from '@/authkit/account-service';
import type { CredentialStore } from '@/authkit/secure';
import {
  BackupError,
  decryptBackup,
  encryptBackup,
  type AesGcmBackend,
} from '@/backup/crypto';
import type { HttpProviderSpec } from '@/core/spec-engine';
import type { AuthMethod, Credential } from '@/core/types';
import {
  CONSENT_KEY,
  SOURCE as CODEX_RESET_SOURCE,
} from '@/data/codex-reset/service';
import {
  clearManualRenewals,
  clearPausedAccounts,
  clearPrices,
  getCurrencyDisplay,
  getManualRenewals,
  getPausedAccounts,
  getPrices,
  setAccountPaused,
  setCurrencyDisplay,
  setManualRenewal,
  setPrice,
  type CurrencyDisplayPrefs,
  type Price,
} from '@/data/prices';
import type { AlertKind, Repos } from '@/db/repos';
import {
  clearCustomSpecs,
  deleteCustomSpec,
  getCustomSpecs,
  parseCustomSpecJson,
  setCustomSpec,
} from '@/providers/custom-spec';
import {
  isConnectableProvider,
  providerById,
  supportsAuthMethod,
  supportsCredential,
} from '@/providers/registry';
import { normalizeBaseUrl } from '@/providers/relay/inspect';
import {
  clearRelayMetas,
  deleteRelayMeta,
  getRelayMetas,
  setRelayMeta,
  type RelayMeta,
} from '@/providers/relay/meta';

export const BACKUP_PAYLOAD_SCHEMA = 'aiusage-backup-payload';
export const NEEDS_SIGN_IN_MESSAGE =
  'The credential was rejected. Re-enter or re-authorize this account.';

export interface BackupAlertRuleV1 {
  id: string;
  meterId: string;
  model?: string;
  kind: AlertKind;
  threshold: number;
  enabled: boolean;
}

export interface BackupAccountV1 {
  id: string;
  providerId: string;
  label: string;
  region?: string;
  authMethod: AuthMethod;
  sortOrder: number;
  createdAt: number;
  price?: Price;
  manualRenewsAt?: string;
  paused?: boolean;
  favorite?: boolean;
  customSpec?: HttpProviderSpec;
  relayMeta?: RelayMeta;
  alertRules?: BackupAlertRuleV1[];
  /** Included only when exported with includeCredentials: true */
  credential?: Credential;
}

export interface BackupPayloadV1 {
  schema: 'aiusage-backup-payload';
  version: 1;
  exportedAt: string;
  includesCredentials: boolean;
  accounts: BackupAccountV1[];
  settings?: {
    alerts?: Partial<AlertSettings>;
    currencyDisplay?: Partial<CurrencyDisplayPrefs>;
    codexResetEnabled?: boolean;
    meterDisplay?: 'used' | 'remaining';
  };
}

export interface BackupInspection {
  payload: BackupPayloadV1;
  summary: {
    accounts: number;
    withCredentials: number;
    exportedAt: string;
    includesCredentials: boolean;
  };
}

export interface RestoreResult {
  imported: number;
  updated: number;
  skipped: number;
  needsSignIn: number;
}

// ---------------------------------------------------------------- validation

const priceSchema = z
  .object({
    amount: z.number().finite().positive(),
    currency: z.enum(['USD', 'CNY']),
    cycle: z.enum(['monthly', 'yearly']).optional(),
  })
  .strict();

const relayMetaSchema = z
  .object({
    type: z
      .enum([
        'new-api',
        'sub2api',
        'one-api',
        'litellm',
        'veloera',
        'done-hub',
        'openai-compatible',
        'unknown',
      ])
      .optional(),
    version: z.string().optional(),
    latencyMs: z.number().finite().optional(),
    checkedAt: z.number().finite(),
  })
  .strict();

const alertRuleSchema = z
  .object({
    id: z.string().min(1),
    meterId: z.string().min(1),
    model: z.string().optional(),
    kind: z.enum([
      'usage-over',
      'auth-expired',
      'window-reset',
      'renewal-soon',
      'early-reset',
      'balance-low',
      'spend-over',
      'pace-exhaust',
    ]),
    threshold: z.number().finite(),
    enabled: z.boolean(),
  })
  .strict();

const apiKeyCredentialSchema = z
  .object({
    type: z.literal('apiKey'),
    key: z.string().refine((s) => s.trim().length > 0, 'API key is empty.'),
    baseUrl: z.string().optional(),
    adapter: z.string().optional(),
    userId: z.string().optional(),
  })
  .strict();

const oauthCredentialSchema = z
  .object({
    type: z.literal('oauth'),
    accessToken: z
      .string()
      .refine((s) => s.trim().length > 0, 'Access token is empty.'),
    refreshToken: z.string().optional(),
    expiresAt: z.number().finite().optional(),
    accountId: z.string().optional(),
    subscriptionUntil: z.number().finite().optional(),
  })
  .strict();

// Legacy cookies are never exported; accepted here only so a legacy account can be skipped
// cleanly on restore instead of failing the whole backup.
const sessionCredentialSchema = z
  .object({
    type: z.literal('session'),
    cookies: z.record(z.string(), z.string()).optional(),
    storage: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const credentialSchema = z.discriminatedUnion('type', [
  apiKeyCredentialSchema,
  oauthCredentialSchema,
  sessionCredentialSchema,
]);

const accountSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]+$/, 'Invalid account id.'),
    providerId: z.string().min(1),
    label: z.string(),
    region: z.string().optional(),
    authMethod: z.enum([
      'apiKey',
      'oauthPkce',
      'deviceCode',
      'manual',
      'webviewSession',
    ]),
    sortOrder: z.number().finite(),
    createdAt: z.number().finite(),
    price: priceSchema.optional(),
    manualRenewsAt: z
      .string()
      .refine((s) => Number.isFinite(Date.parse(s)), 'Invalid renewal date.')
      .optional(),
    paused: z.boolean().optional(),
    favorite: z.boolean().optional(),
    customSpec: z.unknown().optional(),
    relayMeta: relayMetaSchema.optional(),
    alertRules: z.array(alertRuleSchema).optional(),
    credential: credentialSchema.optional(),
  })
  .strict();

const alertSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    thresholds: z.array(z.number().finite()).optional(),
    authExpired: z.boolean().optional(),
    windowReset: z.boolean().optional(),
    earlyReset: z.boolean().optional(),
    paceExhaust: z.boolean().optional(),
    renewal: z
      .object({
        enabled: z.boolean(),
        days: z.number().finite(),
      })
      .strict()
      .optional(),
    backgroundRefresh: z.boolean().optional(),
  })
  .strict();

const currencyDisplaySchema = z
  .object({
    displayCurrency: z.enum(['none', 'USD', 'CNY']).optional(),
    usdToCny: z.number().finite().optional(),
  })
  .strict();

const payloadSchema = z
  .object({
    schema: z.literal(BACKUP_PAYLOAD_SCHEMA),
    version: z.literal(1),
    exportedAt: z
      .string()
      .refine((s) => Number.isFinite(Date.parse(s)), 'Invalid export date.'),
    includesCredentials: z.boolean(),
    accounts: z.array(accountSchema),
    settings: z
      .object({
        alerts: alertSettingsSchema.optional(),
        currencyDisplay: currencyDisplaySchema.optional(),
        codexResetEnabled: z.boolean().optional(),
        meterDisplay: z.enum(['used', 'remaining']).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function parseIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  const path = issue.path.length
    ? ` (${issue.path.map(String).join('.')})`
    : '';
  return `Invalid backup payload${path}: ${issue.message}`;
}

/** Strictly validate a decrypted payload, including custom specs and relay addresses. */
export function parseBackupPayload(raw: unknown): BackupPayloadV1 {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success)
    throw new BackupError('invalid-format', parseIssue(parsed.error));
  const data = parsed.data;
  const seenAccounts = new Set<string>();
  const seenRules = new Set<string>();
  const accounts: BackupAccountV1[] = [];
  for (let i = 0; i < data.accounts.length; i++) {
    const a = data.accounts[i];
    if (seenAccounts.has(a.id))
      throw new BackupError(
        'invalid-format',
        `Duplicate account id "${a.id}".`,
      );
    seenAccounts.add(a.id);

    let customSpec: HttpProviderSpec | undefined;
    if (a.customSpec !== undefined) {
      const result = parseCustomSpecJson(JSON.stringify(a.customSpec));
      if (!result.ok) {
        throw new BackupError(
          'invalid-format',
          `accounts.${i}.customSpec: ${result.error}`,
        );
      }
      customSpec = result.spec;
    }

    let credential: Credential | undefined;
    if (a.credential) {
      if (a.credential.type === 'apiKey' && a.providerId === 'relay') {
        if (!a.credential.baseUrl?.trim()) {
          throw new BackupError(
            'invalid-format',
            `accounts.${i}.credential.baseUrl: Relay credentials need an address.`,
          );
        }
        let baseUrl: string;
        try {
          baseUrl = normalizeBaseUrl(a.credential.baseUrl);
        } catch {
          throw new BackupError(
            'invalid-format',
            `accounts.${i}.credential.baseUrl: Use https://. Plain http:// is only allowed for addresses on your own network.`,
          );
        }
        credential = { ...a.credential, baseUrl };
      } else {
        credential = a.credential as Credential;
      }
    }

    let alertRules: BackupAlertRuleV1[] | undefined;
    if (a.alertRules) {
      alertRules = a.alertRules.map((r) => {
        if (seenRules.has(r.id))
          throw new BackupError(
            'invalid-format',
            `Duplicate alert rule id "${r.id}".`,
          );
        seenRules.add(r.id);
        return {
          id: r.id,
          meterId: r.meterId,
          ...(r.model !== undefined ? { model: r.model } : {}),
          kind: r.kind as AlertKind,
          threshold: r.threshold,
          enabled: r.enabled,
        };
      });
    }

    accounts.push({
      id: a.id,
      providerId: a.providerId,
      label: a.label,
      ...(a.region !== undefined ? { region: a.region } : {}),
      authMethod: a.authMethod as AuthMethod,
      sortOrder: a.sortOrder,
      createdAt: a.createdAt,
      ...(a.price ? { price: a.price as Price } : {}),
      ...(a.manualRenewsAt !== undefined
        ? { manualRenewsAt: a.manualRenewsAt }
        : {}),
      ...(a.paused !== undefined ? { paused: a.paused } : {}),
      ...(a.favorite !== undefined ? { favorite: a.favorite } : {}),
      ...(customSpec ? { customSpec } : {}),
      ...(a.relayMeta ? { relayMeta: a.relayMeta as RelayMeta } : {}),
      ...(alertRules ? { alertRules } : {}),
      ...(credential ? { credential } : {}),
    });
  }

  const settings = data.settings
    ? {
        ...(data.settings.alerts
          ? { alerts: data.settings.alerts as Partial<AlertSettings> }
          : {}),
        ...(data.settings.currencyDisplay
          ? {
              currencyDisplay: data.settings
                .currencyDisplay as Partial<CurrencyDisplayPrefs>,
            }
          : {}),
        ...(data.settings.codexResetEnabled !== undefined
          ? { codexResetEnabled: data.settings.codexResetEnabled }
          : {}),
        ...(data.settings.meterDisplay !== undefined
          ? { meterDisplay: data.settings.meterDisplay }
          : {}),
      }
    : undefined;

  return {
    schema: BACKUP_PAYLOAD_SCHEMA,
    version: 1,
    exportedAt: data.exportedAt,
    includesCredentials: data.includesCredentials,
    accounts,
    ...(settings && Object.keys(settings).length > 0 ? { settings } : {}),
  };
}

// ---------------------------------------------------------------- export

export async function createEncryptedBackup(
  deps: {
    repos: Repos;
    credentials: CredentialStore;
    now?: () => Date;
    backend?: AesGcmBackend;
    iterations?: number;
  },
  opts: { password: string; includeCredentials: boolean },
): Promise<{
  content: string;
  summary: { accounts: number; withCredentials: number };
}> {
  const { repos, credentials } = deps;
  const now = deps.now ?? (() => new Date());
  const [
    allAccounts,
    prices,
    manualRenewals,
    paused,
    customSpecs,
    relayMetas,
    allRules,
    storedAlerts,
    currencyDisplay,
    consent,
    meterDisplaySetting,
  ] = await Promise.all([
    repos.accounts.list(),
    getPrices(repos),
    getManualRenewals(repos),
    getPausedAccounts(repos),
    getCustomSpecs(repos),
    getRelayMetas(repos),
    repos.alerts.rules(),
    repos.settings.getJson<Partial<AlertSettings> | null>('alerts', null),
    getCurrencyDisplay(repos),
    repos.settings.getJson<{ enabled?: unknown; acceptedAt?: unknown } | null>(
      CONSENT_KEY,
      null,
    ),
    repos.settings.getJson<unknown>('meter-display', 'used'),
  ]);

  const rulesByAccount = new Map<string, BackupAlertRuleV1[]>();
  for (const r of allRules) {
    const list = rulesByAccount.get(r.accountId) ?? [];
    list.push({
      id: r.id,
      meterId: r.meterId,
      ...(r.model !== undefined ? { model: r.model } : {}),
      kind: r.kind,
      threshold: r.threshold,
      enabled: r.enabled,
    });
    rulesByAccount.set(r.accountId, list);
  }

  const accounts: BackupAccountV1[] = [];
  let withCredentials = 0;
  for (const account of allAccounts) {
    // Legacy manual and in-app WebView cookie accounts are read-only and never exported.
    if (
      account.manual ||
      account.authMethod === 'manual' ||
      account.authMethod === 'webviewSession'
    )
      continue;
    if (!isConnectableProvider(providerById(account.providerId))) continue;

    const price = prices[account.id];
    const manualRenewsAt = manualRenewals[account.id];
    const customSpec = customSpecs[account.id];
    const relayMeta = relayMetas[account.id];
    const favorite = await repos.settings.getJson<boolean>(
      `favorite:${account.id}`,
      false,
    );
    const entry: BackupAccountV1 = {
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      ...(account.region !== undefined ? { region: account.region } : {}),
      authMethod: account.authMethod,
      sortOrder: account.sortOrder,
      createdAt: account.createdAt,
      ...(price ? { price } : {}),
      ...(manualRenewsAt ? { manualRenewsAt } : {}),
      ...(paused.has(account.id) ? { paused: true } : {}),
      ...(favorite === true ? { favorite: true } : {}),
      ...(customSpec ? { customSpec } : {}),
      ...(relayMeta ? { relayMeta } : {}),
      alertRules: rulesByAccount.get(account.id) ?? [],
    };
    if (opts.includeCredentials) {
      const cred = await credentials.load(account.id);
      // Never export cookie/session credentials.
      if (cred && cred.type !== 'session') {
        entry.credential = cred;
        withCredentials++;
      }
    }
    accounts.push(entry);
  }

  const codexResetEnabled =
    !!consent &&
    consent.enabled === true &&
    typeof consent.acceptedAt === 'number';
  const meterDisplay =
    meterDisplaySetting === 'remaining' ? 'remaining' : 'used';
  const payload: BackupPayloadV1 = {
    schema: BACKUP_PAYLOAD_SCHEMA,
    version: 1,
    exportedAt: now().toISOString(),
    includesCredentials: opts.includeCredentials,
    accounts,
    settings: {
      alerts: mergeAlertSettings(storedAlerts),
      currencyDisplay,
      codexResetEnabled,
      meterDisplay,
    },
  };

  const content = await encryptBackup(payload, opts.password, {
    ...(deps.backend ? { backend: deps.backend } : {}),
    ...(deps.iterations !== undefined ? { iterations: deps.iterations } : {}),
  });
  return { content, summary: { accounts: accounts.length, withCredentials } };
}

export async function inspectEncryptedBackup(
  raw: string,
  password: string,
  opts: { backend?: AesGcmBackend } = {},
): Promise<BackupInspection> {
  const plain = await decryptBackup(raw, password, opts);
  const payload = parseBackupPayload(plain);
  const withCredentials = payload.includesCredentials
    ? payload.accounts.filter((a) => a.credential !== undefined).length
    : 0;
  return {
    payload,
    summary: {
      accounts: payload.accounts.length,
      withCredentials,
      exportedAt: payload.exportedAt,
      includesCredentials: payload.includesCredentials,
    },
  };
}

// ---------------------------------------------------------------- restore

async function markNeedsSignIn(
  repos: Repos,
  accountId: string,
  nowMs: number,
): Promise<void> {
  await repos.health.recordFailure(accountId, nowMs, {
    statusType: 'authExpired',
    kind: 'auth',
    message: NEEDS_SIGN_IN_MESSAGE,
    countsAsFailure: false,
  });
}

async function applyAccountMetadata(
  repos: Repos,
  accountId: string,
  entry: BackupAccountV1,
): Promise<void> {
  await setPrice(repos, accountId, entry.price ?? null);
  await setManualRenewal(repos, accountId, entry.manualRenewsAt ?? null);
  await setAccountPaused(repos, accountId, entry.paused === true);
  if (entry.favorite !== undefined) {
    await repos.settings.setJson(
      `favorite:${accountId}`,
      entry.favorite === true,
    );
  }
  if (entry.customSpec) await setCustomSpec(repos, accountId, entry.customSpec);
  else await deleteCustomSpec(repos, accountId);
  if (entry.relayMeta) await setRelayMeta(repos, accountId, entry.relayMeta);
  else await deleteRelayMeta(repos, accountId);
  for (const existingRule of await repos.alerts.rules(accountId)) {
    await repos.alerts.deleteRule(existingRule.id);
  }
  for (const rule of entry.alertRules ?? []) {
    await repos.alerts.upsertRule({
      id: rule.id,
      accountId,
      meterId: rule.meterId,
      ...(rule.model !== undefined ? { model: rule.model } : {}),
      kind: rule.kind,
      threshold: rule.threshold,
      enabled: rule.enabled,
    });
  }
}

/**
 * Restore a validated backup payload. Accounts without usable credentials still restore their
 * configuration and are marked `authExpired`, so they can be reconnected in place.
 */
export async function restoreBackupPayload(
  deps: {
    repos: Repos;
    accounts: AccountService;
    credentials: CredentialStore;
  },
  payload: BackupPayloadV1,
  mode: 'merge' | 'replace',
): Promise<RestoreResult> {
  const data = parseBackupPayload(payload);
  const { repos, accounts } = deps;

  if (mode === 'replace') return replaceBackupPayload(deps, data);

  const result: RestoreResult = {
    imported: 0,
    updated: 0,
    skipped: 0,
    needsSignIn: 0,
  };
  const nowMs = Date.now();

  for (const entry of data.accounts) {
    if (
      !isConnectableProvider(providerById(entry.providerId)) ||
      !supportsAuthMethod(entry.providerId, entry.authMethod)
    ) {
      result.skipped++;
      continue;
    }
    let credential = data.includesCredentials ? entry.credential : undefined;
    if (
      credential &&
      !supportsCredential(entry.providerId, entry.authMethod, credential)
    ) {
      credential = undefined;
    }
    const existing = await repos.accounts.get(entry.id);

    if (existing) {
      if (
        existing.manual ||
        existing.authMethod === 'manual' ||
        existing.authMethod === 'webviewSession' ||
        existing.providerId !== entry.providerId
      ) {
        result.skipped++;
        continue;
      }
      await repos.accounts.rename(entry.id, entry.label);
      await repos.accounts.setSortOrder(entry.id, entry.sortOrder);
      if (credential) {
        // Existing credential store handles validation; a missing credential keeps the old one.
        try {
          await accounts.updateCredential(entry.id, credential, {
            authMethod: entry.authMethod,
            ...(entry.region !== undefined ? { region: entry.region } : {}),
          });
        } catch {
          credential = undefined;
        }
      }
      await applyAccountMetadata(repos, entry.id, entry);
      if (
        !credential &&
        ((data.includesCredentials && entry.credential !== undefined) ||
          !(await deps.credentials.load(entry.id)))
      ) {
        await markNeedsSignIn(repos, entry.id, nowMs);
        result.needsSignIn++;
      }
      result.updated++;
      continue;
    }

    const baseAccount = {
      id: entry.id,
      providerId: entry.providerId,
      label: entry.label,
      ...(entry.region !== undefined ? { region: entry.region } : {}),
      authMethod: entry.authMethod,
      sortOrder: entry.sortOrder,
      createdAt: entry.createdAt,
    };

    if (credential) {
      try {
        await accounts.add(baseAccount, credential);
      } catch {
        credential = undefined;
      }
    }
    if (!credential) {
      try {
        // Config-only restore: AccountService.add requires a credential, so create the row
        // directly for a connectable provider and mark it so the user can reconnect in place.
        await repos.accounts.create(baseAccount);
      } catch {
        result.skipped++;
        continue;
      }
      await markNeedsSignIn(repos, entry.id, nowMs);
      result.needsSignIn++;
    }
    await applyAccountMetadata(repos, entry.id, entry);
    result.imported++;
  }

  await applySettings(repos, data.settings, nowMs);

  return result;
}

async function applySettings(
  repos: Repos,
  settings: BackupPayloadV1['settings'],
  nowMs: number,
): Promise<void> {
  if (settings) {
    if (settings.alerts) {
      await repos.settings.setJson(
        'alerts',
        mergeAlertSettings(settings.alerts),
      );
    }
    if (settings.currencyDisplay) {
      await setCurrencyDisplay(repos, settings.currencyDisplay);
    }
    if (settings.codexResetEnabled !== undefined) {
      await repos.settings.setJson(CONSENT_KEY, {
        version: 1,
        source: CODEX_RESET_SOURCE,
        enabled: settings.codexResetEnabled,
        ...(settings.codexResetEnabled ? { acceptedAt: nowMs } : {}),
      });
    }
    if (settings.meterDisplay !== undefined) {
      await repos.settings.setJson('meter-display', settings.meterDisplay);
    }
  }
}

function withAccountLocks<T>(
  ids: string[],
  work: () => Promise<T>,
): Promise<T> {
  const [id, ...rest] = ids;
  return id === undefined
    ? work()
    : withAccountLock(id, () => withAccountLocks(rest, work));
}

/** Preflight every entry before touching SQL or secrets; failure aborts the entire replacement. */
async function replaceBackupPayload(
  deps: { repos: Repos; credentials: CredentialStore },
  data: BackupPayloadV1,
): Promise<RestoreResult> {
  for (const entry of data.accounts) {
    if (
      !isConnectableProvider(providerById(entry.providerId)) ||
      !supportsAuthMethod(entry.providerId, entry.authMethod) ||
      (data.includesCredentials &&
        entry.credential !== undefined &&
        !supportsCredential(
          entry.providerId,
          entry.authMethod,
          entry.credential,
        ))
    ) {
      throw new BackupError(
        'invalid-format',
        `Unsupported account or credential "${entry.id}".`,
      );
    }
  }
  // Serialize replacements before taking snapshots, and exclude refresh/reconnect of affected ids.
  return withAccountLock('backup:replace', async () => {
    const ids = [
      ...new Set([
        ...(await deps.repos.accounts.list()).map((a) => a.id),
        ...data.accounts.map((a) => a.id),
      ]),
    ].sort();
    return withAccountLocks(ids, async () => {
      const previous = new Map<string, Credential | null>();
      const changed = new Set<string>();
      const nowMs = Date.now();
      const result: RestoreResult = {
        imported: 0,
        updated: 0,
        skipped: 0,
        needsSignIn: 0,
      };
      try {
        return await deps.repos.transaction(async (repos) => {
          const existingAccounts = await repos.accounts.list();
          if (existingAccounts.some((account) => !ids.includes(account.id))) {
            throw new Error(
              'Accounts changed during backup restore. Retry the restore.',
            );
          }
          for (const id of ids)
            previous.set(id, await deps.credentials.load(id));
          for (const existing of existingAccounts) {
            await repos.accounts.remove(existing.id);
          }
          await clearPrices(repos);
          await clearManualRenewals(repos);
          await clearPausedAccounts(repos);
          await clearCustomSpecs(repos);
          await clearRelayMetas(repos);
          await repos.settings.clearFavorites();
          for (const entry of data.accounts) {
            const credential = data.includesCredentials
              ? entry.credential
              : undefined;
            changed.add(entry.id);
            if (credential) await deps.credentials.save(entry.id, credential);
            else await deps.credentials.remove(entry.id);
            const {
              id,
              providerId,
              label,
              region,
              authMethod,
              sortOrder,
              createdAt,
            } = entry;
            await repos.accounts.create({
              id,
              providerId,
              label,
              region,
              authMethod,
              sortOrder,
              createdAt,
            });
            if (!credential) {
              await markNeedsSignIn(repos, entry.id, nowMs);
              result.needsSignIn++;
            }
            await applyAccountMetadata(repos, entry.id, entry);
            result.imported++;
          }
          await applySettings(repos, data.settings, nowMs);
          const restored = new Set(data.accounts.map((a) => a.id));
          for (const id of ids) {
            if (restored.has(id)) continue;
            changed.add(id);
            await deps.credentials.remove(id);
          }
          return result;
        });
      } catch (error) {
        const failures: unknown[] = [error];
        for (const id of changed) {
          try {
            const credential = previous.get(id);
            if (credential) await deps.credentials.save(id, credential);
            else await deps.credentials.remove(id);
          } catch (rollbackError) {
            failures.push(rollbackError);
          }
        }
        if (failures.length > 1)
          throw new AggregateError(
            failures,
            'Backup credential rollback failed',
          );
        throw error;
      }
    });
  });
}
