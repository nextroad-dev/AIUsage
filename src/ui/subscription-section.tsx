import { useRef, useState } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';

import { Section } from '@/components/section';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  formatRenewalInput,
  parseRenewalInput,
  type BillingCycle,
  type Price,
} from '@/data/prices';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/i18n';
import { Field, Segmented } from '@/ui/controls';
import { exitFade } from '@/ui/motion';
import { Notice } from '@/ui/notice';
import { formatPositiveNumberInput, parsePositiveNumberInput } from '@/ui/number-input';

/**
 * Price, billing cycle and renewal date for one account. Providers only report renewals;
 * the price and manual renewal date come from the user and live on this device.
 */
export function SubscriptionSection({
  price,
  providerRenewal,
  manualRenewsAt,
  onSavePrice,
  onSaveManualRenewal,
}: {
  price?: Price;
  /** provider-reported renewal info, if any */
  providerRenewal?: { text: string; soon: boolean };
  /** user-entered manual renewal ISO, used when provider does not report one */
  manualRenewsAt?: string;
  onSavePrice: (price: Price | null) => void;
  onSaveManualRenewal: (iso: string | null) => void;
}) {
  const t = useT();
  const theme = useTheme();
  const [amount, setAmount] = useState(() =>
    price ? formatPositiveNumberInput(price.amount) : '',
  );
  const [currency, setCurrency] = useState<Price['currency']>(price?.currency ?? 'USD');
  const [cycle, setCycle] = useState<BillingCycle>(price?.cycle ?? 'monthly');
  const [renewalInput, setRenewalInput] = useState(formatRenewalInput(manualRenewsAt));
  const lastPrice = useRef<Price | null>(price ?? null);
  const parsedAmount = parsePositiveNumberInput(amount);

  const commitPrice = (c: Price['currency'] = currency, cy: BillingCycle = cycle) => {
    if (parsedAmount.type === 'invalid') return;
    const next =
      parsedAmount.type === 'valid' ? { amount: parsedAmount.value, currency: c, cycle: cy } : null;
    const previous = lastPrice.current;
    if (
      previous?.amount === next?.amount &&
      previous?.currency === next?.currency &&
      (previous?.cycle ?? 'monthly') === (next?.cycle ?? 'monthly')
    )
      return;
    lastPrice.current = next;
    onSavePrice(next);
  };

  const renewalInvalid = renewalInput.trim().length > 0 && parseRenewalInput(renewalInput) === null;

  const commitRenewal = () => {
    const text = renewalInput.trim();
    if (!text) {
      onSaveManualRenewal(null);
      return;
    }
    const iso = parseRenewalInput(text);
    if (iso) onSaveManualRenewal(iso);
  };

  return (
    <Section title={t('Subscription')}>
      {providerRenewal ? (
        providerRenewal.soon ? (
          <Notice color={theme.warn}>{providerRenewal.text}</Notice>
        ) : (
          <ThemedText type="small">{providerRenewal.text}</ThemedText>
        )
      ) : null}
      <View style={{ gap: Spacing.one }}>
        <Field
          label={cycle === 'yearly' ? t('Yearly price') : t('Monthly price')}
          value={amount}
          onChangeText={setAmount}
          onBlur={() => commitPrice()}
          onSubmitEditing={() => commitPrice()}
          keyboardType="decimal-pad"
          returnKeyType="done"
          placeholder={t('Optional')}
        />
        {parsedAmount.type === 'invalid' ? (
          <ThemedText
            type="small"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={{ color: theme.bad }}
          >
            {t('Enter a number greater than 0, or leave blank to clear.')}
          </ThemedText>
        ) : null}
      </View>
      {/* the billing cycle and currency belong to the price: offered once there is a price */}
      {amount.trim() ? (
        <Animated.View exiting={exitFade} style={{ gap: Spacing.three }}>
          <View style={{ gap: Spacing.two }}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Billing cycle')}
            </ThemedText>
            <Segmented<BillingCycle>
              label={t('Billing cycle')}
              options={[
                { value: 'monthly', label: t('Monthly') },
                { value: 'yearly', label: t('Yearly') },
              ]}
              value={cycle}
              onChange={(next) => {
                setCycle(next);
                commitPrice(currency, next);
              }}
            />
          </View>
          <View style={{ gap: Spacing.two }}>
            <ThemedText type="small" themeColor="textSecondary">
              {t('Price currency')}
            </ThemedText>
            <Segmented<Price['currency']>
              label={t('Price currency')}
              options={[
                { value: 'USD', label: 'USD $' },
                { value: 'CNY', label: 'CNY ¥' },
              ]}
              value={currency}
              onChange={(next) => {
                setCurrency(next);
                commitPrice(next);
              }}
            />
          </View>
        </Animated.View>
      ) : null}
      {!providerRenewal ? (
        <>
          <Field
            label={t('Renewal / end date')}
            value={renewalInput}
            onChangeText={setRenewalInput}
            onBlur={commitRenewal}
            onSubmitEditing={commitRenewal}
            placeholder="YYYY-MM-DD"
            returnKeyType="done"
          />
          {renewalInvalid ? (
            <ThemedText type="small" style={{ color: theme.bad }}>
              {t('Enter a valid date as YYYY-MM-DD')}
            </ThemedText>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}
