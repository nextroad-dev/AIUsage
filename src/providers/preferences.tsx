import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { DEFAULT_ACCENT, isAccentName, type AccentName } from '@/constants/theme';
import { getServices } from '@/data/services';
import { resolveLocale, setLocale, type LocaleSetting, type ThemeSetting } from '@/i18n';

const LOCALE_KEY = 'locale-setting';
const APPEARANCE_KEY = 'appearance-setting';
const ACCENT_KEY = 'accent-setting';
const METER_DISPLAY_KEY = 'meter-display';
const SPONSOR_KEY = 'sponsor-card-dismissed';
const BIOMETRIC_LOCK_KEY = 'biometric-lock';

export type MeterDisplay = 'used' | 'remaining';

interface Preferences {
  meterDisplay: MeterDisplay;
  setMeterDisplay: (v: MeterDisplay) => void;
  localeSetting: LocaleSetting;
  themeSetting: ThemeSetting;
  accentSetting: AccentName;
  /** the sponsor card at the top of Settings was closed; About then offers the link instead */
  sponsorDismissed: boolean;
  /** require Face ID / fingerprint to reopen the app */
  biometricLock: boolean;
  /** true once the stored lock preference has been read (cold-start lock waits for this) */
  biometricLoaded: boolean;
  setLocaleSetting: (v: LocaleSetting) => void;
  setThemeSetting: (v: ThemeSetting) => void;
  setAccentSetting: (v: AccentName) => void;
  setSponsorDismissed: (v: boolean) => void;
  setBiometricLock: (v: boolean) => void;
}

const PreferencesContext = createContext<Preferences>({
  meterDisplay: 'used',
  setMeterDisplay: () => {},
  localeSetting: 'system',
  themeSetting: 'system',
  accentSetting: DEFAULT_ACCENT,
  sponsorDismissed: false,
  biometricLock: false,
  biometricLoaded: false,
  setLocaleSetting: () => {},
  setThemeSetting: () => {},
  setAccentSetting: () => {},
  setSponsorDismissed: () => {},
  setBiometricLock: () => {},
});

/**
 * Language & appearance preferences. Works without QueryClientProvider so unit
 * tests can render themed components bare (defaults = follow system).
 * Persisted in the SQLite settings repo; applied to t() on load and on change.
 */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [meterDisplay, setMeterDisplayState] = useState<MeterDisplay>('used');
  const [localeSetting, setLocaleState] = useState<LocaleSetting>('system');
  const [themeSetting, setThemeState] = useState<ThemeSetting>('system');
  const [accentSetting, setAccentState] = useState<AccentName>(DEFAULT_ACCENT);
  const [sponsorDismissed, setSponsorState] = useState(false);
  const [biometricLock, setBiometricState] = useState(false);
  const [biometricLoaded, setBiometricLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getServices()
      .then(async (s) => {
        const [l, a, c, d, display, b] = await Promise.all([
          s.repos.settings.getJson<LocaleSetting>(LOCALE_KEY, 'system'),
          s.repos.settings.getJson<ThemeSetting>(APPEARANCE_KEY, 'system'),
          s.repos.settings.getJson<unknown>(ACCENT_KEY, DEFAULT_ACCENT),
          s.repos.settings.getJson<boolean>(SPONSOR_KEY, false),
          s.repos.settings.getJson<MeterDisplay>(METER_DISPLAY_KEY, 'used'),
          s.repos.settings.getJson<boolean>(BIOMETRIC_LOCK_KEY, false),
        ]);
        if (cancelled) return;
        setMeterDisplayState(display === 'remaining' ? 'remaining' : 'used');
        setLocaleState(l);
        setThemeState(a);
        // an unknown stored value (e.g. a colour removed in a later version) falls back to the default
        setAccentState(isAccentName(c) ? c : DEFAULT_ACCENT);
        setSponsorState(d === true);
        setBiometricState(b === true);
        setBiometricLoaded(true);
        setLocale(resolveLocale(l));
      })
      .catch(() => {
        // storage unavailable: stay on system defaults, but stop waiting for the lock preference
        if (!cancelled) setBiometricLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // "Follow system": pick up a language changed in system settings when the app comes back.
  useEffect(() => {
    if (localeSetting !== 'system') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setLocale(resolveLocale('system'));
    });
    return () => sub.remove();
  }, [localeSetting]);

  const setLocaleSetting = useCallback((v: LocaleSetting) => {
    setLocaleState(v);
    setLocale(resolveLocale(v));
    getServices()
      .then((s) => s.repos.settings.setJson(LOCALE_KEY, v))
      .catch(() => {});
  }, []);

  const setThemeSetting = useCallback((v: ThemeSetting) => {
    setThemeState(v);
    getServices()
      .then((s) => s.repos.settings.setJson(APPEARANCE_KEY, v))
      .catch(() => {});
  }, []);

  const setAccentSetting = useCallback((v: AccentName) => {
    setAccentState(v);
    getServices()
      .then((s) => s.repos.settings.setJson(ACCENT_KEY, v))
      .catch(() => {});
  }, []);

  const setMeterDisplay = useCallback((v: MeterDisplay) => {
    setMeterDisplayState(v);
    getServices()
      .then((s) => s.repos.settings.setJson(METER_DISPLAY_KEY, v))
      .catch(() => {});
  }, []);

  const setSponsorDismissed = useCallback((v: boolean) => {
    setSponsorState(v);
    getServices()
      .then((s) => s.repos.settings.setJson(SPONSOR_KEY, v))
      .catch(() => {});
  }, []);

  const setBiometricLock = useCallback((v: boolean) => {
    setBiometricState(v);
    getServices()
      .then((s) => s.repos.settings.setJson(BIOMETRIC_LOCK_KEY, v))
      .catch(() => {});
  }, []);

  return (
    <PreferencesContext.Provider
      value={{
        meterDisplay,
        setMeterDisplay,
        localeSetting,
        themeSetting,
        accentSetting,
        sponsorDismissed,
        biometricLock,
        biometricLoaded,
        setLocaleSetting,
        setThemeSetting,
        setAccentSetting,
        setSponsorDismissed,
        setBiometricLock,
      }}
    >
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences(): Preferences {
  return useContext(PreferencesContext);
}
