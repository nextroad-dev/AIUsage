import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ReconnectScreen from '@/app/reconnect/[id]';
import type { AccountView } from '@/data/summary';
import { providerById } from '@/providers/registry';
import { fakeFetch, NOW } from '@/test-utils/fetch';

let mockParams: { id?: string } = {};
let mockView: AccountView | undefined;
const mockUpdateCredential = jest.fn(async () => undefined);
const mockGetRelayInfo = jest.fn(
  async (_id: string): Promise<{ baseUrl?: string; userId?: string }> => ({}),
);
const mockSave = jest.fn(async () => undefined);
const mockHealth = jest.fn(async () => undefined);
const mockInvalidate = jest.fn(async () => undefined);
const mockBack = jest.fn();
const settings = new Map<string, string>();
const mockSettings = {
  getJson: jest.fn(async (key: string, fallback: unknown) => {
    const raw = settings.get(key);
    if (raw === undefined) return fallback;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return fallback;
    }
  }),
  setJson: jest.fn(async (key: string, value: unknown) => {
    settings.set(key, JSON.stringify(value));
  }),
};
const mockServices = {
  accounts: {
    updateCredential: mockUpdateCredential,
    getRelayInfo: mockGetRelayInfo,
    getRelayBaseUrl: jest.fn(async () => undefined),
  },
  repos: {
    snapshots: { save: mockSave },
    health: { recordSuccess: mockHealth },
    settings: mockSettings,
  },
};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, push: jest.fn(), dismissAll: jest.fn() }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('@/components/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/data/hooks', () => ({
  keys: { views: ['views'], view: (id: string) => ['views', id] },
  useServices: () => ({ data: mockServices }),
  useAccountView: () => ({ data: mockView, isLoading: false }),
}));
jest.mock('@/ui/browser-sign-in', () => ({
  BrowserSignInPanel: () => null,
}));
jest.mock('@/ui/device-sign-in', () => ({
  DeviceSignInPanel: () => null,
}));

function viewFor(
  providerId: string,
  account: Partial<AccountView['account']> = {},
  extra: Partial<AccountView> = {},
): AccountView {
  return {
    account: {
      id: 'acct-1',
      providerId,
      label: 'Test account',
      authMethod: 'apiKey',
      sortOrder: 0,
      createdAt: NOW.getTime(),
      ...account,
    },
    meta: providerById(providerId),
    snapshot: null,
    health: null,
    source: 'auto',
    ...extra,
  };
}

describe('reconnect screen', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = {};
    mockView = undefined;
    mockGetRelayInfo.mockResolvedValue({});
    settings.clear();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('validates and updates an API key provider in place, then refreshes views', async () => {
    mockParams = { id: 'acct-1' };
    mockView = viewFor('openrouter', { id: 'acct-1', label: 'My OpenRouter' });
    const f = fakeFetch({
      'https://openrouter.ai/api/v1/key': { json: { data: { usage_daily: 0 } } },
      'https://openrouter.ai/api/v1/credits': { status: 403 },
    });
    global.fetch = f.fetch;

    await render(<ReconnectScreen />);
    expect(screen.queryByText(/Replace the credential for My OpenRouter/)).toBeNull();
    expect(screen.queryByText(/Stored in the device Keychain/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('API key'), '  sk-new-key  ');
    await fireEvent.press(screen.getByText('Check and update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'acct-1',
      { type: 'apiKey', key: 'sk-new-key' },
      { authMethod: 'apiKey', region: undefined, clearHistory: false },
    );
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-1', providerId: 'openrouter' }),
    );
    expect(mockHealth).toHaveBeenCalledWith('acct-1', expect.any(Number));
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views'] });
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views', 'acct-1'] });
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(f.calls[0].headers.Authorization).toBe('Bearer sk-new-key');
  });

  it('does not overwrite the stored credential when validation rejects the new key', async () => {
    mockParams = { id: 'acct-bad' };
    mockView = viewFor('openrouter', { id: 'acct-bad' });
    global.fetch = fakeFetch({ 'https://openrouter.ai/api/v1/key': { status: 401 } }).fetch;

    await render(<ReconnectScreen />);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-bad');
    await fireEvent.press(screen.getByText('Check and update'));

    await waitFor(() => expect(screen.getByText('Could not update this connection')).toBeTruthy());
    expect(mockUpdateCredential).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockHealth).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('prefills the relay address, previews detection and updates the relay credential', async () => {
    mockParams = { id: 'relay-1' };
    mockView = viewFor('relay', { id: 'relay-1', label: 'My Relay' });
    mockGetRelayInfo.mockResolvedValueOnce({ baseUrl: 'https://relay.example.com' });
    global.fetch = fakeFetch({
      'https://relay.example.com/api/status': {
        json: {
          success: true,
          data: { system_name: 'Relay Site', version: 'v0.9.7', quota_per_unit: 500_000 },
        },
      },
      'https://relay.example.com/api/usage/token/': {
        json: {
          code: true,
          data: {
            object: 'token_usage',
            total_granted: 10_000_000,
            total_used: 1_710_000,
            total_available: 8_290_000,
            unlimited_quota: false,
          },
        },
      },
      'https://relay.example.com/v1/models': {
        json: { object: 'list', data: [{ id: 'gpt-4o' }] },
      },
    }).fetch;

    await render(<ReconnectScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Site address').props.value).toBe('https://relay.example.com'),
    );
    expect(screen.queryByText(/Works with New API/)).toBeNull();
    expect(screen.queryByLabelText('User ID (optional)')).toBeNull();
    await fireEvent.press(screen.getByText('Account-wide balance'));
    expect(screen.getByLabelText('User ID (optional)')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-relay-new');
    await fireEvent.press(screen.getByText('Detect'));

    await waitFor(() => expect(screen.getByText('Relay Site')).toBeTruthy());
    expect(screen.getByText('Update')).toBeTruthy();
    await fireEvent.press(screen.getByText('Update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'relay-1',
      {
        type: 'apiKey',
        key: 'sk-relay-new',
        baseUrl: 'https://relay.example.com',
        adapter: 'new-api',
      },
      { authMethod: 'apiKey', clearHistory: false },
    );
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'relay-1', providerId: 'relay', plan: 'New API' }),
    );
    expect(mockHealth).toHaveBeenCalledWith('relay-1', expect.any(Number));
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views'] });
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views', 'relay-1'] });
    const relayMeta = JSON.parse(settings.get('relay-meta') ?? '{}') as Record<
      string,
      { type?: string; version?: string; latencyMs?: number }
    >;
    expect(relayMeta['relay-1']).toMatchObject({ type: 'new-api', version: 'v0.9.7' });
    expect(typeof relayMeta['relay-1'].latencyMs).toBe('number');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('prefills and saves an optional relay user id for account-wide balance', async () => {
    mockParams = { id: 'relay-user' };
    mockView = viewFor('relay', { id: 'relay-user', label: 'My Relay' });
    mockGetRelayInfo.mockResolvedValueOnce({
      baseUrl: 'https://relay.example.com',
      userId: '42',
    });
    const f = fakeFetch({
      'https://relay.example.com/api/status': {
        json: {
          success: true,
          data: { system_name: 'Relay Site', version: 'v0.9.7', quota_per_unit: 500_000 },
        },
      },
      'https://relay.example.com/api/user/self': {
        json: { success: true, data: { quota: 1_500_000, used_quota: 500_000 } },
      },
    });
    global.fetch = f.fetch;

    await render(<ReconnectScreen />);
    await waitFor(() => expect(screen.getByLabelText('User ID (optional)').props.value).toBe('42'));
    expect(screen.queryByText(/Stored in the device Keychain/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-system');
    await fireEvent.press(screen.getByText('Detect'));
    await waitFor(() => expect(screen.getByText('Relay Site')).toBeTruthy());
    await fireEvent.press(screen.getByText('Update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'relay-user',
      {
        type: 'apiKey',
        key: 'sk-system',
        baseUrl: 'https://relay.example.com',
        adapter: 'new-api',
        userId: '42',
      },
      { authMethod: 'apiKey', clearHistory: false },
    );
    expect(f.calls.some((c) => c.url.endsWith('/api/user/self'))).toBe(true);
    expect(f.calls.find((c) => c.url.endsWith('/api/user/self'))?.headers['New-Api-User']).toBe(
      '42',
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('loads the stored custom spec and updates the key and spec together', async () => {
    const spec = {
      name: 'My Service',
      auth: { type: 'bearer' },
      requests: [{ name: 'balance', url: 'https://api.example.com/v1/balance' }],
      meters: [
        {
          id: 'balance',
          label: 'Balance',
          kind: 'balance',
          from: 'balance',
          value: 'data.balance',
          unit: 'USD',
        },
      ],
    };
    settings.set('custom-specs', JSON.stringify({ 'custom-1': { id: 'custom-spec', ...spec } }));
    mockParams = { id: 'custom-1' };
    mockView = viewFor('custom-spec', { id: 'custom-1', label: 'My Service' });
    const f = fakeFetch({
      'https://api.example.com/v1/balance': { json: { data: { balance: 12.5 } } },
    });
    global.fetch = f.fetch;

    await render(<ReconnectScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Spec JSON').props.value).toContain(
        'https://api.example.com/v1/balance',
      ),
    );
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-new');
    await fireEvent.press(screen.getByText('Check and update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'custom-1',
      { type: 'apiKey', key: 'sk-new' },
      { authMethod: 'apiKey', clearHistory: false },
    );
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'custom-1',
        providerId: 'custom-spec',
        status: { type: 'ok' },
      }),
    );
    expect(mockHealth).toHaveBeenCalledWith('custom-1', expect.any(Number));
    const stored = JSON.parse(settings.get('custom-specs') ?? '{}') as Record<
      string,
      { id: string; requests: { url: string }[] }
    >;
    expect(stored['custom-1'].id).toBe('custom-spec');
    expect(stored['custom-1'].requests[0].url).toBe('https://api.example.com/v1/balance');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('passes clearHistory when starting fresh history for an API key reconnect', async () => {
    mockParams = { id: 'acct-1' };
    mockView = viewFor('openrouter', { id: 'acct-1', label: 'My OpenRouter' });
    global.fetch = fakeFetch({
      'https://openrouter.ai/api/v1/key': { json: { data: { usage_daily: 0 } } },
      'https://openrouter.ai/api/v1/credits': { status: 403 },
    }).fetch;

    await render(<ReconnectScreen />);
    const toggle = screen.getByLabelText('Start fresh history');
    expect(toggle.props.value).toBe(false);
    await fireEvent(toggle, 'valueChange', true);
    expect(screen.getByLabelText('Start fresh history').props.value).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-new-key');
    await fireEvent.press(screen.getByText('Check and update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'acct-1',
      { type: 'apiKey', key: 'sk-new-key' },
      { authMethod: 'apiKey', region: undefined, clearHistory: true },
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('passes clearHistory when starting fresh history for a relay reconnect', async () => {
    mockParams = { id: 'relay-1' };
    mockView = viewFor('relay', { id: 'relay-1', label: 'My Relay' });
    mockGetRelayInfo.mockResolvedValueOnce({ baseUrl: 'https://relay.example.com' });
    global.fetch = fakeFetch({
      'https://relay.example.com/api/status': {
        json: {
          success: true,
          data: { system_name: 'Relay Site', version: 'v0.9.7', quota_per_unit: 500_000 },
        },
      },
      'https://relay.example.com/api/usage/token/': {
        json: {
          code: true,
          data: {
            object: 'token_usage',
            total_granted: 10_000_000,
            total_used: 1_710_000,
            total_available: 8_290_000,
            unlimited_quota: false,
          },
        },
      },
      'https://relay.example.com/v1/models': {
        json: { object: 'list', data: [{ id: 'gpt-4o' }] },
      },
    }).fetch;

    await render(<ReconnectScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Site address').props.value).toBe('https://relay.example.com'),
    );
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-relay-new');
    await fireEvent.press(screen.getByText('Detect'));
    await waitFor(() => expect(screen.getByText('Update')).toBeTruthy());
    await fireEvent(screen.getByLabelText('Start fresh history'), 'valueChange', true);
    await fireEvent.press(screen.getByText('Update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'relay-1',
      {
        type: 'apiKey',
        key: 'sk-relay-new',
        baseUrl: 'https://relay.example.com',
        adapter: 'new-api',
      },
      { authMethod: 'apiKey', clearHistory: true },
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });

  it('passes clearHistory when starting fresh history for a custom-spec reconnect', async () => {
    const spec = {
      name: 'My Service',
      auth: { type: 'bearer' },
      requests: [{ name: 'balance', url: 'https://api.example.com/v1/balance' }],
      meters: [
        {
          id: 'balance',
          label: 'Balance',
          kind: 'balance',
          from: 'balance',
          value: 'data.balance',
          unit: 'USD',
        },
      ],
    };
    settings.set('custom-specs', JSON.stringify({ 'custom-1': { id: 'custom-spec', ...spec } }));
    mockParams = { id: 'custom-1' };
    mockView = viewFor('custom-spec', { id: 'custom-1', label: 'My Service' });
    global.fetch = fakeFetch({
      'https://api.example.com/v1/balance': { json: { data: { balance: 12.5 } } },
    }).fetch;

    await render(<ReconnectScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Spec JSON').props.value).toContain(
        'https://api.example.com/v1/balance',
      ),
    );
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-new');
    await fireEvent(screen.getByLabelText('Start fresh history'), 'valueChange', true);
    await fireEvent.press(screen.getByText('Check and update'));

    await waitFor(() => expect(mockUpdateCredential).toHaveBeenCalled());
    expect(mockUpdateCredential).toHaveBeenCalledWith(
      'custom-1',
      { type: 'apiKey', key: 'sk-new' },
      { authMethod: 'apiKey', clearHistory: true },
    );
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
  });
});
