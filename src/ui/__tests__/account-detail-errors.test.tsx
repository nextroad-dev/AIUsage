import { act, fireEvent, render, screen } from '@testing-library/react-native';

import AccountDetailScreen from '@/app/account/[id]';
import type { AccountView } from '@/data/summary';
import { setLocale } from '@/i18n';
import { providerById } from '@/providers/registry';

const mockMutate = jest.fn();
let mockPending = false;
let mockView: { data?: AccountView; isLoading: boolean; error?: Error };
let mockServices: { data?: object; isLoading: boolean; error?: Error };

jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'account' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
jest.mock('@/components/screen', () => {
  const { Pressable, Text, View } = jest.requireActual('react-native');
  return {
    Screen: ({ children, onRefresh }: { children: React.ReactNode; onRefresh?: () => void }) => (
      <View>
        {onRefresh ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh account" onPress={onRefresh}>
            <Text>Refresh account</Text>
          </Pressable>
        ) : null}
        {children}
      </View>
    ),
  };
});
jest.mock('@/data/hooks', () => ({
  useServices: () => mockServices,
  useAccountView: () => mockView,
  useRefreshAccount: () => ({ mutate: mockMutate, isPending: mockPending }),
  useAccountActions: () => ({}),
  useAlertOverrides: () => ({ rules: [] }),
  useNow: () => new Date('2026-10-06T12:00:00Z'),
}));
jest.mock('@/data/codex-reset/hooks', () => ({ useRefreshCodexReset: () => jest.fn() }));
jest.mock('@/ui/account-card', () => ({ renewalInfo: () => undefined }));
jest.mock('@/ui/codex-reset-section', () => ({ CodexResetSection: () => null }));
jest.mock('@/ui/meter-history', () => ({ MeterHistory: () => null }));
jest.mock('@/ui/subscription-section', () => ({ SubscriptionSection: () => null }));
jest.mock('@/ui/account-alerts-section', () => ({ AccountAlertsSection: () => null }));

beforeEach(() => {
  jest.clearAllMocks();
  mockPending = false;
  mockServices = { data: {}, isLoading: false };
  mockView = {
    isLoading: false,
    data: {
      account: {
        id: 'account', providerId: 'openrouter', label: 'Personal', authMethod: 'apiKey',
        sortOrder: 0, createdAt: 1,
      },
      meta: providerById('openrouter'),
      snapshot: null, health: null, source: 'auto',
    },
  };
});
afterEach(() => setLocale('en'));

it('does not misidentify an account while storage initializes or initialization fails', async () => {
  mockView = { isLoading: false };
  mockServices = { isLoading: true };
  const { rerender } = await render(<AccountDetailScreen />);
  expect(screen.getByText('Loading…')).toBeTruthy();
  expect(screen.queryByText('This account no longer exists.')).toBeNull();
  mockServices = { isLoading: false, error: new Error('private initialization failure') };
  await rerender(<AccountDetailScreen />);
  expect(screen.getByText('Local storage is unavailable. Restart the app.')).toBeTruthy();
  expect(screen.queryByText('This account no longer exists.')).toBeNull();
  expect(screen.queryByText('private initialization failure')).toBeNull();
});

it('distinguishes a failed local query from an account that no longer exists', async () => {
  mockView = { isLoading: false, error: new Error('private database detail') };
  const { rerender } = await render(<AccountDetailScreen />);
  expect(screen.getByText('Local storage is unavailable. Restart the app.')).toBeTruthy();
  expect(screen.queryByText('This account no longer exists.')).toBeNull();
  expect(screen.queryByText('private database detail')).toBeNull();
  mockView = { isLoading: false };
  await rerender(<AccountDetailScreen />);
  expect(screen.getByText('This account no longer exists.')).toBeTruthy();
});

it('shows a safe dismissible failure when an unexpected refresh error rejects', async () => {
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh account' }));
  expect(mockMutate).toHaveBeenCalledTimes(1);
  await act(() => mockMutate.mock.calls[0][1].onError(new Error('private token detail')));
  expect(screen.getByText('Refresh could not finish. Please try again.')).toBeTruthy();
  expect(screen.queryByText('private token detail')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText('Refresh could not finish. Please try again.')).toBeNull();
});

it('does not queue another refresh while one is pending', async () => {
  mockPending = true;
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh account' }));
  expect(mockMutate).not.toHaveBeenCalled();
});

it('translates the refresh failure without exposing raw exception text', async () => {
  setLocale('zh');
  await render(<AccountDetailScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh account' }));
  await act(() => mockMutate.mock.calls[0][1].onError(new Error('secret')));
  expect(screen.getByText('刷新未能完成，请重试。')).toBeTruthy();
  expect(screen.queryByText('secret')).toBeNull();
});
