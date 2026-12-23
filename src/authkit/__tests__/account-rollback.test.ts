import { AccountService } from '@/authkit/account-service';
import type { Credential, UsageSnapshot } from '@/core/types';

const snapshot: UsageSnapshot = {
  accountId: 'a',
  providerId: 'codex',
  fetchedAt: '2026-10-06T00:00:00Z',
  status: { type: 'ok' },
  meters: [],
};
const account = {
  id: 'a',
  providerId: 'codex',
  label: 'Codex',
  authMethod: 'oauthPkce' as const,
  createdAt: 1,
};
const oauth = (accountId?: string): Credential => ({
  type: 'oauth',
  accessToken: 't',
  accountId,
});

function setup(previous: Credential | null = null) {
  const repos = {
    accounts: {
      get: jest.fn().mockResolvedValue(account),
      setAuthMethod: jest.fn().mockResolvedValue(undefined),
      updateAuth: jest.fn().mockResolvedValue(undefined),
    },
    snapshots: { save: jest.fn().mockResolvedValue(undefined) },
    health: { recordSuccess: jest.fn().mockResolvedValue(undefined) },
  };
  const creds = {
    load: jest.fn().mockResolvedValue(previous),
    save: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  return {
    repos,
    creds,
    service: new AccountService(repos as never, creds as never),
  };
}

describe('credential replacement transaction boundaries', () => {
  it.each([null, { ...account, manual: { meters: [] } }])(
    'rejects an unsupported saved account before changing credentials: %p',
    async (saved) => {
      const { service, repos, creds } = setup();
      repos.accounts.get.mockResolvedValue(saved);
      await expect(service.replaceCredential('a', 'oauthPkce', oauth(), snapshot)).rejects.toThrow(
        'Unsupported account',
      );
      expect(creds.save).not.toHaveBeenCalled();
    },
  );

  it.each([
    [null, oauth()],
    [{ type: 'apiKey', key: 'legacy' }, oauth()],
    [oauth(), oauth('new')],
    [oauth('old'), oauth()],
    [oauth('same'), oauth('same')],
  ] as [Credential | null, Credential][])(
    'accepts compatible or unverifiable identity transitions: %p -> %p',
    async (before, after) => {
      const { service, creds, repos } = setup(before);
      await service.replaceCredential('a', 'oauthPkce', after, snapshot);
      expect(creds.save).toHaveBeenCalledWith('a', after);
      expect(repos.health.recordSuccess).toHaveBeenCalledWith('a', expect.any(Number));
    },
  );

  it('refuses an explicitly different upstream identity', async () => {
    const { service, creds } = setup(oauth('old'));
    await expect(
      service.replaceCredential('a', 'oauthPkce', oauth('other'), snapshot),
    ).rejects.toThrow('does not match');
    expect(creds.save).not.toHaveBeenCalled();
  });

  it.each([null, oauth('same')])(
    'rolls back credentials and auth metadata if changing the auth method fails: %p',
    async (before) => {
      const { service, creds, repos } = setup(before);
      repos.accounts.setAuthMethod.mockRejectedValueOnce(new Error('write failed'));
      await expect(
        service.replaceCredential('a', 'oauthPkce', oauth('same'), snapshot),
      ).rejects.toThrow('write failed');
      if (before) expect(creds.save).toHaveBeenLastCalledWith('a', before);
      else expect(creds.remove).toHaveBeenCalledWith('a');
      expect(repos.accounts.setAuthMethod).toHaveBeenLastCalledWith('a', 'oauthPkce');
      expect(repos.snapshots.save).not.toHaveBeenCalled();
    },
  );

  it('retains the committed credential when only the optional usage cache fails', async () => {
    const { service, creds, repos } = setup();
    repos.snapshots.save.mockRejectedValue(new Error('cache full'));
    await expect(
      service.replaceCredential('a', 'oauthPkce', oauth(), snapshot),
    ).resolves.toBeUndefined();
    expect(creds.save).toHaveBeenCalledTimes(1);
    expect(creds.remove).not.toHaveBeenCalled();
  });

  it.each([null, oauth('same')])(
    'restores the previous state after an update write fails: %p',
    async (before) => {
      const { service, creds, repos } = setup(before);
      creds.save.mockRejectedValueOnce(new Error('keychain failed'));
      await expect(service.updateCredential('a', oauth('same'))).rejects.toThrow('keychain failed');
      if (before) expect(creds.save).toHaveBeenLastCalledWith('a', before);
      else expect(creds.remove).toHaveBeenCalledWith('a');
      expect(repos.accounts.updateAuth).toHaveBeenLastCalledWith('a', 'oauthPkce', undefined);
    },
  );
});
