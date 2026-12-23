import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import type { ReactNode } from 'react';
import { AppState, Linking, type AppStateStatus } from 'react-native';

import type { Biometric } from '@/authkit/biometric';
import { AppLifecycle } from '@/components/app-lifecycle';
import { reconcileAlertSchedules } from '@/data/alert-schedules';
import { BiometricLockOverlay } from '@/ui/biometric-lock';

const mockRouter = { push: jest.fn() };
const mockRefreshAll = jest.fn();
const mockSettingsGetJson = jest.fn(async () => null);
const mockServices = {
  repos: { settings: { getJson: mockSettingsGetJson } },
  cycleDeps: {},
};

const basePreferences = {
  localeSetting: 'system' as const,
  themeSetting: 'system' as const,
  accentSetting: 'blue' as const,
  sponsorDismissed: false,
  biometricLock: false,
  biometricLoaded: true,
  setLocaleSetting: jest.fn(),
  setThemeSetting: jest.fn(),
  setAccentSetting: jest.fn(),
  setSponsorDismissed: jest.fn(),
  setBiometricLock: jest.fn(),
};
let mockPreferences = { ...basePreferences };

jest.mock('@/providers/preferences', () => ({
  PreferencesProvider: ({ children }: { children: ReactNode }) => children,
  usePreferences: () => mockPreferences,
}));
jest.mock('@/data/hooks', () => ({
  keys: { views: ['views'] },
  useServices: () => ({ data: mockServices }),
  useRefreshAll: () => ({ mutate: mockRefreshAll }),
}));
jest.mock('@/data/alert-schedules', () => ({
  reconcileAlertSchedules: jest.fn(async () => ({ sent: 0 })),
}));
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
}));
jest.mock('expo-notifications', () => ({
  useLastNotificationResponse: () => undefined,
}));
jest.mock('@/alerts/expo-notifier', () => ({
  configureNotificationHandler: jest.fn(),
}));
jest.mock('@/refresh/background', () => ({
  syncBackgroundRegistration: jest.fn(async () => 'active'),
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));

const hasHardware = LocalAuthentication.hasHardwareAsync as jest.Mock;
const isEnrolled = LocalAuthentication.isEnrolledAsync as jest.Mock;
const authenticate = LocalAuthentication.authenticateAsync as jest.Mock;
const mockReconcileAlertSchedules = reconcileAlertSchedules as jest.Mock;

async function renderLifecycle() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const view = await render(<AppLifecycle />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { view, queryClient };
}

function fakeBiometric(available = true, result = true) {
  return {
    isAvailable: jest.fn(async () => available),
    authenticate: jest.fn(async () => result),
  } satisfies Biometric;
}

function watchAppState() {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, callback) => {
    const handler = callback as (state: AppStateStatus) => void;
    listeners.push(handler);
    return {
      remove: () => {
        const index = listeners.indexOf(handler);
        if (index >= 0) listeners.splice(index, 1);
      },
    };
  });
  const emit = async (state: AppStateStatus) => {
    await act(async () => {
      for (const handler of [...listeners]) handler(state);
    });
  };
  return { emit };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefreshAll.mockReset();
  mockPreferences = { ...basePreferences };
  hasHardware.mockResolvedValue(true);
  isEnrolled.mockResolvedValue(true);
  authenticate.mockResolvedValue({ success: false });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('BiometricLockOverlay', () => {
  it('prompts once when locked and unlocks on success', async () => {
    const biometric = fakeBiometric(true, true);
    const onUnlock = jest.fn();
    const onAuthenticatingChange = jest.fn();
    await render(
      <BiometricLockOverlay
        locked
        onUnlock={onUnlock}
        biometric={biometric}
        onAuthenticatingChange={onAuthenticatingChange}
      />,
    );

    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    expect(biometric.isAvailable).toHaveBeenCalledTimes(1);
    expect(biometric.authenticate).toHaveBeenCalledWith('Unlock AI Usage');
    expect(onAuthenticatingChange.mock.calls).toEqual([[true], [false]]);
    expect(biometric.authenticate).toHaveBeenCalledTimes(1);
    expect(screen.getByText('AI Usage')).toBeTruthy();
  });

  it('stays locked with a hint on failure and retries when Unlock is pressed', async () => {
    const biometric = fakeBiometric();
    biometric.authenticate.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onUnlock = jest.fn();
    await render(<BiometricLockOverlay locked onUnlock={onUnlock} biometric={biometric} />);

    await waitFor(() => expect(screen.getByText('Authentication failed. Try again.')).toBeTruthy());
    expect(onUnlock).not.toHaveBeenCalled();
    expect(biometric.authenticate).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByText('Unlock'));
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    expect(biometric.authenticate).toHaveBeenCalledTimes(2);
  });

  it('unlocks immediately when biometrics are no longer available', async () => {
    const biometric = fakeBiometric(false, false);
    const onUnlock = jest.fn();
    const onAuthenticatingChange = jest.fn();
    await render(
      <BiometricLockOverlay
        locked
        onUnlock={onUnlock}
        biometric={biometric}
        onAuthenticatingChange={onAuthenticatingChange}
      />,
    );

    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    expect(biometric.isAvailable).toHaveBeenCalledTimes(1);
    expect(biometric.authenticate).not.toHaveBeenCalled();
    expect(onAuthenticatingChange).not.toHaveBeenCalled();
  });
});

describe('AppLifecycle biometric lock', () => {
  it('relocks after more than 30 seconds in the background, not after inactive or a short absence', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { emit } = watchAppState();
    const { view } = await renderLifecycle();

    // The lock is enabled from Settings after mount, so the cold-start check already passed.
    mockPreferences = { ...mockPreferences, biometricLock: true };
    await view.rerender(<AppLifecycle />);
    expect(screen.queryByText('Unlock')).toBeNull();

    // Face ID / Touch ID sheets and Control Center only make the app inactive.
    await emit('inactive');
    await emit('active');
    expect(screen.queryByText('Unlock')).toBeNull();
    expect(authenticate).not.toHaveBeenCalled();

    // A short background visit stays inside the 30-second grace period.
    await emit('background');
    now += 10_000;
    await emit('active');
    expect(screen.queryByText('Unlock')).toBeNull();
    expect(authenticate).not.toHaveBeenCalled();

    // Returning after the grace period locks the app and prompts for biometrics.
    await emit('background');
    now += 31_000;
    await emit('active');
    await waitFor(() => expect(authenticate).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Unlock')).toBeTruthy();
    await view.unmount();
  });

  it('locks on cold start once the stored preference loads and releases when disabled', async () => {
    watchAppState();
    mockPreferences = { ...mockPreferences, biometricLock: true, biometricLoaded: false };
    const { view } = await renderLifecycle();
    expect(authenticate).not.toHaveBeenCalled();
    expect(screen.queryByText('Unlock')).toBeNull();

    mockPreferences = { ...mockPreferences, biometricLoaded: true };
    await view.rerender(<AppLifecycle />);
    await waitFor(() => expect(authenticate).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Unlock')).toBeTruthy();

    mockPreferences = { ...mockPreferences, biometricLock: false };
    await view.rerender(<AppLifecycle />);
    expect(screen.queryByText('Unlock')).toBeNull();
    await view.unmount();
  });
});

describe('AppLifecycle widget refresh deep link', () => {
  it('forces one refresh for the initial usage://?refresh=1 URL', async () => {
    watchAppState();
    const initial = jest.spyOn(Linking, 'getInitialURL').mockResolvedValue('usage://?refresh=1');
    jest.spyOn(Linking, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);

    await renderLifecycle();
    await waitFor(() => expect(mockRefreshAll).toHaveBeenCalledWith({ force: true }));
    expect(initial).toHaveBeenCalledTimes(1);
    expect(mockRefreshAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes on incoming refresh URLs and ignores malformed or unrelated links', async () => {
    watchAppState();
    let urlHandler: ((event: { url: string }) => void) | undefined;
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    jest.spyOn(Linking, 'addEventListener').mockImplementation((_event, handler) => {
      urlHandler = handler as (event: { url: string }) => void;
      return { remove: jest.fn() } as never;
    });

    const { view } = await renderLifecycle();
    await act(async () => {
      urlHandler?.({ url: 'usage://?refresh=0' });
      urlHandler?.({ url: 'not a url' });
      urlHandler?.({ url: 'usage://account/1?refresh=1' });
    });
    await waitFor(() => expect(mockRefreshAll).toHaveBeenCalledTimes(1));
    expect(mockRefreshAll).toHaveBeenCalledWith({ force: true });
    await view.unmount();
  });
});

describe('AppLifecycle foreground local reconciliation', () => {
  it('reconciles schedules and invalidates permission immediately while the network refresh stays pending', async () => {
    const { emit } = watchAppState();
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    jest.spyOn(Linking, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
    let finishRefresh!: () => void;
    let refreshFinished = false;
    const refresh = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    }).then(() => {
      refreshFinished = true;
    });
    mockRefreshAll.mockReturnValue(refresh);

    const { view, queryClient } = await renderLifecycle();
    try {
      // Initial local setup also reconciles schedules; assert foreground work separately.
      await waitFor(() =>
        expect(mockReconcileAlertSchedules).toHaveBeenCalledWith(mockServices.cycleDeps),
      );
      mockReconcileAlertSchedules.mockClear();
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      queryClient.setQueryData(['notifPermission'], 'denied');
      queryClient.setQueryData(['unrelated'], 'unchanged');

      await emit('background');
      await emit('inactive');
      expect(mockRefreshAll).not.toHaveBeenCalled();
      expect(mockReconcileAlertSchedules).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();

      await emit('active');
      expect(mockRefreshAll).toHaveBeenCalledTimes(1);
      expect(mockRefreshAll).toHaveBeenCalledWith({});
      expect(refreshFinished).toBe(false);
      expect(mockReconcileAlertSchedules).toHaveBeenCalledTimes(1);
      expect(mockReconcileAlertSchedules).toHaveBeenCalledWith(mockServices.cycleDeps);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifPermission'] });
      expect(queryClient.getQueryState(['notifPermission'])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['unrelated'])?.isInvalidated).toBe(false);
    } finally {
      finishRefresh();
      await refresh;
      await view.unmount();
      queryClient.clear();
    }
  });
});
