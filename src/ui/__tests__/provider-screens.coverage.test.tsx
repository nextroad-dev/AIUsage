import { act, fireEvent, render, screen } from "@testing-library/react-native";

import AddProviderScreen from "@/app/add/[providerId]";
import ReconnectScreen from "@/app/reconnect/[id]";
import type { Credential, UsageSnapshot } from "@/core/types";
import type { AccountView } from "@/data/summary";
import { providerById } from "@/providers/registry";

let mockParams: { providerId?: string; reconnect?: string; id?: string };
let mockView: AccountView | undefined;
let mockLoading = false;
let mockLoopback = true;
let mockCredentialCallback: (cred: Credential) => Promise<void>;
const mockValidate = jest.fn();
const mockAdd = jest.fn();
const mockReplace = jest.fn();
const mockUpdate = jest.fn();
const mockSave = jest.fn();
const mockHealth = jest.fn();
const mockRemove = jest.fn();
const mockLoad = jest.fn();
const mockInvalidate = jest.fn();
const mockBack = jest.fn();
const mockDismiss = jest.fn();
const mockButtons = new Map<string, { onPress: () => Promise<void> }>();
const mockSegments = new Map<string, { onChange: (value: string) => void }>();
const services = {
  accounts: {
    add: mockAdd,
    replaceCredential: mockReplace,
    updateCredential: mockUpdate,
    remove: mockRemove,
  },
  credentials: { load: mockLoad },
  repos: {
    snapshots: { save: mockSave },
    health: { recordSuccess: mockHealth },
  },
};
let mockServices: typeof services | undefined = services;
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: mockBack, dismissAll: mockDismiss }),
}));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock("@/components/screen", () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/hooks/use-theme", () => ({
  useTheme: () => jest.requireActual("@/constants/theme").Colors.light,
}));
jest.mock("@/authkit/loopback", () => ({
  isLoopbackAvailable: () => mockLoopback,
}));
jest.mock("@/data/hooks", () => ({
  keys: { views: ["views"], view: (id: string) => ["view", id] },
  useServices: () => ({ data: mockServices }),
  useAccountView: () => ({ data: mockView, isLoading: mockLoading }),
}));
jest.mock("@/data/services", () => ({ newId: () => "account" }));
jest.mock("@/providers/service", () => ({
  ...jest.requireActual("@/providers/service"),
  validateCredential: (...args: unknown[]) => mockValidate(...args),
}));
jest.mock("@/ui/browser-sign-in", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    BrowserSignInPanel: ({
      provider,
      onCredential,
    }: {
      provider: string;
      onCredential: typeof mockCredentialCallback;
    }) => {
      mockCredentialCallback = onCredential;
      return <Text>{`Browser ${provider}`}</Text>;
    },
  };
});
jest.mock("@/ui/device-sign-in", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    DeviceSignInPanel: ({
      flow,
      onCredential,
    }: {
      flow: string;
      onCredential: typeof mockCredentialCallback;
    }) => {
      mockCredentialCallback = onCredential;
      return <Text>{`Device ${flow}`}</Text>;
    },
  };
});
jest.mock("@/ui/controls", () => {
  const actual = jest.requireActual("@/ui/controls");
  const React = jest.requireActual("react");
  return {
    ...actual,
    Button: (props: { title: string; onPress: () => Promise<void> }) => {
      mockButtons.set(props.title, props);
      return React.createElement(actual.Button, props);
    },
    Segmented: (props: {
      label?: string;
      options: { value: string }[];
      onChange: (v: string) => void;
    }) => {
      mockSegments.set(props.label ?? "mode", props);
      return React.createElement(actual.Segmented, props);
    },
  };
});
const snapshot = (): UsageSnapshot => ({
  accountId: "validation",
  providerId: mockParams.providerId ?? mockView?.account.providerId ?? "codex",
  fetchedAt: "2026-10-06T12:00:00Z",
  status: { type: "ok" },
  meters: [
    {
      id: "window",
      label: "Window",
      kind: { type: "percent", used: 0.5 },
      scope: { type: "model", name: "Model A" },
    },
    {
      id: "overall",
      label: "Overall",
      kind: { type: "percent", used: 0.2 },
      scope: { type: "overall" },
    },
  ],
});
function view(
  providerId: string,
  authMethod: AccountView["account"]["authMethod"] = "apiKey",
): AccountView {
  return {
    account: {
      id: "account",
      providerId,
      label: "Existing",
      authMethod,
      sortOrder: 0,
      createdAt: 1,
    },
    meta: providerById(providerId),
    snapshot: null,
    health: null,
    source: "auto",
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockValidate.mockReset();
  mockButtons.clear();
  mockSegments.clear();
  mockParams = { providerId: "codex", id: "account" };
  mockView = undefined;
  mockLoading = false;
  mockLoopback = true;
  mockServices = services;
  for (const mock of [
    mockAdd,
    mockReplace,
    mockUpdate,
    mockSave,
    mockHealth,
    mockRemove,
    mockInvalidate,
  ])
    mock.mockResolvedValue(undefined);
  mockLoad.mockResolvedValue({
    type: "apiKey",
    key: "old",
    baseUrl: "https://relay.example.com",
    adapter: "new-api",
  });
  mockValidate.mockImplementation(async (_provider, _credential, context) => {
    expect(context.now()).toBeInstanceOf(Date);
    return { ok: true, snapshot: snapshot() };
  });
});

it("handles unknown providers and loading, missing and historical reconnect accounts", async () => {
  mockParams.providerId = "missing-provider";
  const { rerender } = await render(<AddProviderScreen />);
  expect(screen.getByText("Unknown provider.")).toBeTruthy();
  mockLoading = true;
  await rerender(<ReconnectScreen />);
  expect(screen.getByText("Loading…")).toBeTruthy();
  mockLoading = false;
  await rerender(<ReconnectScreen />);
  expect(screen.getByText("This account no longer exists.")).toBeTruthy();
  mockView = { ...view("codex"), source: "legacy" };
  await rerender(<ReconnectScreen />);
  expect(screen.getByText("This account cannot be updated here.")).toBeTruthy();
  mockView = view("cursor");
  await rerender(<ReconnectScreen />);
  expect(screen.getByText("This account cannot be updated here.")).toBeTruthy();
});

it.each(["codex", "openrouter", "antigravity"])(
  "adds a browser-authenticated %s account",
  async (provider) => {
    mockParams.providerId = provider;
    await render(<AddProviderScreen />);
    expect(screen.getByText(`Browser ${provider}`)).toBeTruthy();
    const credential: Credential =
      provider === "openrouter"
        ? { type: "apiKey", key: "issued" }
        : { type: "oauth", accessToken: "issued" };
    await act(async () => mockCredentialCallback(credential));
    expect(mockAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: provider,
        authMethod: "oauthPkce",
      }),
      credential,
    );
    expect(mockDismiss).toHaveBeenCalled();
  },
);

it.each(["codex", "copilot"])(
  "adds a device-authenticated %s account",
  async (provider) => {
    mockParams.providerId = provider;
    mockLoopback = false;
    await render(<AddProviderScreen />);
    expect(
      screen.getByText(
        provider === "codex" ? "Device codexDevice" : "Device githubDevice",
      ),
    ).toBeTruthy();
    await act(async () =>
      mockCredentialCallback({ type: "oauth", accessToken: "device-token" }),
    );
    expect(mockAdd).toHaveBeenCalledWith(
      expect.objectContaining({ authMethod: "deviceCode" }),
      expect.objectContaining({ accessToken: "device-token" }),
    );
  },
);

it.each(["antigravity", "openrouter"])(
  "explains missing browser support for %s",
  async (provider) => {
    mockParams.providerId = provider;
    mockLoopback = false;
    await render(<AddProviderScreen />);
    expect(
      screen.getByText(
        provider === "antigravity"
          ? "This provider has no supported OAuth or API-key usage connection."
          : "Browser sign-in is not in this build. Use an API key, or install the current development build to sign in through the browser.",
      ),
    ).toBeTruthy();
  },
);

it("switches Copilot to token entry, trims credentials and defaults an empty name", async () => {
  mockParams.providerId = "copilot";
  await render(<AddProviderScreen />);
  await fireEvent.press(screen.getByText("Token"));
  expect(screen.getByPlaceholderText("github_pat_…")).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText("Name"), " ");
  await fireEvent.changeText(screen.getByLabelText("GitHub token"), " token ");
  await fireEvent.press(screen.getByText("Check and add"));
  expect(mockAdd).toHaveBeenCalledWith(
    expect.objectContaining({ label: "GitHub Copilot", authMethod: "apiKey" }),
    { type: "apiKey", key: "token" },
  );
});

it("changes a regional key provider and refuses region changes while saving", async () => {
  mockParams.providerId = "minimax";
  let resolve!: (r: { ok: true; snapshot: UsageSnapshot }) => void;
  mockValidate.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await render(<AddProviderScreen />);
  await act(() => mockSegments.get("Region")!.onChange("global"));
  await fireEvent.changeText(screen.getByLabelText("API key"), "key");
  await fireEvent.press(screen.getByText("Check and add"));
  await act(() => mockSegments.get("Region")!.onChange("cn"));
  await act(async () => resolve({ ok: true, snapshot: snapshot() }));
  expect(mockValidate.mock.calls[0][2].region).toBe("global");
  expect(mockAdd.mock.calls[0][0].region).toBe("global");
});

it("rejects unsupported credentials and duplicate native callbacks without persisting", async () => {
  let resolve!: (r: { ok: true; snapshot: UsageSnapshot }) => void;
  mockValidate.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await render(<AddProviderScreen />);
  await act(async () =>
    mockCredentialCallback({ type: "apiKey", key: "wrong-kind" }),
  );
  expect(mockValidate).not.toHaveBeenCalled();
  const callback = mockCredentialCallback;
  await act(() => {
    void callback({ type: "oauth", accessToken: "first" });
  });
  await act(async () => callback({ type: "oauth", accessToken: "duplicate" }));
  expect(mockValidate).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ ok: true, snapshot: snapshot() }));
  expect(mockAdd).toHaveBeenCalledTimes(1);
});

it("does not validate before storage is available", async () => {
  mockServices = undefined;
  await render(<AddProviderScreen />);
  await act(async () =>
    mockCredentialCallback({ type: "oauth", accessToken: "token" }),
  );
  expect(mockValidate).not.toHaveBeenCalled();
});

it.each(["missing", "different", "matching"])(
  "checks the targeted reconnect account: %s",
  async (state) => {
    mockParams = { providerId: "openrouter", reconnect: "account" };
    mockView =
      state === "missing"
        ? undefined
        : view(state === "different" ? "codex" : "openrouter");
    await render(<AddProviderScreen />);
    await act(async () =>
      mockCredentialCallback({ type: "apiKey", key: "issued" }),
    );
    if (state === "matching") {
      expect(mockReplace).toHaveBeenCalledWith(
        "account",
        "oauthPkce",
        { type: "apiKey", key: "issued" },
        expect.any(Object),
      );
      expect(mockBack).toHaveBeenCalled();
    } else expect(mockValidate).not.toHaveBeenCalled();
  },
);

it.each(["valid", "wrong-type", "missing-address"])(
  "preserves a relay address during legacy route reconnection: %s",
  async (state) => {
    mockParams = { providerId: "relay", reconnect: "account" };
    mockView = view("relay");
    if (state === "wrong-type")
      mockLoad.mockResolvedValueOnce({ type: "oauth", accessToken: "old" });
    if (state === "missing-address")
      mockLoad.mockResolvedValueOnce({ type: "apiKey", key: "old" });
    await render(<AddProviderScreen />);
    await fireEvent.changeText(screen.getByLabelText("API key"), "new");
    await fireEvent.press(screen.getByText("Check and reconnect"));
    if (state === "valid")
      expect(mockReplace).toHaveBeenCalledWith(
        "account",
        "apiKey",
        expect.objectContaining({
          baseUrl: "https://relay.example.com",
          adapter: "new-api",
        }),
        expect.any(Object),
      );
    else {
      expect(mockValidate).not.toHaveBeenCalled();
      expect(
        screen.getByText("Could not save the account. Please try again."),
      ).toBeTruthy();
    }
  },
);

it("explains an identity mismatch without saving the wrong account", async () => {
  mockAdd.mockRejectedValueOnce(
    new Error("The signed-in account does not match."),
  );
  await render(<AddProviderScreen />);
  await act(async () =>
    mockCredentialCallback({ type: "oauth", accessToken: "token" }),
  );
  expect(
    screen.getByText(
      "The signed-in account does not match the existing account.",
    ),
  ).toBeTruthy();
});

it.each(["codex", "antigravity", "openrouter", "copilot"])(
  "reconnects %s using its saved sign-in method",
  async (provider) => {
    mockView = view(
      provider,
      provider === "copilot" ? "deviceCode" : "oauthPkce",
    );
    await render(<ReconnectScreen />);
    const credential: Credential =
      provider === "openrouter"
        ? { type: "apiKey", key: "new-key" }
        : { type: "oauth", accessToken: "new-token" };
    await act(async () => mockCredentialCallback(credential));
    expect(mockUpdate).toHaveBeenCalledWith(
      "account",
      credential,
      expect.objectContaining({
        authMethod: provider === "copilot" ? "deviceCode" : "oauthPkce",
        clearHistory: false,
      }),
    );
  },
);

it.each(["antigravity", "openrouter", "codex"])(
  "offers the available reconnect fallback when browser support is missing for %s",
  async (provider) => {
    mockLoopback = false;
    mockView = view(provider);
    await render(<ReconnectScreen />);
    if (provider === "codex")
      expect(screen.getByText("Device codexDevice")).toBeTruthy();
    else
      expect(
        screen.getByText(/Browser sign-in is not in this build/),
      ).toBeTruthy();
  },
);

it("uses regional key reconnection, clears requested history and reports save errors", async () => {
  mockView = {
    ...view("minimax"),
    account: { ...view("minimax").account, region: "cn" },
  };
  mockUpdate.mockRejectedValueOnce(new Error("disk"));
  await render(<ReconnectScreen />);
  await act(() => mockSegments.get("Region")!.onChange("global"));
  await fireEvent.changeText(screen.getByLabelText("API key"), "key");
  await fireEvent(
    screen.getByLabelText("Start fresh history"),
    "valueChange",
    true,
  );
  await fireEvent.press(screen.getByText("Check and update"));
  expect(mockUpdate).toHaveBeenCalledWith(
    "account",
    { type: "apiKey", key: "key" },
    { authMethod: "apiKey", region: "global", clearHistory: true },
  );
  expect(
    screen.getByText("Could not update the connection. Please try again."),
  ).toBeTruthy();
  expect(mockBack).not.toHaveBeenCalled();
});

it("changes Copilot reconnect mode from device to a GitHub token", async () => {
  mockView = view("copilot", "deviceCode");
  await render(<ReconnectScreen />);
  await fireEvent.press(screen.getByText("Token"));
  expect(screen.getByPlaceholderText("github_pat_…")).toBeTruthy();
  await fireEvent.changeText(
    screen.getByLabelText("GitHub token"),
    "new-token",
  );
  await fireEvent.press(screen.getByText("Check and update"));
  expect(mockUpdate).toHaveBeenCalledWith(
    "account",
    { type: "apiKey", key: "new-token" },
    expect.objectContaining({ authMethod: "apiKey" }),
  );
});

it("selects the first mode option after route metadata finishes loading", async () => {
  mockParams.providerId = "unknown";
  const { rerender } = await render(<AddProviderScreen />);
  mockParams.providerId = "openrouter";
  await rerender(<AddProviderScreen />);
  expect(
    screen.getByRole("radio", { name: "Sign in" }).props.accessibilityState
      .checked,
  ).toBe(true);
});

it("selects the first reconnect mode option after an unsupported mode loses its native restriction", async () => {
  mockLoopback = false;
  mockView = view("antigravity", "oauthPkce");
  const { rerender } = await render(<ReconnectScreen />);
  mockView = view("copilot", "deviceCode");
  await rerender(<ReconnectScreen />);
  expect(
    screen.getByRole("radio", { name: "Sign in" }).props.accessibilityState
      .checked,
  ).toBe(true);
});

it("defaults a newly loaded regional provider and supports metadata without a discovery hint", async () => {
  const meta = providerById("minimax")!;
  const hint = meta.discoveryHint;
  delete meta.discoveryHint;
  try {
    mockParams.providerId = "unknown";
    const { rerender } = await render(<AddProviderScreen />);
    mockParams.providerId = "openrouter";
    await rerender(<AddProviderScreen />);
    await act(() => mockSegments.get("mode")!.onChange("key"));
    mockParams.providerId = "minimax";
    await rerender(<AddProviderScreen />);
    expect(screen.getByText("Region")).toBeTruthy();
  } finally {
    meta.discoveryHint = hint;
  }
});

it("defaults a newly added region on an existing reconnect panel", async () => {
  mockView = view("poe");
  const { rerender } = await render(<ReconnectScreen />);
  mockView = view("minimax");
  await rerender(<ReconnectScreen />);
  expect(screen.getByText("Region")).toBeTruthy();
});

it("ignores mode changes submitted while a browser credential is saving", async () => {
  mockParams.providerId = "openrouter";
  let resolve!: (value: { ok: true; snapshot: UsageSnapshot }) => void;
  mockValidate.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await render(<AddProviderScreen />);
  await act(() => {
    void mockCredentialCallback({ type: "apiKey", key: "key" });
  });
  await act(() => mockSegments.get("mode")!.onChange("key"));
  expect(screen.getByText("Browser openrouter")).toBeTruthy();
  await act(async () => resolve({ ok: true, snapshot: snapshot() }));
  expect(mockAdd).toHaveBeenCalledTimes(1);
});

it("guards duplicate, unsupported and unavailable reconnect callbacks", async () => {
  mockView = view("openrouter", "oauthPkce");
  let resolve!: (value: { ok: true; snapshot: UsageSnapshot }) => void;
  mockValidate.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { rerender } = await render(<ReconnectScreen />);
  await act(async () =>
    mockCredentialCallback({ type: "oauth", accessToken: "wrong-type" }),
  );
  expect(mockValidate).not.toHaveBeenCalled();
  const callback = mockCredentialCallback;
  await act(() => {
    void callback({ type: "apiKey", key: "key" });
  });
  await act(async () => callback({ type: "apiKey", key: "duplicate" }));
  await act(() => mockSegments.get("mode")!.onChange("key"));
  expect(screen.getByText("Browser openrouter")).toBeTruthy();
  expect(mockValidate).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ ok: true, snapshot: snapshot() }));
  mockServices = undefined;
  await rerender(<ReconnectScreen />);
  await act(async () => mockCredentialCallback({ type: "apiKey", key: "key" }));
  expect(mockValidate).toHaveBeenCalledTimes(1);
});
