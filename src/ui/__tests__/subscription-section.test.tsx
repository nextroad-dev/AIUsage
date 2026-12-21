import { fireEvent, render, screen } from '@testing-library/react-native';

import { SubscriptionSection } from '@/ui/subscription-section';

const noop = () => {};

describe('SubscriptionSection', () => {
  it('shows a provider renewal and hides the manual renewal field', async () => {
    await render(
      <SubscriptionSection
        price={{ amount: 10, currency: 'USD' }}
        providerRenewal={{ text: 'Plan until Nov 1 (2 days left)', soon: true }}
        manualRenewsAt="2026-11-01T12:00:00.000Z"
        onSavePrice={noop}
        onSaveManualRenewal={noop}
      />,
    );
    expect(screen.getByText('Subscription')).toBeTruthy();
    expect(screen.getByText('Plan until Nov 1 (2 days left)')).toBeTruthy();
    expect(screen.queryByLabelText('Renewal / end date')).toBeNull();
    expect(screen.getByLabelText('Monthly price').props.value).toBe('10');
  });

  it('shows a non-urgent provider renewal as plain text', async () => {
    await render(
      <SubscriptionSection
        providerRenewal={{ text: 'Plan until Dec 1 (20 days left)', soon: false }}
        onSavePrice={noop}
        onSaveManualRenewal={noop}
      />,
    );
    expect(screen.getByText('Plan until Dec 1 (20 days left)')).toBeTruthy();
    expect(screen.queryByLabelText('Renewal / end date')).toBeNull();
  });

  it('reveals billing cycle and currency once an amount is entered and saves changes', async () => {
    const onSavePrice = jest.fn();
    await render(
      <SubscriptionSection
        providerRenewal={{ text: 'Renews soon', soon: false }}
        onSavePrice={onSavePrice}
        onSaveManualRenewal={noop}
      />,
    );

    expect(screen.queryByText('Billing cycle')).toBeNull();
    expect(screen.queryByText('USD $')).toBeNull();
    const price = screen.getByLabelText('Monthly price');
    await fireEvent.changeText(price, '120');
    expect(screen.getByText('Billing cycle')).toBeTruthy();
    expect(screen.getByText('USD $')).toBeTruthy();
    expect(screen.getByText('CNY ¥')).toBeTruthy();

    await fireEvent(price, 'blur');
    expect(onSavePrice).toHaveBeenLastCalledWith({
      amount: 120,
      currency: 'USD',
      cycle: 'monthly',
    });

    await fireEvent.press(screen.getByText('Yearly'));
    expect(screen.getByLabelText('Yearly price')).toBeTruthy();
    expect(onSavePrice).toHaveBeenLastCalledWith({
      amount: 120,
      currency: 'USD',
      cycle: 'yearly',
    });

    await fireEvent.press(screen.getByText('CNY ¥'));
    expect(onSavePrice).toHaveBeenLastCalledWith({
      amount: 120,
      currency: 'CNY',
      cycle: 'yearly',
    });

    await fireEvent.changeText(screen.getByLabelText('Yearly price'), '');
    await fireEvent(screen.getByLabelText('Yearly price'), 'blur');
    expect(onSavePrice).toHaveBeenLastCalledWith(null);
    expect(screen.queryByText('Billing cycle')).toBeNull();
  });

  it('prefills a yearly price and supports comma decimals', async () => {
    const onSavePrice = jest.fn();
    await render(
      <SubscriptionSection
        price={{ amount: 99.5, currency: 'CNY', cycle: 'yearly' }}
        providerRenewal={{ text: 'Renews in March', soon: false }}
        onSavePrice={onSavePrice}
        onSaveManualRenewal={noop}
      />,
    );
    const field = screen.getByLabelText('Yearly price');
    expect(field.props.value).toBe('99.5');
    expect(screen.getByRole('radio', { name: 'Yearly', checked: true })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'CNY ¥', checked: true })).toBeTruthy();

    await fireEvent.changeText(field, '100,25');
    await fireEvent(field, 'submitEditing');
    expect(onSavePrice).toHaveBeenLastCalledWith({
      amount: 100.25,
      currency: 'CNY',
      cycle: 'yearly',
    });
  });

  it('validates and saves a manual renewal date when the provider reports none', async () => {
    const onSaveManualRenewal = jest.fn();
    await render(
      <SubscriptionSection
        manualRenewsAt="2026-11-01T12:00:00.000Z"
        onSavePrice={noop}
        onSaveManualRenewal={onSaveManualRenewal}
      />,
    );
    const field = screen.getByLabelText('Renewal / end date');
    expect(field.props.value).toBe('2026-11-01');
    expect(screen.getByText('Optional. Used for renewal reminders and overview.')).toBeTruthy();

    await fireEvent.changeText(field, '2026-02-30');
    expect(screen.getByText('Enter a valid date as YYYY-MM-DD')).toBeTruthy();
    await fireEvent(field, 'blur');
    expect(onSaveManualRenewal).not.toHaveBeenCalled();

    await fireEvent.changeText(field, '2026-12-31');
    expect(screen.queryByText('Enter a valid date as YYYY-MM-DD')).toBeNull();
    await fireEvent(field, 'submitEditing');
    expect(onSaveManualRenewal).toHaveBeenLastCalledWith('2026-12-31T12:00:00.000Z');

    await fireEvent.changeText(field, '');
    await fireEvent(field, 'blur');
    expect(onSaveManualRenewal).toHaveBeenLastCalledWith(null);
  });
});
