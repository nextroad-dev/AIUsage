import { AccountService } from '@/authkit/account-service';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import type { UsageSnapshot } from '@/core/types';
import { getPrices, setPrice } from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const creds = new CredentialStore(memoryKv());
  return { db, repos, creds, service: new AccountService(repos, creds) };
}

describe('AccountService.updateCredential', () => {
  it('replaces the credential and keeps label, order, snapshots, price and alert rules', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'acc-1',
      providerId: 'openrouter',
      label: 'Work',
      region: 'intl',
      authMethod: 'apiKey',
      sortOrder: 3,
      createdAt: 12345,
    });
    await s.repos.accounts.create({
      id: 'other',
      providerId: 'deepseek',
      label: 'Other',
      authMethod: 'apiKey',
      sortOrder: 1,
      createdAt: 1,
    });
    await s.creds.save('acc-1', { type: 'apiKey', key: 'old-key' });
    await setPrice(s.repos, 'acc-1', { amount: 20, currency: 'USD' });
    const snapshot: UsageSnapshot = {
      providerId: 'openrouter',
      accountId: 'acc-1',
      plan: 'Pro',
      fetchedAt: NOW.toISOString(),
      status: { type: 'ok' },
      meters: [
        {
          id: 'credits',
          label: 'Credits balance',
          kind: { type: 'balance', value: 12.5, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ],
    };
    await s.repos.snapshots.save(snapshot);
    const rule = {
      id: 'rule-1',
      accountId: 'acc-1',
      meterId: 'credits',
      kind: 'usage-over' as const,
      threshold: 0.8,
      enabled: true,
    };
    await s.repos.alerts.upsertRule(rule);
    await s.repos.health.recordSuccess('acc-1', NOW.getTime());

    await s.service.updateCredential('acc-1', { type: 'apiKey', key: 'new-key' });

    expect(await s.creds.load('acc-1')).toEqual({ type: 'apiKey', key: 'new-key' });
    expect(await s.repos.accounts.get('acc-1')).toMatchObject({
      id: 'acc-1',
      providerId: 'openrouter',
      label: 'Work',
      region: 'intl',
      authMethod: 'apiKey',
      sortOrder: 3,
      createdAt: 12345,
    });
    expect((await s.repos.accounts.list()).map((a) => a.id)).toEqual(['other', 'acc-1']);
    expect(await s.repos.snapshots.latest('acc-1', 'openrouter')).toEqual(snapshot);
    expect(await s.repos.alerts.rules('acc-1')).toEqual([rule]);
    expect(await getPrices(s.repos)).toEqual({ 'acc-1': { amount: 20, currency: 'USD' } });
    expect(await s.repos.health.get('acc-1')).toMatchObject({
      statusType: 'ok',
      lastSuccessAt: NOW.getTime(),
    });
  });

  it('rejects invalid credentials without overwriting the stored credential', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'acc',
      providerId: 'openrouter',
      label: 'Acc',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    await s.creds.save('acc', { type: 'apiKey', key: 'old' });

    await expect(
      s.service.updateCredential('acc', { type: 'session', cookies: { sid: 's' } }),
    ).rejects.toThrow(/Only supported/);
    await expect(s.service.updateCredential('acc', { type: 'apiKey', key: '   ' })).rejects.toThrow(
      /Only supported/,
    );
    await expect(
      s.service.updateCredential(
        'acc',
        { type: 'oauth', accessToken: 'token' },
        { authMethod: 'oauthPkce' },
      ),
    ).rejects.toThrow(/Only supported/);
    expect(await s.creds.load('acc')).toEqual({ type: 'apiKey', key: 'old' });
    expect((await s.repos.accounts.get('acc'))?.authMethod).toBe('apiKey');

    await s.repos.accounts.create({
      id: 'codex',
      providerId: 'codex',
      label: 'Codex',
      authMethod: 'oauthPkce',
      createdAt: 2,
    });
    await s.creds.save('codex', { type: 'oauth', accessToken: 'old-token' });
    await expect(
      s.service.updateCredential(
        'codex',
        { type: 'apiKey', key: 'wrong-type' },
        { authMethod: 'oauthPkce' },
      ),
    ).rejects.toThrow(/Only supported/);
    expect(await s.creds.load('codex')).toEqual({ type: 'oauth', accessToken: 'old-token' });
  });

  it('refuses missing, manual and legacy accounts without writing credentials', async () => {
    const s = await setup();
    await expect(
      s.service.updateCredential('missing', { type: 'apiKey', key: 'k' }),
    ).rejects.toThrow(/does not exist/);

    await s.repos.accounts.create({
      id: 'manual',
      providerId: 'openrouter',
      label: 'Manual',
      authMethod: 'manual',
      manual: { meters: [] },
      createdAt: 1,
    });
    await expect(
      s.service.updateCredential('manual', { type: 'apiKey', key: 'k' }),
    ).rejects.toThrow(/Only supported/);

    await s.repos.accounts.create({
      id: 'legacy',
      providerId: 'cursor',
      label: 'Old',
      authMethod: 'webviewSession',
      createdAt: 2,
    });
    await expect(
      s.service.updateCredential('legacy', { type: 'apiKey', key: 'k' }),
    ).rejects.toThrow(/Only supported/);
    expect(await s.creds.load('manual')).toBeNull();
    expect(await s.creds.load('legacy')).toBeNull();
  });

  it('updates authMethod and region only when they change', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'acc',
      providerId: 'openrouter',
      label: 'Acc',
      region: 'intl',
      authMethod: 'oauthPkce',
      createdAt: 1,
    });
    await s.creds.save('acc', { type: 'apiKey', key: 'issued-old' });

    await s.service.updateCredential(
      'acc',
      { type: 'apiKey', key: 'manual-key' },
      { authMethod: 'apiKey', region: 'cn' },
    );
    expect(await s.repos.accounts.get('acc')).toMatchObject({
      authMethod: 'apiKey',
      region: 'cn',
    });

    await s.service.updateCredential('acc', { type: 'apiKey', key: 'rotated-key' });
    expect(await s.repos.accounts.get('acc')).toMatchObject({
      authMethod: 'apiKey',
      region: 'cn',
    });
    expect(await s.creds.load('acc')).toEqual({ type: 'apiKey', key: 'rotated-key' });
  });

  const historySnapshot = (accountId: string, providerId = 'openrouter'): UsageSnapshot => ({
    providerId,
    accountId,
    fetchedAt: NOW.toISOString(),
    status: { type: 'ok' },
    meters: [
      {
        id: 'usage_daily',
        label: 'Spend: today',
        kind: { type: 'amount', used: 1, unit: 'USD' },
        scope: { type: 'overall' },
      },
    ],
  });

  it('keeps history when a reconnected OAuth credential has the same upstream account id', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'codex',
      providerId: 'codex',
      label: 'Codex',
      authMethod: 'oauthPkce',
      createdAt: 1,
    });
    await s.creds.save('codex', {
      type: 'oauth',
      accessToken: 'old-token',
      accountId: 'user-1',
    });
    const old = historySnapshot('codex', 'codex');
    await s.repos.snapshots.save(old);

    await s.service.updateCredential('codex', {
      type: 'oauth',
      accessToken: 'new-token',
      accountId: 'user-1',
    });

    expect(await s.creds.load('codex')).toEqual({
      type: 'oauth',
      accessToken: 'new-token',
      accountId: 'user-1',
    });
    expect(await s.repos.snapshots.latest('codex', 'codex')).toEqual(old);
  });

  it('rejects a different OAuth account id without changing the credential or history', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'codex',
      providerId: 'codex',
      label: 'Codex',
      authMethod: 'oauthPkce',
      createdAt: 1,
    });
    await s.creds.save('codex', {
      type: 'oauth',
      accessToken: 'old-token',
      accountId: 'user-1',
    });
    const old = historySnapshot('codex', 'codex');
    await s.repos.snapshots.save(old);

    await expect(
      s.service.updateCredential('codex', {
        type: 'oauth',
        accessToken: 'other-token',
        accountId: 'user-2',
      }),
    ).rejects.toThrow(/does not match/);

    expect(await s.creds.load('codex')).toEqual({
      type: 'oauth',
      accessToken: 'old-token',
      accountId: 'user-1',
    });
    expect(await s.repos.accounts.get('codex')).toMatchObject({ authMethod: 'oauthPkce' });
    expect(await s.repos.snapshots.latest('codex', 'codex')).toEqual(old);
  });

  it('keeps API key history when clearHistory is false', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'acc',
      providerId: 'openrouter',
      label: 'Work',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    await s.creds.save('acc', { type: 'apiKey', key: 'old-key' });
    const old = historySnapshot('acc');
    await s.repos.snapshots.save(old);
    await s.repos.manual.set('acc', 'usage_daily', 1, NOW.toISOString());

    await s.service.updateCredential(
      'acc',
      { type: 'apiKey', key: 'new-key' },
      { clearHistory: false },
    );

    expect(await s.creds.load('acc')).toEqual({ type: 'apiKey', key: 'new-key' });
    expect(await s.repos.snapshots.latest('acc', 'openrouter')).toEqual(old);
    expect(await s.repos.manual.get('acc')).toHaveProperty('usage_daily');
  });

  it('clears API key history and alert state when clearHistory is true, keeping label and rules', async () => {
    const s = await setup();
    await s.repos.accounts.create({
      id: 'acc',
      providerId: 'openrouter',
      label: 'Work',
      authMethod: 'apiKey',
      createdAt: 1,
    });
    await s.creds.save('acc', { type: 'apiKey', key: 'old-key' });
    await s.repos.snapshots.save(historySnapshot('acc'));
    await s.repos.manual.set('acc', 'usage_daily', 1, NOW.toISOString());
    const rule = {
      id: 'rule-1',
      accountId: 'acc',
      meterId: 'usage_daily',
      kind: 'usage-over' as const,
      threshold: 0.8,
      enabled: true,
    };
    await s.repos.alerts.upsertRule(rule);
    await s.repos.alerts.markFired('rule-1', 'cycle-1', 100);

    await s.service.updateCredential(
      'acc',
      { type: 'apiKey', key: 'new-key' },
      { clearHistory: true },
    );

    expect(await s.creds.load('acc')).toEqual({ type: 'apiKey', key: 'new-key' });
    expect(await s.repos.accounts.get('acc')).toMatchObject({
      label: 'Work',
      authMethod: 'apiKey',
    });
    expect(await s.repos.alerts.rules('acc')).toEqual([rule]);
    expect(await s.repos.snapshots.latest('acc', 'openrouter')).toBeNull();
    expect(await s.repos.manual.get('acc')).toEqual({});
    expect(await s.repos.alerts.hasFired('rule-1', 'cycle-1')).toBe(false);
    expect(await s.db.all('SELECT * FROM meter_samples WHERE account_id = ?', ['acc'])).toEqual([]);
  });
});

describe('AccountService.getRelayBaseUrl', () => {
  it('returns only the saved relay address and never the key', async () => {
    const s = await setup();
    expect(await s.service.getRelayBaseUrl('missing')).toBeUndefined();

    await s.creds.save('relay', {
      type: 'apiKey',
      key: 'sk-secret',
      baseUrl: 'https://relay.example.com',
      adapter: 'new-api',
    });
    expect(await s.service.getRelayBaseUrl('relay')).toBe('https://relay.example.com');

    await s.creds.save('no-base', { type: 'apiKey', key: 'sk-other' });
    expect(await s.service.getRelayBaseUrl('no-base')).toBeUndefined();

    await s.creds.save('oauth', { type: 'oauth', accessToken: 'token' });
    expect(await s.service.getRelayBaseUrl('oauth')).toBeUndefined();
  });
});

describe('AccountService.getRelayInfo', () => {
  it('returns only non-secret relay metadata, never the key', async () => {
    const s = await setup();
    expect(await s.service.getRelayInfo('missing')).toEqual({});

    await s.creds.save('relay', {
      type: 'apiKey',
      key: 'sk-secret',
      baseUrl: 'https://relay.example.com',
      adapter: 'new-api',
      userId: '42',
    });
    expect(await s.service.getRelayInfo('relay')).toEqual({
      baseUrl: 'https://relay.example.com',
      userId: '42',
    });

    await s.creds.save('oauth', { type: 'oauth', accessToken: 'token' });
    expect(await s.service.getRelayInfo('oauth')).toEqual({});
  });
});
