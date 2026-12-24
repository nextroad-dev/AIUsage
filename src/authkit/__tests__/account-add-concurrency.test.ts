import { withAccountLock } from '@/authkit/account-lock';
import { AccountService } from '@/authkit/account-service';
import { CredentialStore, memoryKv } from '@/authkit/secure';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { memoryDriver } from '@/test-utils/sqlite';

const account = {
  id: 'concurrent-add',
  providerId: 'openrouter',
  label: 'Original',
  authMethod: 'apiKey' as const,
  createdAt: 1,
};
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  const creds = new CredentialStore(memoryKv());
  return { repos, creds, service: new AccountService(repos, creds) };
}

describe('serialized account creation', () => {
  it('permits one concurrent addition per id and never overwrites or removes the winning credential', async () => {
    const { repos, creds, service } = await setup();
    const entered = gate();
    const paused = gate();
    const save = creds.save.bind(creds);
    const writes = jest.spyOn(creds, 'save').mockImplementationOnce(async (...args) => {
      await save(...args);
      entered.release();
      await paused.promise;
    });
    const removes = jest.spyOn(creds, 'remove');
    const reads = jest.spyOn(repos.accounts, 'get');
    const first = service.add(account, { type: 'apiKey', key: 'winner' });
    await entered.promise;
    const second = service.add(
      { ...account, label: 'Duplicate' },
      { type: 'apiKey', key: 'loser' },
    );
    const settled = Promise.allSettled([first, second]);
    await Promise.resolve();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await creds.load(account.id)).toEqual({ type: 'apiKey', key: 'winner' });
    paused.release();
    const results = await settled;
    expect(results[0]).toEqual({ status: 'fulfilled', value: undefined });
    expect(results[1]).toMatchObject({ status: 'rejected', reason: expect.any(Error) });
    if (results[1].status === 'rejected')
      expect(results[1].reason.message).toContain('already exists');
    expect(await repos.accounts.get(account.id)).toMatchObject({ label: 'Original' });
    expect(await creds.load(account.id)).toEqual({ type: 'apiKey', key: 'winner' });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(removes).not.toHaveBeenCalled();
  });

  it('finishes a failed addition rollback before the next addition saves its credential', async () => {
    const { repos, creds, service } = await setup();
    const entered = gate();
    const paused = gate();
    const error = new Error('injected account insert failure');
    jest.spyOn(repos.accounts, 'create').mockImplementationOnce(async () => {
      entered.release();
      await paused.promise;
      throw error;
    });
    const removes = jest.spyOn(creds, 'remove');
    const first = service.add(account, { type: 'apiKey', key: 'rolled-back' });
    await entered.promise;
    const second = service.add(account, { type: 'apiKey', key: 'survivor' });
    const settled = Promise.allSettled([first, second]);
    await Promise.resolve();
    expect(await creds.load(account.id)).toEqual({ type: 'apiKey', key: 'rolled-back' });
    paused.release();
    expect(await settled).toEqual([
      { status: 'rejected', reason: error },
      { status: 'fulfilled', value: undefined },
    ]);
    expect(removes).toHaveBeenCalledTimes(1);
    expect(await repos.accounts.get(account.id)).toMatchObject(account);
    expect(await creds.load(account.id)).toEqual({ type: 'apiKey', key: 'survivor' });
  });

  it('waits behind an existing same-id lock before reading or writing either store', async () => {
    const { repos, creds, service } = await setup();
    const entered = gate();
    const paused = gate();
    const holding = withAccountLock(account.id, async () => {
      entered.release();
      await paused.promise;
    });
    await entered.promise;
    const reads = jest.spyOn(repos.accounts, 'get');
    const writes = jest.spyOn(creds, 'save');
    const adding = service.add(account, { type: 'apiKey', key: 'after-lock' });
    await Promise.resolve();
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    paused.release();
    await holding;
    await adding;
    expect(await repos.accounts.get(account.id)).toMatchObject(account);
    expect(await creds.load(account.id)).toEqual({ type: 'apiKey', key: 'after-lock' });
  });
});
