import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import type { Notifier } from '@/alerts/dispatch';
import type { AlertEvent } from '@/alerts/evaluate';
import { reconcileAlertSchedules } from '@/data/alert-schedules';
import { useAccountActions, useAlertOverrides, useAlertSettings, useServices } from '@/data/hooks';
import type { Services } from '@/data/services';
import { migrate } from '@/db/migrations';
import { createRepos } from '@/db/repos';
import { runRefreshCycle } from '@/refresh/coordinator';
import { NOW } from '@/test-utils/fetch';
import { memoryDriver } from '@/test-utils/sqlite';

let mockServices: Services;
jest.mock('@/data/services', () => ({ getServices: async () => mockServices }));
jest.mock('@/authkit/expo-cookies', () => ({
  webKitCookies: { clear: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('@/alerts/expo-notifier', () => ({
  getPermission: async () => 'granted',
  requestPermission: async () => 'granted',
}));
jest.mock('@/refresh/background', () => ({ syncBackgroundRegistration: jest.fn() }));
jest.mock('@/refresh/coordinator', () => ({
  runRefreshCycle: jest.fn(),
  runAccountRefreshCycle: jest.fn(),
}));
jest.mock('@/widgets/sync', () => ({ syncWidget: jest.fn().mockResolvedValue(undefined) }));

async function setup() {
  const db = memoryDriver();
  await migrate(db);
  const repos = createRepos(db);
  await repos.accounts.create({
    id: 'a',
    providerId: 'codex',
    label: 'Work',
    authMethod: 'oauthPkce',
    createdAt: 1,
  });
  await repos.snapshots.save({
    providerId: 'codex',
    accountId: 'a',
    fetchedAt: NOW.toISOString(),
    status: { type: 'ok' },
    meters: [
      {
        id: 'session',
        label: '5-hour window',
        scope: { type: 'overall' },
        kind: { type: 'percent', used: 100 },
        resetsAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
      },
    ],
  });
  const pending = new Map<string, AlertEvent>();
  const notifier: Notifier = {
    permission: async () => 'granted',
    scheduled: async () => [...pending.keys()],
    cancel: async (id) => {
      pending.delete(id);
    },
    send: async (event) => {
      pending.set(event.ruleId, event);
    },
  };
  mockServices = {
    repos,
    cycleDeps: { repos, notifier, now: () => NOW },
    accounts: { remove: (id: string) => repos.accounts.remove(id) },
  } as unknown as Services;
  await reconcileAlertSchedules(mockServices.cycleDeps);
  expect(pending.size).toBe(1);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = await renderHook(
    () => ({
      services: useServices(),
      actions: useAccountActions(),
      settings: useAlertSettings(),
      overrides: useAlertOverrides('a'),
    }),
    { wrapper },
  );
  await waitFor(() => expect(hook.result.current.settings.loaded).toBe(true));
  return { ...hook, pending };
}

describe('schedule changes from settings and account actions', () => {
  beforeEach(() => jest.clearAllMocks());

  it('turning off all alerts withdraws a pending reset without refreshing', async () => {
    const s = await setup();
    await act(() => {
      s.result.current.settings.update({ enabled: false });
    });
    await waitFor(() => expect(s.pending.size).toBe(0));
    expect(runRefreshCycle).not.toHaveBeenCalled();
  });

  it.each(['paused', 'removed'] as const)(
    '%s accounts immediately lose their pending reset',
    async (action) => {
      const s = await setup();
      await act(async () => {
        if (action === 'paused') await s.result.current.actions.setPaused('a', true);
        else await s.result.current.actions.remove('a');
      });
      expect(s.pending.size).toBe(0);
      expect(runRefreshCycle).not.toHaveBeenCalled();
    },
  );

  it('turning off a meter withdraws its pending reset without refreshing', async () => {
    const s = await setup();
    const meter = (await mockServices.repos.snapshots.latest('a', 'codex'))!.meters[0];
    await act(() => {
      s.result.current.overrides.set({ meter, choice: 'off' });
    });
    await waitFor(() => expect(s.pending.size).toBe(0));
    expect(runRefreshCycle).not.toHaveBeenCalled();
  });

  it('reconciles partial bulk removal and preserves the original failure', async () => {
    const s = await setup();
    await mockServices.repos.accounts.create({
      id: 'b',
      providerId: 'codex',
      label: 'Personal',
      authMethod: 'oauthPkce',
      createdAt: 2,
    });
    const snapshot = (await mockServices.repos.snapshots.latest('a', 'codex'))!;
    await mockServices.repos.snapshots.save({ ...snapshot, accountId: 'b' });
    await reconcileAlertSchedules(mockServices.cycleDeps);
    expect(s.pending.size).toBe(2);
    const failure = new Error('could not remove the second credential');
    mockServices.accounts.removeAll = async () => {
      await mockServices.repos.accounts.remove('a');
      throw failure;
    };
    await act(async () => {
      await expect(s.result.current.actions.removeAll()).rejects.toBe(failure);
    });
    expect([...s.pending.keys()]).toEqual(['b|session|window-reset']);
    expect(runRefreshCycle).not.toHaveBeenCalled();
  });

  it('withdraws a removed account even if its extra settings cleanup fails', async () => {
    const s = await setup();
    const failure = new Error('price cleanup failed');
    jest.spyOn(mockServices.repos.settings, 'setJson').mockRejectedValueOnce(failure);
    await act(async () => {
      await expect(s.result.current.actions.remove('a')).rejects.toBe(failure);
    });
    expect(s.pending.size).toBe(0);
    expect(runRefreshCycle).not.toHaveBeenCalled();
  });
});
