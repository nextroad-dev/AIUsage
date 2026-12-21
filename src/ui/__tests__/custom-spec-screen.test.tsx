import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import AddCustomSpecScreen from '@/app/add/custom-spec';
import { CUSTOM_SPEC_TEMPLATES } from '@/providers/custom-spec';
import { fakeFetch } from '@/test-utils/fetch';

const mockAdd = jest.fn(async () => undefined);
const mockRemove = jest.fn(async () => undefined);
const mockSave = jest.fn(async () => undefined);
const mockHealth = jest.fn(async () => undefined);
const mockDismiss = jest.fn();
const mockInvalidate = jest.fn(async () => undefined);
const mockSuccess = jest.fn();
const mockError = jest.fn();
const mockTap = jest.fn();
const mockSelect = jest.fn();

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
  accounts: { add: mockAdd, remove: mockRemove },
  repos: {
    snapshots: { save: mockSave },
    health: { recordSuccess: mockHealth },
    settings: mockSettings,
  },
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ dismissAll: mockDismiss, push: jest.fn(), back: jest.fn() }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('@/components/screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/data/services', () => ({ newId: () => 'new-account' }));
jest.mock('@/data/hooks', () => ({
  keys: { views: ['views'] },
  useServices: () => ({ data: mockServices }),
}));
jest.mock('@/ui/haptics', () => ({
  haptics: {
    tap: (...args: unknown[]) => mockTap(...args),
    select: (...args: unknown[]) => mockSelect(...args),
    refresh: jest.fn(),
    success: (...args: unknown[]) => mockSuccess(...args),
    warning: jest.fn(),
    error: (...args: unknown[]) => mockError(...args),
  },
}));

const BALANCE_URL = 'https://api.example.com/v1/balance';

function balanceFetch() {
  return fakeFetch({
    [BALANCE_URL]: { json: { data: { balance: 12.5 } } },
  });
}

describe('AddCustomSpecScreen', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    settings.clear();
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('prefills a starter template, switches templates and validates JSON live', async () => {
    await render(<AddCustomSpecScreen />);
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByLabelText('API key')).toBeTruthy();
    expect(screen.getByLabelText('Name').props.placeholder).toBe('My API');

    const editor = screen.getByLabelText('Spec JSON');
    expect(editor.props.value).toContain(BALANCE_URL);
    expect(screen.queryByText(CUSTOM_SPEC_TEMPLATES[0].description)).toBeNull();
    expect(screen.queryByText(/Send an API key to your own JSON endpoint/)).toBeNull();
    expect(screen.queryByText(/Stored in the device Keychain/)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Balance', checked: true })).toBeTruthy();

    await fireEvent.press(screen.getByRole('radio', { name: 'Quota', checked: false }));
    expect(screen.getByLabelText('Spec JSON').props.value).toContain(
      'https://api.example.com/v1/quota',
    );
    expect(screen.queryByText(CUSTOM_SPEC_TEMPLATES[1].description)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Quota', checked: true })).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-test');
    await fireEvent.changeText(screen.getByLabelText('Spec JSON'), '{"auth": ');
    expect(screen.getByText(/not valid JSON/i)).toBeTruthy();
    await fireEvent.press(screen.getByText('Check and add'));
    await waitFor(() => expect(mockError).toHaveBeenCalled());
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('rejects a plain http:// public URL before making any request', async () => {
    const f = fakeFetch({});
    global.fetch = f.fetch;
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'My Service');
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-test');
    await fireEvent.changeText(
      screen.getByLabelText('Spec JSON'),
      CUSTOM_SPEC_TEMPLATES[0].json.replace(BALANCE_URL, 'http://api.example.com/v1/balance'),
    );
    expect(screen.getByText(/plain http:\/\/ is only allowed/i)).toBeTruthy();
    await fireEvent.press(screen.getByText('Check and add'));
    await waitFor(() => expect(mockError).toHaveBeenCalled());
    expect(f.calls).toHaveLength(0);
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('checks the key, saves the account, spec and snapshot, then closes the screen', async () => {
    const f = balanceFetch();
    global.fetch = f.fetch;
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'My Service');
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-secret');
    await fireEvent.changeText(
      screen.getByLabelText('Spec JSON'),
      CUSTOM_SPEC_TEMPLATES[0].json.replace(BALANCE_URL, `  ${BALANCE_URL} `),
    );
    await fireEvent.press(screen.getByText('Check and add'));

    await waitFor(() => expect(mockDismiss).toHaveBeenCalled());
    expect(f.calls[0].url).toBe(BALANCE_URL);
    expect(f.calls[0].headers.Authorization).toBe('Bearer sk-secret');
    expect(mockAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'new-account',
        providerId: 'custom-spec',
        label: 'My Service',
        authMethod: 'apiKey',
      }),
      { type: 'apiKey', key: 'sk-secret' },
    );
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'new-account',
        providerId: 'custom-spec',
        status: { type: 'ok' },
        meters: [
          expect.objectContaining({
            id: 'balance',
            kind: { type: 'balance', value: 12.5, unit: 'USD' },
          }),
        ],
      }),
    );
    const stored = JSON.parse(settings.get('custom-specs') ?? '{}') as Record<
      string,
      { id: string; requests: { url: string }[] }
    >;
    expect(stored['new-account'].id).toBe('custom-spec');
    expect(stored['new-account'].requests[0].url).toBe(BALANCE_URL);
    expect(mockHealth).toHaveBeenCalledWith('new-account', expect.any(Number));
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['views'] });
    expect(mockSuccess).toHaveBeenCalled();
  });

  it('falls back to the template name when no name is typed', async () => {
    global.fetch = balanceFetch().fetch;
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-secret');
    await fireEvent.press(screen.getByText('Check and add'));
    await waitFor(() =>
      expect(mockAdd).toHaveBeenCalledWith(expect.objectContaining({ label: 'My API' }), {
        type: 'apiKey',
        key: 'sk-secret',
      }),
    );
  });

  it('shows a rejected key without saving anything', async () => {
    global.fetch = fakeFetch({ [BALANCE_URL]: { status: 401 } }).fetch;
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-bad');
    await fireEvent.press(screen.getByText('Check and add'));

    await waitFor(() => expect(screen.getByText('Could not add this account')).toBeTruthy());
    expect(
      screen.getByText('The credential was rejected. Re-enter or re-authorize this account.'),
    ).toBeTruthy();
    expect(mockError).toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it('reports an unrecognised response as unsupported', async () => {
    global.fetch = fakeFetch({ [BALANCE_URL]: { json: { data: {} } } }).fetch;
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-ok');
    await fireEvent.press(screen.getByText('Check and add'));

    await waitFor(() => expect(screen.getByText('Could not add this account')).toBeTruthy());
    expect(
      screen.getByText(
        'The key was accepted but the response was not recognized. The service may have changed, or this key type has no usage data.',
      ),
    ).toBeTruthy();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('rolls back the account and stored spec when saving the snapshot fails', async () => {
    global.fetch = balanceFetch().fetch;
    mockSave.mockRejectedValueOnce(new Error('disk full'));
    await render(<AddCustomSpecScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'My Service');
    await fireEvent.changeText(screen.getByLabelText('API key'), 'sk-secret');
    await fireEvent.press(screen.getByText('Check and add'));

    await waitFor(() =>
      expect(screen.getByText('Could not save the account. Please try again.')).toBeTruthy(),
    );
    expect(mockAdd).toHaveBeenCalled();
    expect(mockRemove).toHaveBeenCalledWith('new-account');
    const stored = JSON.parse(settings.get('custom-specs') ?? '{}') as Record<string, unknown>;
    expect(stored).not.toHaveProperty('new-account');
    expect(mockDismiss).not.toHaveBeenCalled();
    expect(mockError).toHaveBeenCalled();
  });
});
