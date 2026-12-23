import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import AddRelayScreen from '@/app/add/relay';
import ReconnectScreen from '@/app/reconnect/[id]';
import type { AccountView } from '@/data/summary';
import type { RelayInspection } from '@/providers/relay/inspect';
import { providerById } from '@/providers/registry';

const mockInspect = jest.fn();
const mockAdd = jest.fn();
const mockRemove = jest.fn();
const mockUpdate = jest.fn();
const mockSave = jest.fn();
const mockHealth = jest.fn();
const mockMeta = jest.fn();
const mockInvalidate = jest.fn();
const mockDismiss = jest.fn();
const mockBack = jest.fn();
const mockRelayInfo = jest.fn();
const mockFetch = jest.fn();
let mockView: AccountView | undefined;
const services = {
  accounts: {
    add: mockAdd,
    remove: mockRemove,
    updateCredential: mockUpdate,
    getRelayInfo: mockRelayInfo,
  },
  repos: {
    snapshots: { save: mockSave },
    health: { recordSuccess: mockHealth },
  },
};
let mockServices: typeof services | undefined = services;
const mockFields = new Map<string, { onChangeText: (value: string) => void }>();
const mockButtons = new Map<string, { onPress: () => Promise<void> }>();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'relay-1' }),
  useRouter: () => ({ back: mockBack, dismissAll: mockDismiss }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('@/components/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/hooks/use-theme', () => ({
  useTheme: () => jest.requireActual('@/constants/theme').Colors.light,
}));
jest.mock('@/data/hooks', () => ({
  keys: { views: ['views'], view: (id: string) => ['view', id] },
  useServices: () => ({ data: mockServices }),
  useAccountView: () => ({ data: mockView, isLoading: false }),
}));
jest.mock('@/data/services', () => ({ newId: () => 'relay-1' }));
jest.mock('@/providers/relay/inspect', () => ({
  ...jest.requireActual('@/providers/relay/inspect'),
  inspectProvider: (...args: unknown[]) => mockInspect(...args),
}));
jest.mock('@/providers/relay/meta', () => ({
  setRelayMeta: (...args: unknown[]) => mockMeta(...args),
}));
jest.mock('@/authkit/loopback', () => ({ isLoopbackAvailable: () => true }));
jest.mock('@/ui/controls', () => {
  const actual = jest.requireActual('@/ui/controls');
  const React = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { title: string; onPress: () => Promise<void> }) => {
      mockButtons.set(props.title, props);
      return React.createElement(actual.Button, props);
    },
    Field: (props: { label: string; onChangeText: (value: string) => void }) => {
      mockFields.set(props.label, props);
      return React.createElement(actual.Field, props);
    },
  };
});

function inspection(patch: Partial<RelayInspection> = {}): RelayInspection {
  return {
    adapter: 'new-api',
    provider: {
      type: 'new-api',
      name: 'Detected Relay',
      baseUrl: 'https://relay.example.com',
      version: 'v1',
      confidence: 1,
    },
    billing: {
      supported: true,
      currency: 'USD',
      remaining: 8,
      used: 2,
      total: 10,
    },
    key: { valid: true },
    capabilities: { models: true, balance: true },
    latencyMs: 12,
    ...patch,
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockInspect.mockReset();
  mockRelayInfo.mockReset();
  mockFields.clear();
  mockButtons.clear();
  mockServices = services;
  mockView = {
    account: {
      id: 'relay-1',
      providerId: 'relay',
      label: 'My relay',
      authMethod: 'apiKey',
      sortOrder: 0,
      createdAt: 1,
    },
    meta: providerById('relay'),
    source: 'auto',
    snapshot: null,
    health: null,
  };
  for (const mock of [
    mockAdd,
    mockRemove,
    mockUpdate,
    mockSave,
    mockHealth,
    mockMeta,
    mockInvalidate,
  ])
    mock.mockResolvedValue(undefined);
  mockRelayInfo.mockResolvedValue({});
  mockFetch.mockResolvedValue({ ok: true });
  mockInspect.mockImplementation(async (options) => {
    await options.fetch('https://relay.example.com/probe');
    return inspection();
  });
  jest.spyOn(global, 'fetch').mockImplementation(mockFetch);
});
afterEach(() => jest.restoreAllMocks());

async function fillAndDetect(component: React.ReactElement = <AddRelayScreen />) {
  await render(component);
  await fireEvent.changeText(screen.getByLabelText('Site address'), 'https://relay.example.com');
  await fireEvent.changeText(screen.getByLabelText('API key'), '  sk-test  ');
  await fireEvent.press(screen.getByText('Detect'));
}

it('detects and adds a relay, preserving its user ID, adapter, snapshot and metadata', async () => {
  await render(<AddRelayScreen />);
  await fireEvent.press(screen.getByText('Account-wide balance'));
  await fireEvent.changeText(screen.getByLabelText('User ID (optional)'), ' 42 ');
  await fireEvent.press(screen.getByText('Account-wide balance'));
  expect(screen.queryByLabelText('User ID (optional)')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Site address'), 'https://relay.example.com');
  await fireEvent.changeText(screen.getByLabelText('API key'), '  sk-test  ');
  await fireEvent.press(screen.getByText('Detect'));
  expect(screen.getByText('Detected Relay')).toBeTruthy();
  expect(mockFetch).toHaveBeenCalledWith('https://relay.example.com/probe');
  await fireEvent.changeText(screen.getByLabelText('Name'), '  Work relay  ');
  await fireEvent.press(screen.getByText('Add'));
  expect(mockAdd).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'relay-1', label: 'Work relay' }),
    {
      type: 'apiKey',
      key: 'sk-test',
      baseUrl: 'https://relay.example.com',
      adapter: 'new-api',
      userId: '42',
    },
  );
  expect(mockSave).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 'relay-1', providerId: 'relay' }),
  );
  expect(mockMeta).toHaveBeenCalledWith(
    services.repos,
    'relay-1',
    expect.objectContaining({ version: 'v1', latencyMs: 12, type: 'new-api' }),
  );
  expect(mockHealth).toHaveBeenCalled();
  expect(mockDismiss).toHaveBeenCalledTimes(1);
});

it.each(['add', 'snapshot'])('rolls back a relay after a %s storage failure', async (stage) => {
  (stage === 'add' ? mockAdd : mockSave).mockRejectedValueOnce(new Error('disk'));
  if (stage === 'snapshot') mockRemove.mockRejectedValueOnce(new Error('still disk'));
  await fillAndDetect();
  await fireEvent.changeText(screen.getByLabelText('Name'), '   ');
  await fireEvent.press(screen.getByText('Add'));
  expect(screen.getByText('Could not save the account. Please try again.')).toBeTruthy();
  expect(mockAdd.mock.calls[0][0].label).toBe('Detected Relay');
  if (stage === 'snapshot') expect(mockRemove).toHaveBeenCalledWith('relay-1');
  else expect(mockRemove).not.toHaveBeenCalled();
  expect(mockDismiss).not.toHaveBeenCalled();
});

it.each(['https://bad url', 'http://example.com'])(
  'rejects the invalid or insecure address %s before sending the key',
  async (url) => {
    await render(<AddRelayScreen />);
    await fireEvent.changeText(screen.getByLabelText('Site address'), url);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'secret');
    await fireEvent.press(screen.getByText('Detect'));
    expect(
      screen.getByText(
        url.startsWith('http:')
          ? 'Use https://. Plain http:// is only allowed for addresses on your own network.'
          : 'Enter a valid address, e.g. https://api.example.com',
      ),
    ).toBeTruthy();
    expect(mockInspect).not.toHaveBeenCalled();
  },
);

it('shows network failure without exposing request details', async () => {
  mockInspect.mockRejectedValueOnce(new Error('secret key'));
  await fillAndDetect();
  expect(screen.getByText('Could not reach this address.')).toBeTruthy();
  expect(screen.queryByText('secret key')).toBeNull();
});

it.each([false, null, true])('renders rejected, unchecked and accepted keys: %s', async (valid) => {
  mockInspect.mockResolvedValueOnce(inspection({ key: { valid }, billing: { supported: false } }));
  await fillAndDetect();
  expect(
    screen.getByText(
      valid === false
        ? /⊘ The key was rejected\./
        : valid
          ? /● Key is valid/
          : /○ Key could not be checked/,
    ),
  ).toBeTruthy();
  expect(
    screen.getByText('This site does not expose a balance for this key, so it cannot be tracked.'),
  ).toBeTruthy();
  expect(screen.queryByText('Add')).toBeNull();
});

it('renders unlimited balances, unknown software and absent billing fields', async () => {
  mockInspect.mockResolvedValueOnce(
    inspection({
      provider: {
        type: 'unknown',
        name: 'Unknown relay',
        baseUrl: 'https://relay.example.com',
        confidence: 0,
      },
      billing: { supported: true, unlimited: true },
      capabilities: { models: false, balance: true },
    }),
  );
  await fillAndDetect();
  expect(screen.getByText(/Unrecognised software/)).toBeTruthy();
  expect(screen.getByText('Unlimited')).toBeTruthy();
  expect(screen.getByText('—')).toBeTruthy();
  expect(screen.queryByText(/OpenAI compatible/)).toBeNull();
  expect(screen.queryByText('Total')).toBeNull();
});

it.each(['resolve', 'reject'])(
  'discards a %s detection whose inputs changed while the request was queued',
  async (outcome) => {
    let resolve!: (v: RelayInspection) => void;
    let reject!: (e: Error) => void;
    mockInspect.mockImplementationOnce(
      () =>
        new Promise((r, j) => {
          resolve = r;
          reject = j;
        }),
    );
    await fillAndDetect();
    await act(() => mockFields.get('API key')!.onChangeText('replacement-key'));
    await act(async () =>
      outcome === 'resolve' ? resolve(inspection()) : reject(new Error('old request')),
    );
    expect(screen.queryByText('Detected Relay')).toBeNull();
    expect(screen.queryByText('Could not reach this address.')).toBeNull();
  },
);

it('invalidates an existing preview when the address changes', async () => {
  await fillAndDetect();
  expect(screen.getByText('Add')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Site address'), 'https://other.example.com');
  expect(screen.queryByText('Add')).toBeNull();
  expect(screen.queryByLabelText('Name')).toBeNull();
});

it.each([false, true])(
  'updates an existing relay and reports storage failure: %s',
  async (failure) => {
    if (failure) mockUpdate.mockRejectedValueOnce(new Error('disk'));
    mockRelayInfo.mockResolvedValueOnce({
      baseUrl: 'https://relay.example.com',
      userId: '17',
    });
    await render(<ReconnectScreen />);
    await waitFor(() =>
      expect(screen.getByLabelText('Site address').props.value).toBe('https://relay.example.com'),
    );
    await fireEvent.press(screen.getByText('Account-wide balance'));
    expect(screen.queryByLabelText('User ID (optional)')).toBeNull();
    await fireEvent.press(screen.getByText('Account-wide balance'));
    expect(screen.getByLabelText('User ID (optional)').props.value).toBe('17');
    await fireEvent.changeText(screen.getByLabelText('User ID (optional)'), ' 42 ');
    await fireEvent.changeText(screen.getByLabelText('API key'), 'new-key');
    await fireEvent.press(screen.getByText('Detect'));
    await fireEvent.press(screen.getByText('Update'));
    expect(mockUpdate).toHaveBeenCalledWith(
      'relay-1',
      expect.objectContaining({ userId: '42', key: 'new-key' }),
      { authMethod: 'apiKey', clearHistory: false },
    );
    if (failure) {
      expect(screen.getByText('Could not update the connection. Please try again.')).toBeTruthy();
      expect(mockBack).not.toHaveBeenCalled();
    } else expect(mockBack).toHaveBeenCalledTimes(1);
  },
);

it.each([false, null, true])(
  'reconnection previews key status %s and unlimited or unsupported balances',
  async (valid) => {
    mockInspect.mockResolvedValueOnce(
      inspection({
        provider: {
          type: 'unknown',
          name: 'Unknown relay',
          baseUrl: 'https://relay.example.com',
          confidence: 0,
        },
        key: { valid },
        billing: valid ? { supported: true, unlimited: true } : { supported: false },
        capabilities: { balance: false, models: false },
      }),
    );
    await fillAndDetect(<ReconnectScreen />);
    expect(
      screen.getByText(
        valid === false
          ? /⊘ The key was rejected\./
          : valid
            ? /● Key is valid/
            : /○ Key could not be checked/,
      ),
    ).toBeTruthy();
    if (valid) expect(screen.getByText('Unlimited')).toBeTruthy();
    else expect(screen.queryByText('Update')).toBeNull();
  },
);

it('discards prefilled relay information after the account screen unmounts', async () => {
  let resolve!: (v: { baseUrl: string }) => void;
  mockRelayInfo.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { unmount } = await render(<ReconnectScreen />);
  await unmount();
  await act(async () => resolve({ baseUrl: 'https://late.example.com' }));
  expect(mockInspect).not.toHaveBeenCalled();
});

it('permits manual reconnection after stored relay information cannot be loaded', async () => {
  mockRelayInfo.mockRejectedValueOnce(new Error('keychain unavailable'));
  const { rerender } = await render(<ReconnectScreen />);
  expect(mockRelayInfo).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Site address').props.value).toBe('');
  mockServices = { ...services };
  await rerender(<ReconnectScreen />);
  expect(mockRelayInfo).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText('Site address'), 'https://relay.example.com');
  await fireEvent.changeText(screen.getByLabelText('API key'), 'manual-key');
  await fireEvent.press(screen.getByText('Detect'));
  await fireEvent.press(screen.getByText('Update'));
  expect(mockUpdate).toHaveBeenCalledWith(
    'relay-1',
    expect.objectContaining({ key: 'manual-key', baseUrl: 'https://relay.example.com' }),
    { authMethod: 'apiKey', clearHistory: false },
  );
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it('handles a failed relay prefill after unmount without affecting the next screen', async () => {
  let reject!: (error: Error) => void;
  mockRelayInfo.mockImplementationOnce(
    () =>
      new Promise((_, rejectRequest) => {
        reject = rejectRequest;
      }),
  );
  const { unmount } = await render(<ReconnectScreen />);
  await unmount();
  const errors = jest.spyOn(console, 'error');
  await act(async () => reject(new Error('late keychain failure')));
  expect(errors).not.toHaveBeenCalled();
  expect(mockInspect).not.toHaveBeenCalled();
  mockRelayInfo.mockResolvedValueOnce({ baseUrl: 'https://current.example.com' });
  await render(<ReconnectScreen />);
  expect(screen.getByLabelText('Site address').props.value).toBe('https://current.example.com');
  expect(mockRelayInfo).toHaveBeenCalledTimes(2);
});

it.each(['https://bad url', 'http://example.com', 'https://relay.example.com'])(
  'handles reconnect detection failure for %s',
  async (url) => {
    mockInspect.mockRejectedValueOnce(new Error('network'));
    await render(<ReconnectScreen />);
    await fireEvent.changeText(screen.getByLabelText('Site address'), url);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'secret');
    await fireEvent.press(screen.getByText('Detect'));
    expect(
      screen.getByText(
        url === 'https://relay.example.com'
          ? 'Could not reach this address.'
          : url.startsWith('http:')
            ? 'Use https://. Plain http:// is only allowed for addresses on your own network.'
            : 'Enter a valid address, e.g. https://api.example.com',
      ),
    ).toBeTruthy();
  },
);

it.each(['resolve', 'reject'])(
  'ignores stale reconnect detection completion: %s',
  async (outcome) => {
    let resolve!: (v: RelayInspection) => void;
    let reject!: (e: Error) => void;
    mockInspect.mockImplementationOnce(
      () =>
        new Promise((r, j) => {
          resolve = r;
          reject = j;
        }),
    );
    await fillAndDetect(<ReconnectScreen />);
    await act(() =>
      mockFields.get('Site address')!.onChangeText('https://replacement.example.com'),
    );
    await act(async () =>
      outcome === 'resolve' ? resolve(inspection()) : reject(new Error('old')),
    );
    expect(screen.queryByText('Detected Relay')).toBeNull();
    expect(screen.queryByText('Could not reach this address.')).toBeNull();
  },
);

it.each(['add', 'update'])('ignores a queued %s callback while saving', async (action) => {
  let finish!: () => void;
  const operation = action === 'add' ? mockAdd : mockUpdate;
  operation.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await fillAndDetect(action === 'add' ? <AddRelayScreen /> : <ReconnectScreen />);
  const title = action === 'add' ? 'Add' : 'Update';
  let saved!: Promise<void>;
  await act(() => {
    saved = mockButtons.get(title)!.onPress();
  });
  expect(operation).toHaveBeenCalledTimes(1);
  await act(async () => {
    await mockButtons.get(title)!.onPress();
  });
  expect(operation).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish();
    await saved;
  });
  expect(mockSave).toHaveBeenCalledTimes(1);
  expect(action === 'add' ? mockDismiss : mockBack).toHaveBeenCalledTimes(1);
});
