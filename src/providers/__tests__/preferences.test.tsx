import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { DEFAULT_ACCENT } from '@/constants/theme';
import { getServices } from '@/data/services';
import { PreferencesProvider, usePreferences } from '@/providers/preferences';

jest.mock('@/data/services', () => ({ getServices: jest.fn() }));

const services = jest.mocked(getServices);
const getJson = jest.fn();
const setJson = jest.fn();
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

beforeEach(() => {
  jest.clearAllMocks();
  services.mockResolvedValue({
    repos: { settings: { getJson, setJson } },
  } as never);
  getJson.mockImplementation(async (_key, fallback) => fallback);
  setJson.mockResolvedValue(undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('preferences persistence', () => {
  it('provides safe defaults without a provider, including every optional setter', async () => {
    const { result } = await renderHook(usePreferences);
    expect(result.current).toMatchObject({
      meterDisplay: 'used',
      localeSetting: 'system',
      themeSetting: 'system',
      accentSetting: DEFAULT_ACCENT,
      sponsorDismissed: false,
      biometricLock: false,
      biometricLoaded: false,
    });
    await act(() => {
      result.current.setMeterDisplay('remaining');
      result.current.setLocaleSetting('zh');
      result.current.setThemeSetting('dark');
      result.current.setAccentSetting(DEFAULT_ACCENT);
      result.current.setSponsorDismissed(true);
      result.current.setBiometricLock(true);
    });
    expect(result.current.meterDisplay).toBe('used');
    expect(services).not.toHaveBeenCalled();
  });

  it('loads and persists each preference independently', async () => {
    const stored: Record<string, unknown> = {
      'locale-setting': 'en',
      'appearance-setting': 'dark',
      'accent-setting': DEFAULT_ACCENT,
      'sponsor-card-dismissed': true,
      'meter-display': 'remaining',
      'biometric-lock': true,
    };
    getJson.mockImplementation(async (key, fallback) => stored[key] ?? fallback);
    const { result } = await renderHook(usePreferences, {
      wrapper: PreferencesProvider,
    });
    await waitFor(() => expect(result.current.biometricLoaded).toBe(true));
    expect(result.current).toMatchObject({
      meterDisplay: 'remaining',
      localeSetting: 'en',
      themeSetting: 'dark',
      sponsorDismissed: true,
      biometricLock: true,
    });
    await act(() => {
      result.current.setMeterDisplay('used');
      result.current.setLocaleSetting('zh');
      result.current.setThemeSetting('light');
      result.current.setAccentSetting(DEFAULT_ACCENT);
      result.current.setSponsorDismissed(false);
      result.current.setBiometricLock(false);
    });
    await waitFor(() => expect(setJson).toHaveBeenCalledTimes(6));
    expect(setJson.mock.calls).toEqual(
      expect.arrayContaining([
        ['meter-display', 'used'],
        ['locale-setting', 'zh'],
        ['appearance-setting', 'light'],
        ['accent-setting', DEFAULT_ACCENT],
        ['sponsor-card-dismissed', false],
        ['biometric-lock', false],
      ]),
    );
    expect(result.current).toMatchObject({
      meterDisplay: 'used',
      localeSetting: 'zh',
      themeSetting: 'light',
      sponsorDismissed: false,
      biometricLock: false,
    });
  });

  it('falls back from invalid stored accents and retains usable defaults when storage is unavailable', async () => {
    getJson.mockImplementation(async (key, fallback) =>
      key === 'accent-setting' ? 'removed-colour' : key === 'meter-display' ? 'invalid' : fallback,
    );
    const first = await renderHook(usePreferences, {
      wrapper: PreferencesProvider,
    });
    await waitFor(() => expect(first.result.current.biometricLoaded).toBe(true));
    expect(first.result.current).toMatchObject({
      accentSetting: DEFAULT_ACCENT,
      meterDisplay: 'used',
      sponsorDismissed: false,
      biometricLock: false,
    });
    await first.unmount();
    services.mockRejectedValue(new Error('database unavailable'));
    const second = await renderHook(usePreferences, {
      wrapper: PreferencesProvider,
    });
    await waitFor(() => expect(second.result.current.biometricLoaded).toBe(true));
    await act(() => {
      second.result.current.setMeterDisplay('remaining');
      second.result.current.setLocaleSetting('en');
      second.result.current.setThemeSetting('dark');
      second.result.current.setAccentSetting(DEFAULT_ACCENT);
      second.result.current.setSponsorDismissed(true);
      second.result.current.setBiometricLock(true);
    });
    await act(async () => {});
    expect(second.result.current).toMatchObject({
      meterDisplay: 'remaining',
      themeSetting: 'dark',
      sponsorDismissed: true,
      biometricLock: true,
    });
  });

  it.each([false, true])(
    'ignores a pending storage result after unmount (failure: %s)',
    async (failure) => {
      const pending = deferred<Awaited<ReturnType<typeof getServices>>>();
      services.mockReturnValue(pending.promise);
      const { unmount } = await renderHook(usePreferences, {
        wrapper: PreferencesProvider,
      });
      await unmount();
      await act(async () => {
        if (failure) pending.reject(new Error('database failed'));
        else
          pending.resolve({
            repos: { settings: { getJson, setJson } },
          } as never);
      });
      expect(setJson).not.toHaveBeenCalled();
    },
  );

  it('refreshes system language only when active and removes its listener when explicitly configured', async () => {
    let listener!: (state: AppStateStatus) => void;
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
      listener = fn;
      return { remove };
    });
    const { result, unmount } = await renderHook(usePreferences, {
      wrapper: PreferencesProvider,
    });
    await waitFor(() => expect(result.current.biometricLoaded).toBe(true));
    await act(() => {
      listener('background');
      listener('active');
    });
    expect(result.current.localeSetting).toBe('system');
    await act(() => result.current.setLocaleSetting('en'));
    expect(remove).toHaveBeenCalledTimes(1);
    await unmount();
  });
});
