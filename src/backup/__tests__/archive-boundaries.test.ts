import { AccountService } from '@/authkit/account-service';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import {
  BACKUP_PAYLOAD_SCHEMA,
  createEncryptedBackup,
  inspectEncryptedBackup,
  parseBackupPayload,
  restoreBackupPayload,
  type BackupAccountV1,
  type BackupPayloadV1,
} from '@/backup/archive';
import * as envelope from '@/backup/crypto';
import { CONSENT_KEY } from '@/data/codex-reset/service';
import { createRepos } from '@/db/repos';
import { migrate } from '@/db/migrations';
import { memoryDriver } from '@/test-utils/sqlite';

const account = (id = 'a'): BackupAccountV1 => ({
  id,
  label: 'Account',
  providerId: 'openrouter',
  authMethod: 'apiKey',
  sortOrder: 0,
  createdAt: 1,
});
const payload = (accounts: BackupAccountV1[] = [account()]): BackupPayloadV1 => ({
  schema: BACKUP_PAYLOAD_SCHEMA,
  version: 1,
  exportedAt: '2026-10-06T00:00:00Z',
  includesCredentials: true,
  accounts,
});
const setup = async () => {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const credentials = new CredentialStore(memoryKv());
  const accounts = new AccountService(repos, credentials);
  return { repos, credentials, accounts };
};

afterEach(() => jest.restoreAllMocks());

describe('backup payload structural validation', () => {
  it('identifies root and nested schema issues without accepting invalid records', () => {
    expect(() => parseBackupPayload(null)).toThrow('Invalid backup payload:');
    expect(() => parseBackupPayload({ ...payload(), exportedAt: 'invalid' })).toThrow('exportedAt');
    expect(() =>
      parseBackupPayload(payload([{ ...account(), manualRenewsAt: 'invalid' }])),
    ).toThrow('manualRenewsAt');
    expect(() =>
      parseBackupPayload(payload([{ ...account(), credential: { type: 'apiKey', key: ' ' } }])),
    ).toThrow('API key is empty');
    expect(() =>
      parseBackupPayload(
        payload([
          {
            ...account(),
            providerId: 'codex',
            credential: { type: 'oauth', accessToken: ' ' },
          },
        ]),
      ),
    ).toThrow('Access token is empty');
  });

  it('rejects duplicate account and rule identifiers globally', () => {
    expect(() => parseBackupPayload(payload([account(), account()]))).toThrow(
      'Duplicate account id',
    );
    const rule = {
      id: 'same',
      meterId: 'm',
      kind: 'usage-over' as const,
      enabled: true,
      threshold: 0.8,
    };
    expect(() =>
      parseBackupPayload(
        payload([
          { ...account(), alertRules: [rule] },
          { ...account('b'), alertRules: [rule] },
        ]),
      ),
    ).toThrow('Duplicate alert rule id');
  });

  it.each([undefined, '', ' '])(
    'requires a relay address when a credential is present: %p',
    (baseUrl) => {
      expect(() =>
        parseBackupPayload(
          payload([
            {
              ...account(),
              providerId: 'relay',
              credential: { type: 'apiKey', key: 'k', baseUrl },
            },
          ]),
        ),
      ).toThrow('Relay credentials need an address');
    },
  );

  it('retains optional metadata and omits empty settings', () => {
    const entry = {
      ...account(),
      region: 'intl',
      favorite: false,
      paused: false,
      price: { amount: 2, currency: 'USD' as const },
      manualRenewsAt: '2026-11-01',
      relayMeta: { checkedAt: 1 },
      alertRules: [
        {
          id: 'rule',
          meterId: 'm',
          model: 'model',
          kind: 'usage-over' as const,
          enabled: true,
          threshold: 0.8,
        },
      ],
      credential: { type: 'apiKey' as const, key: 'k' },
    };
    expect(
      parseBackupPayload({
        ...payload([entry]),
        settings: { meterDisplay: 'remaining', codexResetEnabled: false },
      }),
    ).toMatchObject({
      accounts: [entry],
      settings: { meterDisplay: 'remaining', codexResetEnabled: false },
    });
    expect(parseBackupPayload({ ...payload(), settings: {} }).settings).toBeUndefined();
    expect(parseBackupPayload(payload()).settings).toBeUndefined();
  });
});

describe('backup restore recovery', () => {
  it.each([false, true])(
    'preserves healthy local credentials and health when the backup omits them (includesCredentials=%p)',
    async (includesCredentials) => {
      const s = await setup();
      await s.accounts.add(account(), { type: 'apiKey', key: 'local-key' });
      await s.repos.health.recordSuccess('a', 123);
      const health = await s.repos.health.get('a');

      expect(
        await restoreBackupPayload(s, { ...payload(), includesCredentials }, 'merge'),
      ).toEqual({ imported: 0, updated: 1, skipped: 0, needsSignIn: 0 });
      expect(await s.credentials.load('a')).toEqual({ type: 'apiKey', key: 'local-key' });
      expect(await s.repos.health.get('a')).toEqual(health);
    },
  );

  it.each(['incompatible', 'rejected'])
    ('marks an explicitly supplied unusable backup credential for reconnect: %s', async (kind) => {
      const s = await setup();
      await s.accounts.add(account(), { type: 'apiKey', key: 'local-key' });
      await s.repos.health.recordSuccess('a', 123);
      if (kind === 'rejected') {
        jest.spyOn(s.accounts, 'updateCredential').mockRejectedValue(new Error('keychain failed'));
      }
      const credential = kind === 'incompatible'
        ? { type: 'oauth' as const, accessToken: 'wrong-type' }
        : { type: 'apiKey' as const, key: 'replacement' };

      expect(await restoreBackupPayload(s, payload([{ ...account(), credential }]), 'merge'))
        .toMatchObject({ updated: 1, needsSignIn: 1 });
      expect(await s.credentials.load('a')).toEqual({ type: 'apiKey', key: 'local-key' });
      expect(await s.repos.health.get('a')).toMatchObject({ statusType: 'authExpired', failures: 0 });
    });

  it('ignores credentials in a configuration-only backup when merging a healthy account', async () => {
    const s = await setup();
    await s.accounts.add(account(), { type: 'apiKey', key: 'local-key' });
    await s.repos.health.recordSuccess('a', 123);
    const data = {
      ...payload([{ ...account(), credential: { type: 'apiKey' as const, key: 'ignored' } }]),
      includesCredentials: false,
    };
    expect(await restoreBackupPayload(s, data, 'merge')).toMatchObject({ needsSignIn: 0 });
    expect(await s.credentials.load('a')).toEqual({ type: 'apiKey', key: 'local-key' });
    expect(await s.repos.health.get('a')).toMatchObject({ statusType: 'ok', lastSuccessAt: 123 });
  });

  it.each([false, true])('preserves imported sortOrder with credentials=%p', async (includesCredentials) => {
    const s = await setup();
    const entries = [30, -10, 5].map((sortOrder, i) => ({
      ...account(`account-${i}`),
      sortOrder,
      ...(includesCredentials ? { credential: { type: 'apiKey' as const, key: 'key' } } : {}),
    }));
    await restoreBackupPayload(s, { ...payload(entries), includesCredentials }, 'replace');
    expect((await s.repos.accounts.list()).map(({ id, sortOrder }) => ({ id, sortOrder }))).toEqual([
      { id: 'account-1', sortOrder: -10 },
      { id: 'account-2', sortOrder: 5 },
      { id: 'account-0', sortOrder: 30 },
    ]);
  });

  it('restores a merged account sortOrder without changing unrelated accounts', async () => {
    const s = await setup();
    await s.repos.accounts.create({ ...account(), sortOrder: 9 });
    await s.repos.accounts.create({ ...account('keep'), sortOrder: 42 });
    await restoreBackupPayload(s, payload([{ ...account(), sortOrder: 19 }]), 'merge');
    expect(await s.repos.accounts.get('a')).toMatchObject({ sortOrder: 19 });
    expect(await s.repos.accounts.get('keep')).toMatchObject({ sortOrder: 42 });
  });

  it('clears orphan favorite references during replace and applies only restored favorites', async () => {
    const s = await setup();
    await s.repos.accounts.create(account('old'));
    for (const id of ['old', 'orphan', 'a']) await s.repos.settings.setJson(`favorite:${id}`, true);
    await s.repos.settings.setJson('favorite', 'unrelated');
    await s.repos.settings.setJson('meter-display', 'remaining');

    await restoreBackupPayload(s, payload([account(), { ...account('b'), favorite: true }]), 'replace');

    for (const id of ['old', 'orphan', 'a']) expect(await s.repos.settings.get(`favorite:${id}`)).toBeNull();
    expect(await s.repos.settings.getJson('favorite:b', false)).toBe(true);
    expect(await s.repos.settings.getJson('favorite', null)).toBe('unrelated');
    expect(await s.repos.settings.getJson('meter-display', null)).toBe('remaining');
  });

  it.each([
    { authMethod: 'manual' as const },
    { authMethod: 'apiKey' as const, manual: { meters: [] } },
    { authMethod: 'webviewSession' as const },
    { authMethod: 'apiKey' as const, providerId: 'deepseek' },
  ])('leaves conflicting existing accounts untouched: %p', async (overrides) => {
    const s = await setup();
    await s.repos.accounts.create({ ...account(), ...overrides });
    expect(await restoreBackupPayload(s, payload(), 'merge')).toEqual({
      imported: 0,
      updated: 0,
      skipped: 1,
      needsSignIn: 0,
    });
    expect(await s.repos.accounts.get('a')).toMatchObject(overrides);
  });

  it('marks an existing account for sign-in if credentials are missing or replacement fails', async () => {
    const s = await setup();
    await s.repos.accounts.create(account());
    await s.repos.alerts.upsertRule({
      id: 'old-rule',
      accountId: 'a',
      meterId: 'old',
      kind: 'usage-over',
      threshold: 0.9,
      enabled: true,
    });
    const entry = {
      ...account(),
      favorite: true,
      alertRules: [
        {
          id: 'new-rule',
          meterId: 'new',
          model: 'model',
          kind: 'usage-over' as const,
          threshold: 0.5,
          enabled: true,
        },
      ],
    };
    expect(await restoreBackupPayload(s, payload([entry]), 'merge')).toMatchObject({
      updated: 1,
      needsSignIn: 1,
    });
    expect(await s.repos.settings.getJson('favorite:a', false)).toBe(true);
    expect(await s.repos.alerts.rules('a')).toEqual([
      expect.objectContaining({ id: 'new-rule', model: 'model' }),
    ]);
    jest.spyOn(s.accounts, 'updateCredential').mockRejectedValue(new Error('keychain unavailable'));
    expect(
      await restoreBackupPayload(
        s,
        payload([{ ...account(), credential: { type: 'apiKey', key: 'k' } }]),
        'merge',
      ),
    ).toMatchObject({ updated: 1, needsSignIn: 1 });
  });

  it('recovers an individual add failure and skips a row that cannot be created at all', async () => {
    const s = await setup();
    jest.spyOn(s.accounts, 'add').mockRejectedValue(new Error('keychain failed'));
    const data = payload([{ ...account(), credential: { type: 'apiKey', key: 'k' } }]);
    expect(await restoreBackupPayload(s, data, 'merge')).toMatchObject({
      imported: 1,
      needsSignIn: 1,
    });
    expect(await s.repos.health.get('a')).toMatchObject({
      statusType: 'authExpired',
    });
    jest.spyOn(s.repos.accounts, 'create').mockRejectedValue(new Error('database full'));
    expect(await restoreBackupPayload(s, payload([account('b')]), 'merge')).toMatchObject({
      imported: 0,
      skipped: 1,
    });
  });

  it('drops incompatible credentials and restores explicitly disabled settings', async () => {
    const s = await setup();
    const data = {
      ...payload([
        {
          ...account(),
          credential: { type: 'oauth' as const, accessToken: 'wrong-type' },
        },
      ]),
      settings: {
        codexResetEnabled: false,
        meterDisplay: 'remaining' as const,
      },
    };
    expect(await restoreBackupPayload(s, data, 'merge')).toMatchObject({
      imported: 1,
      needsSignIn: 1,
    });
    expect(await s.credentials.load('a')).toBeNull();
    expect(await s.repos.settings.getJson(CONSENT_KEY, null)).toEqual(
      expect.objectContaining({ enabled: false }),
    );
    expect(await s.repos.settings.getJson('meter-display', null)).toBe('remaining');
  });
});

describe('backup export boundary metadata', () => {
  it('omits unsupported accounts and unavailable credentials while retaining favorites and model rules', async () => {
    const s = await setup();
    for (const entry of [
      account(),
      account('b'),
      account('c'),
      { ...account('legacy'), manual: { meters: [] } },
      { ...account('unsupported'), providerId: 'claude' },
    ])
      await s.repos.accounts.create(entry);
    await s.credentials.save('b', { type: 'session', cookies: {} });
    await s.credentials.save('c', { type: 'apiKey', key: 'k' });
    await s.repos.settings.setJson('favorite:c', true);
    await s.repos.settings.setJson('meter-display', 'remaining');
    await s.repos.settings.setJson(CONSENT_KEY, {
      enabled: false,
      acceptedAt: 'invalid',
    });
    for (const id of ['rule1', 'rule2'])
      await s.repos.alerts.upsertRule({
        id,
        accountId: 'c',
        meterId: 'm',
        model: 'model',
        kind: 'usage-over',
        threshold: 0.8,
        enabled: true,
      });
    jest.spyOn(envelope, 'encryptBackup').mockImplementation(async (data) => JSON.stringify(data));
    const result = await createEncryptedBackup(s, {
      password: 'password',
      includeCredentials: true,
    });
    expect(result.summary).toEqual({ accounts: 3, withCredentials: 1 });
    const exported = JSON.parse(result.content);
    expect(exported.accounts.find((entry: BackupAccountV1) => entry.id === 'c')).toMatchObject({
      favorite: true,
      alertRules: [
        expect.objectContaining({ model: 'model' }),
        expect.objectContaining({ model: 'model' }),
      ],
    });
    expect(exported.settings).toMatchObject({
      codexResetEnabled: false,
      meterDisplay: 'remaining',
    });
    jest.spyOn(envelope, 'decryptBackup').mockResolvedValue(exported);
    expect((await inspectEncryptedBackup(result.content, 'password')).summary.withCredentials).toBe(
      1,
    );
  });
});
