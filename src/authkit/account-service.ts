import { withAccountLock } from '@/authkit/account-lock';
import type { CredentialStore } from '@/authkit/secure';
import type { AuthMethod, Credential, UsageSnapshot } from '@/core/types';
import type { Account, Repos } from '@/db/repos';
import { supportsCredential } from '@/providers/registry';

/** Account lifecycle that spans the database (metadata, history) and the keychain (secrets). */
export class AccountService {
  constructor(
    private repos: Repos,
    private creds: CredentialStore,
  ) {}

  /** Credential first, so a failure never leaves an account row without its secret. An existing account is never overwritten. */
  async add(account: Omit<Account, 'sortOrder'>, cred?: Credential): Promise<void> {
    await withAccountLock(account.id, async () => {
      if (await this.repos.accounts.get(account.id))
        throw new Error(`account ${account.id} already exists`);
      if (account.manual || !supportsCredential(account.providerId, account.authMethod, cred))
        throw new Error('Only supported OAuth or API-key accounts can be added.');
      if (cred) await this.creds.save(account.id, cred);
      try {
        await this.repos.accounts.create(account);
      } catch (e) {
        if (cred) await this.creds.remove(account.id);
        throw e;
      }
    });
  }

  async replaceCredential(
    accountId: string,
    method: AuthMethod,
    credential: Credential,
    snapshot: UsageSnapshot,
  ): Promise<void> {
    await withAccountLock(accountId, async () => {
      const account = await this.repos.accounts.get(accountId);
      if (
        !account ||
        account.manual ||
        !supportsCredential(account.providerId, method, credential)
      ) {
        throw new Error('Unsupported account or credential.');
      }
      const previous = await this.creds.load(accountId);
      if (
        previous?.type === 'oauth' &&
        credential.type === 'oauth' &&
        previous.accountId &&
        credential.accountId &&
        previous.accountId !== credential.accountId
      ) {
        throw new Error('The signed-in account does not match.');
      }
      try {
        await this.creds.save(accountId, credential);
        await this.repos.accounts.setAuthMethod(accountId, method);
      } catch (error) {
        if (previous) await this.creds.save(accountId, previous);
        else await this.creds.remove(accountId);
        await this.repos.accounts.setAuthMethod(accountId, account.authMethod);
        throw error;
      }
      // The credentials and account metadata are committed. A cache write can be retried by refresh.
      try {
        await this.repos.snapshots.save({ ...snapshot, accountId });
        await this.repos.health.recordSuccess(accountId, Date.now());
      } catch {
        // A later refresh will update the cached usage and health.
      }
    });
  }

  /**
   * Replace an automatic account's credential in place, keeping its id, label, order, history,
   * prices and alert overrides. Only a supported credential replaces the stored one. Pass
   * `clearHistory` when the new credential's upstream identity cannot be verified.
   */
  async updateCredential(
    accountId: string,
    cred: Credential,
    opts?: { authMethod?: AuthMethod; region?: string; clearHistory?: boolean },
  ): Promise<void> {
    await withAccountLock(accountId, async () => {
      const account = await this.repos.accounts.get(accountId);
      if (!account) throw new Error(`account ${accountId} does not exist`);
      if (
        account.manual ||
        account.authMethod === 'manual' ||
        account.authMethod === 'webviewSession'
      )
        throw new Error('Only supported OAuth or API-key accounts can be updated.');
      const authMethod = opts?.authMethod ?? account.authMethod;
      const region = opts?.region !== undefined ? opts.region : account.region;
      if (!supportsCredential(account.providerId, authMethod, cred))
        throw new Error('Only supported OAuth or API-key credentials can be saved.');
      const previous = await this.creds.load(accountId);
      if (
        previous?.type === 'oauth' &&
        cred.type === 'oauth' &&
        previous.accountId &&
        cred.accountId &&
        previous.accountId !== cred.accountId
      ) {
        throw new Error('The signed-in account does not match.');
      }
      try {
        await this.creds.save(accountId, cred);
        if (authMethod !== account.authMethod || region !== account.region)
          await this.repos.accounts.updateAuth(accountId, authMethod, region);
      } catch (error) {
        if (previous) await this.creds.save(accountId, previous);
        else await this.creds.remove(accountId);
        await this.repos.accounts.updateAuth(accountId, account.authMethod, account.region);
        throw error;
      }
      if (opts?.clearHistory === true) await this.repos.accounts.clearHistory(accountId);
    });
  }

  /** API relays only: the saved relay address, never the key. */
  async getRelayBaseUrl(accountId: string): Promise<string | undefined> {
    return (await this.getRelayInfo(accountId)).baseUrl;
  }

  /** API relays only: non-secret connection metadata, never the key. */
  async getRelayInfo(accountId: string): Promise<{ baseUrl?: string; userId?: string }> {
    const cred = await this.creds.load(accountId);
    if (cred?.type !== 'apiKey') return {};
    const info: { baseUrl?: string; userId?: string } = {};
    if (cred.baseUrl) info.baseUrl = cred.baseUrl;
    if (cred.userId) info.userId = cred.userId;
    return info;
  }

  /** "Sign out and delete credentials": removes secrets and all stored data for the account. */
  async remove(accountId: string): Promise<void> {
    await withAccountLock(accountId, async () => {
      await this.creds.remove(accountId);
      await this.repos.accounts.remove(accountId);
    });
  }

  /**
   * Wipe everything (settings > clear data). One account that cannot be removed does not stop the
   * others; it stays listed and the call rejects, so the user can retry.
   */
  async removeAll(): Promise<void> {
    let failed = 0;
    for (const a of await this.repos.accounts.list()) {
      try {
        await this.remove(a.id);
      } catch {
        failed++;
      }
    }
    if (failed > 0) throw new Error(`${failed} account(s) could not be removed`);
  }
}
