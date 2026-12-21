import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { Screen } from '@/components/screen';
import { Section } from '@/components/section';
import { ThemedText } from '@/components/themed-text';
import { Accents, Spacing, type AccentName } from '@/constants/theme';
import {
  DEFAULT_CURRENCY_DISPLAY,
  getCurrencyDisplay,
  setCurrencyDisplay,
  type CurrencyDisplayPrefs,
  type DisplayCurrency,
} from '@/data/prices';
import { getServices } from '@/data/services';
import { useTheme } from '@/hooks/use-theme';
import { useT, type LocaleSetting, type ThemeSetting } from '@/i18n';
import { usePreferences, type MeterDisplay } from '@/providers/preferences';
import { ColorSwatches, Field, Segmented } from '@/ui/controls';
import { ACCENT_LABELS } from '@/ui/settings-labels';

/** Local conversion settings for the overview total; stored on this device only. */
function CurrencySettings() {
  const t = useT();
  const theme = useTheme();
  const qc = useQueryClient();
  const [prefs, setPrefs] = useState<CurrencyDisplayPrefs>(DEFAULT_CURRENCY_DISPLAY);
  const [rateText, setRateText] = useState(String(DEFAULT_CURRENCY_DISPLAY.usdToCny));
  const [rateInvalid, setRateInvalid] = useState(false);
  const touched = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getServices()
      .then((services) => getCurrencyDisplay(services.repos))
      .then((loaded) => {
        if (cancelled || touched.current) return;
        setPrefs(loaded);
        setRateText(String(loaded.usdToCny));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const update = (patch: Partial<CurrencyDisplayPrefs>) => {
    touched.current = true;
    setPrefs((prev) => ({ ...prev, ...patch }));
    void getServices()
      .then((services) => setCurrencyDisplay(services.repos, patch))
      .then((next) => {
        setPrefs(next);
        void qc.invalidateQueries({ queryKey: ['currencyDisplay'] });
      })
      .catch(() => {});
  };

  const commitRate = () => {
    const rate = Number(rateText.trim().replace(',', '.'));
    if (!Number.isFinite(rate) || rate <= 0 || rate >= 1000) {
      setRateInvalid(true);
      return;
    }
    setRateInvalid(false);
    update({ usdToCny: rate });
  };

  return (
    <Section title={t('Currency')}>
      <View style={{ gap: Spacing.two }}>
        <ThemedText type="small" themeColor="textSecondary">
          {t('Convert totals to')}
        </ThemedText>
        <Segmented<DisplayCurrency>
          label={t('Convert totals to')}
          options={[
            { value: 'none', label: t('Off') },
            { value: 'USD', label: 'USD $' },
            { value: 'CNY', label: 'CNY ¥' },
          ]}
          value={prefs.displayCurrency}
          onChange={(v) => {
            if (v === 'none') setRateInvalid(false);
            update({ displayCurrency: v });
          }}
        />
      </View>
      {prefs.displayCurrency !== 'none' ? (
        <>
          <Field
            label={t('USD to CNY rate')}
            value={rateText}
            onChangeText={(v) => {
              setRateText(v);
              setRateInvalid(false);
            }}
            onBlur={commitRate}
            onSubmitEditing={commitRate}
            keyboardType="decimal-pad"
            returnKeyType="done"
            hint={t('Used locally to combine USD and CNY monthly totals.')}
          />
          {rateInvalid ? (
            <ThemedText type="small" style={{ color: theme.bad }}>
              {t('Enter a rate between 0 and 1000')}
            </ThemedText>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}

export default function AppearanceSettingsScreen() {
  const t = useT();
  const {
    meterDisplay,
    setMeterDisplay,
    localeSetting,
    themeSetting,
    accentSetting,
    setLocaleSetting,
    setThemeSetting,
    setAccentSetting,
  } = usePreferences();

  return (
    <Screen safeTop={false}>
      <Section title={t('Language')}>
        <Segmented<LocaleSetting>
          options={[
            { value: 'system', label: t('Follow system') },
            { value: 'zh', label: t('Chinese') },
            { value: 'en', label: t('English') },
          ]}
          label={t('Language')}
          value={localeSetting}
          onChange={(v) => setLocaleSetting(v)}
        />
      </Section>

      <Section title={t('Quota display')}>
        <Segmented<MeterDisplay>
          options={[
            { value: 'used', label: t('Used') },
            { value: 'remaining', label: t('Remaining') },
          ]}
          label={t('Quota display')}
          value={meterDisplay}
          onChange={setMeterDisplay}
        />
      </Section>

      <Section title={t('Appearance')} bandStyle={{ gap: Spacing.three }}>
        <Segmented<ThemeSetting>
          options={[
            { value: 'system', label: t('Follow system') },
            { value: 'light', label: t('Light') },
            { value: 'dark', label: t('Dark') },
          ]}
          label={t('Appearance')}
          value={themeSetting}
          onChange={(v) => setThemeSetting(v)}
        />
        <View style={{ gap: Spacing.two }}>
          <ThemedText type="small" themeColor="textSecondary">
            {t('Theme color')}
          </ThemedText>
          <ColorSwatches<AccentName>
            label={t('Theme color')}
            options={(Object.keys(Accents) as AccentName[]).map((name) => ({
              value: name,
              color: Accents[name],
              label: t(ACCENT_LABELS[name]),
            }))}
            value={accentSetting}
            onChange={setAccentSetting}
          />
        </View>
      </Section>

      <CurrencySettings />
    </Screen>
  );
}
