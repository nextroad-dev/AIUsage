import crypto from 'node:crypto';

import { AccountService } from '@/authkit/account-service';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import {
  createEncryptedBackup,
  inspectEncryptedBackup,
  NEEDS_SIGN_IN_MESSAGE,
  restoreBackupPayload,
  type BackupPayloadV1,
} from '@/backup/archive';
import {
  BackupError,
  base64ToBytes,
  bytesToBase64,
  decryptBackup,
  deriveKey,
  encryptBackup,
  utf8Decode,
  utf8Encode,
  type AesGcmBackend,
} from '@/backup/crypto';
import type { UsageSnapshot } from '@/core/types';
import { CONSENT_KEY, SOURCE as CODEX_RESET_SOURCE } from '@/data/codex-reset/service';
import {
  getCurrencyDisplay,
  getManualRenewals,
  getPausedAccounts,
  getPrices,
  setAccountPaused,
  setCurrencyDisplay,
  setManualRenewal,
  setPrice,
} from '@/data/prices';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import {
  CUSTOM_SPEC_TEMPLATES,
  getCustomSpec,
  parseCustomSpecJson,
  setCustomSpec,
} from '@/providers/custom-spec';
import { getRelayMeta, setRelayMeta } from '@/providers/relay/meta';
import { memoryDriver } from '@/test-utils/sqlite';

const PASSWORD = 'correct horse';
const ITERATIONS = 1000;

const nodeAesBackend: AesGcmBackend = {
  async randomBytes(length) {
    return new Uint8Array(crypto.randomBytes(length));
  },
  async encrypt(key, iv, plaintext, aad) {
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv), {
      authTagLength: 16,
    });
    cipher.setAAD(Buffer.from(aad));
    const data = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
    return new Uint8Array(Buffer.concat([data, cipher.getAuthTag()]));
  },
  async decrypt(key, iv, ciphertextWithTag, aad) {
    const buf = Buffer.from(ciphertextWithTag);
    const data = buf.subarray(0, buf.length - 16);
    const tag = buf.subarray(buf.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv), {
      authTagLength: 16,
    });
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return new Uint8Array(Buffer.concat([decipher.update(data), decipher.final()]));
  },
};

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (e) {
    expect(e).toBeInstanceOf(BackupError);
    return (e as BackupError).code;
  }
}

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const kv = memoryKv();
  const credentials = new CredentialStore(kv);
  const accounts = new AccountService(repos, credentials);
  return { repos, credentials, accounts, kv };
}

async function seed(s: Awaited<ReturnType<typeof setup>>) {
  const { repos, accounts, credentials } = s;
  await accounts.add(
    {
      id: 'acc-or',
      providerId: 'openrouter',
      label: 'OpenRouter Work',
      region: 'intl',
      authMethod: 'apiKey',
      createdAt: 100,
    },
    { type: 'apiKey', key: 'sk-or-secret' },
  );
  await setPrice(repos, 'acc-or', { amount: 20, currency: 'USD', cycle: 'monthly' });
  await setManualRenewal(repos, 'acc-or', '2026-11-01T12:00:00.000Z');
  await setAccountPaused(repos, 'acc-or', true);
  await repos.alerts.upsertRule({
    id: 'acc-or|credits|override',
    accountId: 'acc-or',
    meterId: 'credits',
    kind: 'usage-over',
    threshold: 0.8,
    enabled: true,
  });

  await accounts.add(
    {
      id: 'acc-codex',
      providerId: 'codex',
      label: 'Codex',
      authMethod: 'oauthPkce',
      createdAt: 101,
    },
    { type: 'oauth', accessToken: 'codex-token', refreshToken: 'codex-refresh' },
  );

  await accounts.add(
    {
      id: 'acc-custom',
      providerId: 'custom-spec',
      label: 'My API',
      authMethod: 'apiKey',
      createdAt: 102,
    },
    { type: 'apiKey', key: 'sk-custom' },
  );
  const parsedSpec = parseCustomSpecJson(CUSTOM_SPEC_TEMPLATES[0].json);
  if (!parsedSpec.ok) throw new Error(parsedSpec.error);
  await setCustomSpec(repos, 'acc-custom', parsedSpec.spec);

  await accounts.add(
    {
      id: 'acc-relay',
      providerId: 'relay',
      label: 'My Relay',
      authMethod: 'apiKey',
      createdAt: 103,
    },
    { type: 'apiKey', key: 'sk-relay', baseUrl: 'https://relay.example.com', adapter: 'new-api' },
  );
  await setRelayMeta(repos, 'acc-relay', {
    type: 'new-api',
    version: 'v1.2.3',
    latencyMs: 42,
    checkedAt: 500,
  });

  // Legacy accounts must never be exported.
  await repos.accounts.create({
    id: 'legacy-manual',
    providerId: 'claude',
    label: 'Old Manual',
    authMethod: 'manual',
    createdAt: 1,
  });
  await repos.accounts.create({
    id: 'legacy-cookie',
    providerId: 'cursor',
    label: 'Old Cookie',
    authMethod: 'webviewSession',
    createdAt: 2,
  });
  await credentials.save('legacy-cookie', {
    type: 'session',
    cookies: { session: 'cookie-secret' },
  });

  await repos.settings.setJson('alerts', {
    enabled: false,
    thresholds: [0.5, 0.9],
    backgroundRefresh: false,
  });
  await setCurrencyDisplay(repos, { displayCurrency: 'CNY', usdToCny: 7.5 });
  await repos.settings.setJson(CONSENT_KEY, {
    version: 1,
    source: CODEX_RESET_SOURCE,
    enabled: true,
    acceptedAt: 12345,
  });
}

const SECRETS = [
  'sk-or-secret',
  'codex-token',
  'codex-refresh',
  'sk-custom',
  'sk-relay',
  'cookie-secret',
];

describe('backup crypto', () => {
  it('matches Node PBKDF2-HMAC-SHA256 vectors, including the yielding path', async () => {
    const vectors: [string, string, number][] = [
      ['password', 'salt', 1],
      ['password', 'salt', 2],
      ['pässwörd🔑', 'NaCl', 1000],
      ['correct horse', '1234567890abcdef', 2500],
    ];
    for (const [password, salt, iterations] of vectors) {
      const saltBytes = new Uint8Array(Buffer.from(salt, 'utf8'));
      const derived = await deriveKey(password, saltBytes, iterations);
      const expected = crypto.pbkdf2Sync(
        Buffer.from(password, 'utf8'),
        Buffer.from(saltBytes),
        iterations,
        32,
        'sha256',
      );
      expect(Buffer.from(derived).toString('hex')).toBe(expected.toString('hex'));
    }
  });

  it('round-trips base64 and UTF-8 without Node buffers', () => {
    const text = 'AI Usage 备份 🔐\nline 2';
    const bytes = utf8Encode(text);
    expect(utf8Decode(bytes)).toBe(text);
    expect(utf8Decode(base64ToBytes(bytesToBase64(bytes)))).toBe(text);
    for (const bad of ['A', 'AAAA=', 'A===', 'AA=A', '!!!!', 'AAAA====']) {
      expect(() => base64ToBytes(bad)).toThrow();
    }
  });

  it('encrypts and decrypts a payload with a fresh salt and IV each time', async () => {
    const payload = { hello: '世界', nested: [1, true, null], secret: 'sk-test' };
    const raw = await encryptBackup(payload, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    const envelope = JSON.parse(raw) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      format: 'aiusage-backup',
      version: 1,
      kdf: 'PBKDF2-SHA256',
      iterations: ITERATIONS,
      cipher: 'AES-256-GCM',
    });
    expect(Buffer.from(envelope.salt as string, 'base64')).toHaveLength(16);
    expect(Buffer.from(envelope.iv as string, 'base64')).toHaveLength(12);
    expect(Buffer.from(envelope.ciphertext as string, 'base64').length).toBeGreaterThan(16);
    expect(raw).not.toContain('sk-test');
    await expect(decryptBackup(raw, PASSWORD, { backend: nodeAesBackend })).resolves.toEqual(
      payload,
    );

    const again = await encryptBackup(payload, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    expect(again).not.toBe(raw);
  });

  it('rejects wrong passwords and tampered ciphertext or header fields', async () => {
    const raw = await encryptBackup({ ok: true }, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    expect(await errorCode(decryptBackup(raw, 'wrong password', { backend: nodeAesBackend }))).toBe(
      'wrong-password',
    );

    const tamperedCiphertext = JSON.parse(raw) as Record<string, unknown>;
    const ct = Buffer.from(tamperedCiphertext.ciphertext as string, 'base64');
    ct[0] ^= 0xff;
    tamperedCiphertext.ciphertext = ct.toString('base64');
    expect(
      await errorCode(
        decryptBackup(JSON.stringify(tamperedCiphertext), PASSWORD, { backend: nodeAesBackend }),
      ),
    ).toBe('wrong-password');

    // The envelope header is authenticated as AAD, so changing iterations also fails GCM.
    const tamperedHeader = { ...JSON.parse(raw), iterations: ITERATIONS + 1 };
    expect(
      await errorCode(
        decryptBackup(JSON.stringify(tamperedHeader), PASSWORD, { backend: nodeAesBackend }),
      ),
    ).toBe('wrong-password');
  });

  it('reports weak passwords, invalid formats and unsupported versions', async () => {
    expect(
      await errorCode(
        encryptBackup({ ok: true }, '12345', { backend: nodeAesBackend, iterations: ITERATIONS }),
      ),
    ).toBe('weak-password');

    const raw = await encryptBackup({ ok: true }, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    expect(await errorCode(decryptBackup(raw, '12345', { backend: nodeAesBackend }))).toBe(
      'weak-password',
    );
    expect(await errorCode(decryptBackup('not json', PASSWORD))).toBe('invalid-format');
    expect(
      await errorCode(
        decryptBackup(JSON.stringify({ ...JSON.parse(raw), format: 'other' }), PASSWORD),
      ),
    ).toBe('invalid-format');
    expect(
      await errorCode(decryptBackup(JSON.stringify({ ...JSON.parse(raw), version: 2 }), PASSWORD)),
    ).toBe('unsupported-version');
    expect(
      await errorCode(
        decryptBackup(JSON.stringify({ ...JSON.parse(raw), salt: 'not base64!' }), PASSWORD),
      ),
    ).toBe('invalid-format');
  });
});

describe('backup archive export and restore', () => {
  it('exports config-only backups with zero secrets and restores them as needing sign-in', async () => {
    const s = await setup();
    await seed(s);

    const { content, summary } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        now: () => new Date('2026-10-06T12:00:00.000Z'),
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: false },
    );
    expect(summary).toEqual({ accounts: 4, withCredentials: 0 });
    for (const secret of SECRETS) expect(content).not.toContain(secret);

    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });
    expect(inspection.summary).toEqual({
      accounts: 4,
      withCredentials: 0,
      exportedAt: '2026-10-06T12:00:00.000Z',
      includesCredentials: false,
    });
    expect(inspection.payload.accounts.map((a) => a.id)).toEqual([
      'acc-or',
      'acc-codex',
      'acc-custom',
      'acc-relay',
    ]);
    for (const account of inspection.payload.accounts) expect(account.credential).toBeUndefined();

    const plain = JSON.stringify(
      await decryptBackup(content, PASSWORD, { backend: nodeAesBackend }),
    );
    for (const secret of SECRETS) expect(plain).not.toContain(secret);

    const dest = await setup();
    const result = await restoreBackupPayload(
      { repos: dest.repos, accounts: dest.accounts, credentials: dest.credentials },
      inspection.payload,
      'merge',
    );
    expect(result).toEqual({ imported: 4, updated: 0, skipped: 0, needsSignIn: 4 });
    expect((await dest.repos.accounts.list()).map((a) => a.id)).toEqual([
      'acc-or',
      'acc-codex',
      'acc-custom',
      'acc-relay',
    ]);
    expect(await dest.repos.accounts.get('acc-or')).toMatchObject({
      label: 'OpenRouter Work',
      region: 'intl',
      authMethod: 'apiKey',
      createdAt: 100,
    });
    for (const account of inspection.payload.accounts) {
      expect(await dest.credentials.load(account.id)).toBeNull();
      expect(await dest.repos.health.get(account.id)).toMatchObject({
        statusType: 'authExpired',
        errorMessage: NEEDS_SIGN_IN_MESSAGE,
        failures: 0,
      });
    }
    expect(await getPrices(dest.repos)).toEqual({
      'acc-or': { amount: 20, currency: 'USD', cycle: 'monthly' },
    });
    expect(await getManualRenewals(dest.repos)).toEqual({
      'acc-or': '2026-11-01T12:00:00.000Z',
    });
    expect(await getPausedAccounts(dest.repos)).toEqual(new Set(['acc-or']));
    expect(await dest.repos.alerts.rules('acc-or')).toMatchObject([
      {
        id: 'acc-or|credits|override',
        accountId: 'acc-or',
        meterId: 'credits',
        kind: 'usage-over',
        threshold: 0.8,
        enabled: true,
      },
    ]);
    expect((await getCustomSpec(dest.repos, 'acc-custom'))?.requests[0].url).toBe(
      'https://api.example.com/v1/balance',
    );
    expect(await getRelayMeta(dest.repos, 'acc-relay')).toEqual({
      type: 'new-api',
      version: 'v1.2.3',
      latencyMs: 42,
      checkedAt: 500,
    });
    expect(await dest.repos.settings.getJson('alerts', null)).toMatchObject({
      enabled: false,
      thresholds: [0.5, 0.9],
      backgroundRefresh: false,
    });
    expect(await getCurrencyDisplay(dest.repos)).toEqual({
      displayCurrency: 'CNY',
      usdToCny: 7.5,
    });
    expect(await dest.repos.settings.getJson(CONSENT_KEY, null)).toMatchObject({
      version: 1,
      source: CODEX_RESET_SOURCE,
      enabled: true,
      acceptedAt: expect.any(Number),
    });
  });

  it('exports full backups with credentials and restores them in replace mode', async () => {
    const s = await setup();
    await seed(s);
    const { content, summary } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: true },
    );
    expect(summary).toEqual({ accounts: 4, withCredentials: 4 });
    for (const secret of SECRETS.slice(0, -1)) expect(content).not.toContain(secret);

    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });
    expect(inspection.summary).toMatchObject({
      accounts: 4,
      withCredentials: 4,
      includesCredentials: true,
    });
    expect(inspection.payload.accounts.find((a) => a.id === 'acc-or')?.credential).toEqual({
      type: 'apiKey',
      key: 'sk-or-secret',
    });
    expect(inspection.payload.accounts.some((a) => a.id.startsWith('legacy'))).toBe(false);

    const dest = await setup();
    await dest.accounts.add(
      {
        id: 'old',
        providerId: 'openrouter',
        label: 'Old',
        authMethod: 'apiKey',
        createdAt: 1,
      },
      { type: 'apiKey', key: 'old-key' },
    );
    await setPrice(dest.repos, 'old', { amount: 5, currency: 'USD' });
    await setAccountPaused(dest.repos, 'old', true);

    const result = await restoreBackupPayload(
      { repos: dest.repos, accounts: dest.accounts, credentials: dest.credentials },
      inspection.payload,
      'replace',
    );
    expect(result).toEqual({ imported: 4, updated: 0, skipped: 0, needsSignIn: 0 });
    expect(await dest.repos.accounts.get('old')).toBeNull();
    expect(await dest.credentials.load('old')).toBeNull();
    expect((await dest.repos.accounts.list()).map((a) => a.id).sort()).toEqual([
      'acc-codex',
      'acc-custom',
      'acc-or',
      'acc-relay',
    ]);
    expect(await dest.credentials.load('acc-or')).toEqual({ type: 'apiKey', key: 'sk-or-secret' });
    expect(await dest.credentials.load('acc-codex')).toEqual({
      type: 'oauth',
      accessToken: 'codex-token',
      refreshToken: 'codex-refresh',
    });
    expect(await dest.credentials.load('acc-relay')).toEqual({
      type: 'apiKey',
      key: 'sk-relay',
      baseUrl: 'https://relay.example.com',
      adapter: 'new-api',
    });
    expect(await dest.repos.health.get('acc-or')).toBeNull();
    expect(await getPrices(dest.repos)).toEqual({
      'acc-or': { amount: 20, currency: 'USD', cycle: 'monthly' },
    });
    expect(await getPausedAccounts(dest.repos)).toEqual(new Set(['acc-or']));
  });

  it('merges into existing accounts without destroying snapshots and updates credentials', async () => {
    const s = await setup();
    await seed(s);
    const { content } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: true },
    );
    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });

    const dest = await setup();
    await dest.accounts.add(
      {
        id: 'acc-or',
        providerId: 'openrouter',
        label: 'Old label',
        authMethod: 'apiKey',
        createdAt: 50,
      },
      { type: 'apiKey', key: 'old-key' },
    );
    await setPrice(dest.repos, 'acc-or', { amount: 3, currency: 'USD' });
    const snapshot: UsageSnapshot = {
      providerId: 'openrouter',
      accountId: 'acc-or',
      fetchedAt: '2026-10-06T12:00:00.000Z',
      status: { type: 'ok' },
      meters: [
        {
          id: 'credits',
          label: 'Credits',
          kind: { type: 'balance', value: 9, unit: 'USD' },
          scope: { type: 'overall' },
        },
      ],
    };
    await dest.repos.snapshots.save(snapshot);
    await dest.accounts.add(
      { id: 'keep', providerId: 'openrouter', label: 'Keep', authMethod: 'apiKey', createdAt: 2 },
      { type: 'apiKey', key: 'keep-key' },
    );

    const result = await restoreBackupPayload(
      { repos: dest.repos, accounts: dest.accounts, credentials: dest.credentials },
      inspection.payload,
      'merge',
    );
    expect(result).toEqual({ imported: 3, updated: 1, skipped: 0, needsSignIn: 0 });
    expect(await dest.repos.accounts.get('acc-or')).toMatchObject({
      label: 'OpenRouter Work',
      region: 'intl',
      createdAt: 50,
    });
    expect(await dest.credentials.load('acc-or')).toEqual({ type: 'apiKey', key: 'sk-or-secret' });
    expect(await dest.repos.snapshots.latest('acc-or', 'openrouter')).toEqual(snapshot);
    expect(await getPrices(dest.repos)).toEqual({
      'acc-or': { amount: 20, currency: 'USD', cycle: 'monthly' },
    });
    expect(await dest.repos.alerts.rules('acc-or')).toMatchObject([
      {
        id: 'acc-or|credits|override',
        accountId: 'acc-or',
        meterId: 'credits',
        kind: 'usage-over',
        threshold: 0.8,
        enabled: true,
      },
    ]);
    expect(await dest.repos.accounts.get('keep')).not.toBeNull();
    expect(await dest.credentials.load('keep')).toEqual({ type: 'apiKey', key: 'keep-key' });
  });

  it('skips legacy and unsupported provider accounts on restore', async () => {
    const s = await setup();
    await seed(s);
    const { content } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: false },
    );
    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });
    const payload = JSON.parse(JSON.stringify(inspection.payload)) as BackupPayloadV1;
    payload.accounts.push({
      id: 'legacy-manual',
      providerId: 'claude',
      label: 'Legacy manual',
      authMethod: 'manual',
      sortOrder: 99,
      createdAt: 1,
    });
    payload.accounts.push({
      id: 'unsupported',
      providerId: 'claude',
      label: 'Unsupported',
      authMethod: 'apiKey',
      sortOrder: 100,
      createdAt: 2,
      credential: { type: 'apiKey', key: 'sk-never-saved' },
    });
    const dest = await setup();
    const result = await restoreBackupPayload(
      { repos: dest.repos, accounts: dest.accounts, credentials: dest.credentials },
      payload,
      'merge',
    );
    expect(result).toEqual({ imported: 4, updated: 0, skipped: 2, needsSignIn: 4 });
    expect(await dest.repos.accounts.get('legacy-manual')).toBeNull();
    expect(await dest.repos.accounts.get('unsupported')).toBeNull();
    expect(await dest.credentials.load('unsupported')).toBeNull();
  });

  it('rejects a malicious public http:// customSpec URL before touching stored data', async () => {
    const s = await setup();
    await seed(s);
    const { content } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: false },
    );
    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });
    const malicious = JSON.parse(JSON.stringify(inspection.payload)) as BackupPayloadV1;
    const custom = malicious.accounts.find((a) => a.id === 'acc-custom');
    expect(custom?.customSpec).toBeDefined();
    custom!.customSpec = {
      ...custom!.customSpec!,
      requests: custom!.customSpec!.requests.map((r, i) =>
        i === 0 ? { ...r, url: 'http://api.example.com/v1/balance' } : r,
      ),
    };
    const raw = await encryptBackup(malicious, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    expect(
      await errorCode(inspectEncryptedBackup(raw, PASSWORD, { backend: nodeAesBackend })),
    ).toBe('invalid-format');
    const accountsBefore = (await s.repos.accounts.list()).map((a) => a.id);
    const pricesBefore = await getPrices(s.repos);
    expect(
      await errorCode(
        restoreBackupPayload(
          { repos: s.repos, accounts: s.accounts, credentials: s.credentials },
          malicious,
          'replace',
        ),
      ),
    ).toBe('invalid-format');
    expect((await s.repos.accounts.list()).map((a) => a.id)).toEqual(accountsBefore);
    expect(await getPrices(s.repos)).toEqual(pricesBefore);
    expect(await s.credentials.load('acc-or')).toEqual({ type: 'apiKey', key: 'sk-or-secret' });
  });

  it('rejects a relay credential with a public http:// base URL', async () => {
    const s = await setup();
    await seed(s);
    const { content } = await createEncryptedBackup(
      {
        repos: s.repos,
        credentials: s.credentials,
        backend: nodeAesBackend,
        iterations: ITERATIONS,
      },
      { password: PASSWORD, includeCredentials: true },
    );
    const inspection = await inspectEncryptedBackup(content, PASSWORD, { backend: nodeAesBackend });
    const malicious = JSON.parse(JSON.stringify(inspection.payload)) as BackupPayloadV1;
    const relay = malicious.accounts.find((a) => a.id === 'acc-relay');
    expect(relay?.credential?.type).toBe('apiKey');
    if (relay?.credential?.type === 'apiKey') {
      relay.credential.baseUrl = 'http://relay.example.com';
    }
    const raw = await encryptBackup(malicious, PASSWORD, {
      backend: nodeAesBackend,
      iterations: ITERATIONS,
    });
    expect(
      await errorCode(inspectEncryptedBackup(raw, PASSWORD, { backend: nodeAesBackend })),
    ).toBe('invalid-format');
    expect(
      await errorCode(
        restoreBackupPayload(
          { repos: s.repos, accounts: s.accounts, credentials: s.credentials },
          malicious,
          'merge',
        ),
      ),
    ).toBe('invalid-format');
  });
});
