import { act, fireEvent, render, screen } from '@testing-library/react-native';

import OverviewScreen from '@/app/(tabs)';
import type { AccountView } from '@/data/summary';
import { setLocale } from '@/i18n';
import { providerById } from '@/providers/registry';

const mockPush = jest.fn();
const mockMutate = jest.fn();
let mockViews: { data?: AccountView[]; isLoading: boolean; error?: Error };
let mockServices: { data?: object; isLoading: boolean; error?: Error };

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/components/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/data/hooks', () => ({
  useAccountViews: () => mockViews,
  useServices: () => mockServices,
  useCurrencyDisplay: () => ({ data: undefined }),
  useNow: () => new Date('2026-10-06T12:00:00Z'),
  useRefreshAll: () => ({ mutate: mockMutate, isPending: false }),
}));
jest.mock('@/data/update-check', () => ({
  useUpdateNotice: () => ({ notice: undefined }),
}));
jest.mock('@/data/codex-reset/preferences', () => ({
  useCodexResetPreference: () => ({ enabled: false }),
}));
jest.mock('@/ui/reset-chance-line', () => ({ ResetChanceLine: () => null }));
jest.mock('@/ui/account-card', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    AccountCard: ({ view }: { view: AccountView }) => <Text>{view.account.label}</Text>,
  };
});

const view = (id: string, providerId: string, label: string, favorite = false): AccountView => ({
  account: {
    id,
    providerId,
    label,
    authMethod: 'apiKey',
    sortOrder: 0,
    createdAt: 1,
  },
  meta: providerById(providerId),
  snapshot: null,
  health: null,
  source: 'auto',
  favorite,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockServices = { data: {}, isLoading: false };
  mockViews = {
    data: [view('work', 'codex', 'Work', true), view('home', 'relay', 'Home')],
    isLoading: false,
  };
});
afterEach(() => setLocale('en'));

it('combines local account/provider alias search with filters; clear preserves the filter and reset recovers all', async () => {
  await render(<OverviewScreen />);
  await fireEvent.press(screen.getByRole('tab', { name: 'Favorites' }));
  await fireEvent.changeText(screen.getByLabelText('Search accounts'), '  OPENAI  ');
  expect(screen.getByText('Work')).toBeTruthy();
  expect(screen.queryByText('Home')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Search accounts'), 'home');
  expect(screen.getByText('No accounts match "home" in this view.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
  expect(screen.getByRole('tab', { name: 'Favorites', selected: true })).toBeTruthy();
  expect(screen.getByText('Work')).toBeTruthy();
  expect(screen.queryByText('Home')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Search accounts'), 'nothing');
  await fireEvent.press(screen.getByRole('button', { name: 'Show all accounts' }));
  expect(screen.getByText('Work')).toBeTruthy();
  expect(screen.getByText('Home')).toBeTruthy();
  expect(screen.getByLabelText('Search accounts').props.value).toBe('');
});

it('separates loading, first-run empty and storage error states', async () => {
  mockViews = { isLoading: true };
  const { rerender } = await render(<OverviewScreen />);
  expect(screen.getByRole('progressbar', { name: 'Loading accounts', busy: true })).toBeTruthy();
  expect(screen.queryByText('No accounts yet')).toBeNull();
  mockViews = { data: [], isLoading: false };
  await rerender(<OverviewScreen />);
  expect(screen.getByText('No accounts yet')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Add your first account' }));
  expect(mockPush).toHaveBeenCalledWith('/add');
  mockViews = { isLoading: false, error: new Error('secret internal failure') };
  await rerender(<OverviewScreen />);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText('Local storage is unavailable. Restart the app.')).toBeTruthy();
  expect(screen.queryByText('No accounts yet')).toBeNull();
  expect(screen.queryByText('secret internal failure')).toBeNull();
});

it('keeps cached cards on storage error and makes unexpected manual refresh errors safely dismissible', async () => {
  mockViews.error = new Error('secret');
  await render(<OverviewScreen />);
  expect(screen.getByText('Work')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
  const options = mockMutate.mock.calls.find((call) => call[0].force)?.[1];
  expect(options).toBeDefined();
  await act(() => {
    options.onError(new Error('secret'));
    options.onSettled();
  });
  expect(screen.getByText('Refresh could not finish. Please try again.')).toBeTruthy();
  expect(screen.queryByText('secret')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText('Refresh could not finish. Please try again.')).toBeNull();
});

it('renders translated search, counts and no-result recovery in Chinese', async () => {
  setLocale('zh');
  await render(<OverviewScreen />);
  await fireEvent.changeText(screen.getByLabelText('搜索账号'), '不存在');
  expect(screen.getByText('显示 0 / 2 个账号')).toBeTruthy();
  expect(screen.getByText('此视图中没有与“不存在”匹配的账号。')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: '显示全部账号' }));
  expect(screen.getByText('Work')).toBeTruthy();
});
