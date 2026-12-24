import { openExpoDriver } from '@/db/expo-driver';
import { migrate } from '@/db/migrations';

jest.mock('@/db/expo-driver', () => ({ openExpoDriver: jest.fn() }));
jest.mock('@/db/migrations', () => ({ migrate: jest.fn() }));

it.each(['open', 'migrate'])(
  'retries repository initialization after a failed %s',
  async (stage) => {
    const db = {};
    const failure = new Error('database temporarily unavailable');
    jest.mocked(openExpoDriver).mockResolvedValue(db as never);
    if (stage === 'open') jest.mocked(openExpoDriver).mockRejectedValueOnce(failure);
    else jest.mocked(migrate).mockRejectedValueOnce(failure);

    await jest.isolateModulesAsync(async () => {
      const { getRepos } = jest.requireActual<typeof import('@/db')>('@/db');
      const first = getRepos();
      expect(getRepos()).toBe(first);
      await expect(first).rejects.toBe(failure);

      const retry = getRepos();
      expect(retry).not.toBe(first);
      expect(getRepos()).toBe(retry);
      const repos = await retry;
      expect(await getRepos()).toBe(repos);
      expect(repos).toHaveProperty('accounts');
    });
  },
);
