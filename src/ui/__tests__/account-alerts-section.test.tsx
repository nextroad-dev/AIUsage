import { fireEvent, render, screen } from '@testing-library/react-native';

import type { Meter } from '@/core/types';
import type { AlertRule } from '@/db/repos';
import { setLocale } from '@/i18n';
import { AccountAlertsSection } from '@/ui/account-alerts-section';

const pct: Meter = {
  id: 'weekly',
  label: 'Weekly',
  kind: { type: 'percent', used: 50 },
  scope: { type: 'overall' },
};
const balance: Meter = {
  id: 'credits',
  label: 'Credits',
  kind: { type: 'balance', value: 3, unit: 'USD' },
  scope: { type: 'overall' },
};
const unlimited: Meter = {
  id: 'spend',
  label: 'Spend',
  kind: { type: 'amount', used: 4, unit: 'USD' },
  scope: { type: 'overall' },
};
const limited: Meter = {
  id: 'spend',
  label: 'Spend',
  kind: { type: 'amount', used: 4, limit: 20, unit: 'USD' },
  scope: { type: 'overall' },
};

const rule = (over: Partial<AlertRule>): AlertRule => ({
  id: 'r',
  accountId: 'a',
  meterId: 'weekly',
  kind: 'usage-over',
  threshold: 0.8,
  enabled: true,
  ...over,
});

function setup(over: Partial<Parameters<typeof AccountAlertsSection>[0]> = {}) {
  const onSetRatioOverride = jest.fn();
  const onSetThresholdRule = jest.fn();
  const props = {
    accountId: 'a',
    meters: [] as Meter[],
    rules: [] as AlertRule[],
    onSetRatioOverride,
    onSetThresholdRule,
    ...over,
  };
  return { props, onSetRatioOverride, onSetThresholdRule };
}

afterEach(() => setLocale('en'));

describe('AccountAlertsSection', () => {
  it('starts model-scoped low-balance and spend thresholds empty when no rule exists', async () => {
    const modelBalance: Meter = { ...balance, scope: { type: 'model', name: 'Opus' } };
    const { props, onSetThresholdRule } = setup({ meters: [modelBalance, unlimited] });
    await render(<AccountAlertsSection {...props} />);
    expect(screen.getByText('Credits (Opus)')).toBeTruthy();
    expect(screen.getByLabelText('Low balance alert (USD)').props.value).toBe('');
    expect(screen.getByLabelText('Budget limit (USD)').props.value).toBe('');
    await fireEvent(screen.getByLabelText('Budget limit (USD)'), 'blur');
    expect(onSetThresholdRule).not.toHaveBeenCalled();
  });
  it('offers the ratio override choices and reports the picked one', async () => {
    const { props, onSetRatioOverride } = setup({
      meters: [pct],
      rules: [rule({ threshold: 0.9 })],
    });
    await render(<AccountAlertsSection {...props} />);
    expect(screen.getByText('Alerts')).toBeTruthy();
    expect(screen.getByText('Weekly')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Default', checked: false })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Off', checked: false })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '90%', checked: true })).toBeTruthy();
    await fireEvent.press(screen.getByText('70%'));
    expect(onSetRatioOverride).toHaveBeenCalledWith({ meter: pct, choice: 0.7 });
  });

  it('shows a low balance threshold and saves numeric values or clears them', async () => {
    const { props, onSetThresholdRule } = setup({
      meters: [balance],
      rules: [rule({ id: 'b', meterId: 'credits', kind: 'balance-low', threshold: 5 })],
    });
    await render(<AccountAlertsSection {...props} />);
    const input = screen.getByLabelText('Low balance alert (USD)');
    expect(screen.getByText('Credits')).toBeTruthy();
    expect(screen.getByDisplayValue('5')).toBeTruthy();
    expect(screen.getByPlaceholderText('Off')).toBeTruthy();

    await fireEvent.changeText(input, '12.5');
    await fireEvent(input, 'submitEditing');
    expect(onSetThresholdRule).toHaveBeenLastCalledWith({
      meter: balance,
      kind: 'balance-low',
      threshold: 12.5,
    });

    await fireEvent.changeText(input, '');
    await fireEvent(input, 'blur');
    expect(onSetThresholdRule).toHaveBeenLastCalledWith({
      meter: balance,
      kind: 'balance-low',
      threshold: null,
    });
  });

  it('shows a budget field for unlimited spend meters and saves on blur', async () => {
    const { props, onSetThresholdRule } = setup({
      meters: [unlimited],
      rules: [rule({ id: 's', meterId: 'spend', kind: 'spend-over', threshold: 10 })],
    });
    await render(<AccountAlertsSection {...props} />);
    const input = screen.getByLabelText('Budget limit (USD)');
    expect(screen.getByText('Spend')).toBeTruthy();
    expect(
      screen.queryByText('Shows a progress bar and alerts when spend reaches this amount.'),
    ).toBeNull();
    expect(screen.getByPlaceholderText('Optional')).toBeTruthy();
    expect(screen.getByDisplayValue('10')).toBeTruthy();

    await fireEvent.changeText(input, '25');
    await fireEvent(input, 'blur');
    expect(onSetThresholdRule).toHaveBeenCalledWith({
      meter: unlimited,
      kind: 'spend-over',
      threshold: 25,
    });

    await fireEvent.changeText(input, '');
    await fireEvent(input, 'submitEditing');
    expect(onSetThresholdRule).toHaveBeenLastCalledWith({
      meter: unlimited,
      kind: 'spend-over',
      threshold: null,
    });
  });

  describe.each([
    ['low balance', balance, 'balance-low', 'Low balance alert (USD)'],
    ['budget', unlimited, 'spend-over', 'Budget limit (USD)'],
  ] as const)('%s input protection', (_name, meter, kind, label) => {
    const withThreshold = () =>
      setup({
        meters: [meter],
        rules: [rule({ meterId: meter.id, kind, threshold: 5 })],
      });

    it.each(['Infinity', 'NaN', '-1', '0', '12 USD', '1,234.56', '1.234,56'])(
      'shows an inline error and preserves the existing rule for %j',
      async (text) => {
        const { props, onSetThresholdRule } = withThreshold();
        await render(<AccountAlertsSection {...props} />);
        const input = screen.getByLabelText(label);
        await fireEvent.changeText(input, text);
        await fireEvent(input, 'submitEditing');
        await fireEvent(input, 'blur');
        expect(onSetThresholdRule).not.toHaveBeenCalled();
        expect(screen.getByRole('alert').props.children).toBe(
          'Enter a number greater than 0, or leave blank to clear.',
        );
        expect(screen.getByLabelText(label).props.value).toBe(text);
      },
    );

    it('accepts comma decimals after correction and avoids duplicate submit/blur commits', async () => {
      const { props, onSetThresholdRule } = withThreshold();
      await render(<AccountAlertsSection {...props} />);
      const input = screen.getByLabelText(label);
      await fireEvent.changeText(input, '5 USD');
      await fireEvent(input, 'blur');
      expect(onSetThresholdRule).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toBeTruthy();

      await fireEvent.changeText(input, '12,50');
      expect(screen.queryByRole('alert')).toBeNull();
      await fireEvent(input, 'submitEditing');
      await fireEvent(input, 'blur');
      expect(onSetThresholdRule).toHaveBeenCalledTimes(1);
      expect(onSetThresholdRule).toHaveBeenCalledWith({ meter, kind, threshold: 12.5 });
    });

    it.each(['', ' \t\n '])('only clears the existing rule for blank input: %j', async (text) => {
      const { props, onSetThresholdRule } = withThreshold();
      await render(<AccountAlertsSection {...props} />);
      const input = screen.getByLabelText(label);
      await fireEvent.changeText(input, text);
      await fireEvent(input, 'submitEditing');
      await fireEvent(input, 'blur');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onSetThresholdRule).toHaveBeenCalledTimes(1);
      expect(onSetThresholdRule).toHaveBeenCalledWith({ meter, kind, threshold: null });
    });

    it('does not rewrite the existing rule when invalid input is corrected to its saved value', async () => {
      const { props, onSetThresholdRule } = withThreshold();
      await render(<AccountAlertsSection {...props} />);
      const input = screen.getByLabelText(label);
      await fireEvent.changeText(input, '0');
      await fireEvent(input, 'blur');
      await fireEvent.changeText(input, '5,00');
      await fireEvent(input, 'submitEditing');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(onSetThresholdRule).not.toHaveBeenCalled();
    });
  });

  it('treats a limited amount meter as a ratio meter', async () => {
    const { props } = setup({ meters: [limited] });
    await render(<AccountAlertsSection {...props} />);
    expect(screen.getByText('Spend')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '90%', checked: false })).toBeTruthy();
  });

  it('renders nothing when there are no meters', async () => {
    const { props } = setup();
    const { toJSON } = await render(<AccountAlertsSection {...props} />);
    expect(toJSON()).toBeNull();
  });
});
