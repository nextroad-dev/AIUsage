import { DEMOS, mockFetch, syncMockAccounts } from '@/dev/mock-data';

describe('demo data lifecycle', () => {
  const originalFlag = process.env.EXPO_PUBLIC_MOCK_DATA;
  const originalDev = __DEV__;

  afterEach(() => {
    process.env.EXPO_PUBLIC_MOCK_DATA = originalFlag;
    Object.assign(globalThis, { __DEV__: originalDev });
    jest.useRealTimers();
    jest.resetModules();
  });

  it('removes only demos in development when the switch is disabled and tolerates removal failures', async () => {
    process.env.EXPO_PUBLIC_MOCK_DATA = '0';
    const module = jest.requireActual<typeof import('@/dev/mock-data')>('@/dev/mock-data');
    const remove = jest.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined);
    const accounts = { remove, add: jest.fn() };
    await module.syncMockAccounts(
      accounts as never,
      {
        accounts: {
          list: async () => [{ id: 'real' }, { id: 'mock-one' }, { id: 'mock-two' }],
        },
      } as never,
    );
    expect(remove.mock.calls).toEqual([['mock-one'], ['mock-two']]);
    expect(accounts.add).not.toHaveBeenCalled();
  });

  it('adds missing demos, retains existing ones, and tolerates an individual write failure', async () => {
    process.env.EXPO_PUBLIC_MOCK_DATA = '1';
    const module = jest.requireActual<typeof import('@/dev/mock-data')>('@/dev/mock-data');
    const add = jest.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined);
    await module.syncMockAccounts(
      { add } as never,
      { accounts: { list: async () => [DEMOS[0].account] } } as never,
    );
    expect(add).toHaveBeenCalledTimes(DEMOS.length - 1);
    expect(add).not.toHaveBeenCalledWith(DEMOS[0].account, DEMOS[0].cred);
  });

  it('does not touch release accounts and never fails startup when reading the database fails', async () => {
    Object.assign(globalThis, { __DEV__: false });
    process.env.EXPO_PUBLIC_MOCK_DATA = '1';
    const module = jest.requireActual<typeof import('@/dev/mock-data')>('@/dev/mock-data');
    const remove = jest.fn();
    const add = jest.fn();
    expect(module.MOCK_DATA).toBe(false);
    await module.syncMockAccounts(
      { remove, add } as never,
      { accounts: { list: async () => [{ id: 'mock-one' }] } } as never,
    );
    expect(remove).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    await expect(
      syncMockAccounts(
        {} as never,
        {
          accounts: {
            list: async () => {
              throw new Error('unavailable');
            },
          },
        } as never,
      ),
    ).resolves.toBeUndefined();
  });

  it('supports URL and Request inputs and returns a local not-found response for unknown demo endpoints', async () => {
    jest.useFakeTimers();
    const real = jest.fn().mockResolvedValue(new Response('real'));
    const net = mockFetch(real);
    await expect(net(new URL('https://real.test/resource'))).resolves.toBeInstanceOf(Response);
    await expect(net(new Request('https://real.test/other'))).resolves.toBeInstanceOf(Response);
    const missing = net('https://mock.test/missing', {
      headers: { Authorization: 'Bearer mock-unknown' },
    });
    await jest.runAllTimersAsync();
    expect((await missing).status).toBe(404);
    expect(await (await missing).text()).toBe('');
    expect(real).toHaveBeenCalledTimes(2);
  });

  it('resets the used-up demo and rolls elapsed quota cycles into the future', async () => {
    jest.useFakeTimers();
    const net = mockFetch(jest.fn());
    jest.advanceTimersByTime(8 * 24 * 60 * 60 * 1000);
    for (const token of ['mock-codex-full', 'mock-codex-busy']) {
      const pending = net('https://chatgpt.com/backend-api/wham/usage', {
        headers: { Authorization: 'Bearer ' + token },
      });
      await jest.runAllTimersAsync();
      const value = await (await pending).json();
      expect(value.rate_limit.secondary_window.reset_at * 1000).toBeGreaterThan(
        Date.now() - 7 * 24 * 60 * 60 * 1000,
      );
      if (token.endsWith('full')) expect(value.rate_limit.secondary_window.used_percent).toBe(0);
    }
  });
});
