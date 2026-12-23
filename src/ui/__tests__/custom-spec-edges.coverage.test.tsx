import { act, fireEvent, render, screen } from "@testing-library/react-native";

import AddCustomSpecScreen from "@/app/add/custom-spec";
import ReconnectScreen from "@/app/reconnect/[id]";
import { CUSTOM_SPEC_TEMPLATES } from "@/providers/custom-spec";
import { providerById } from "@/providers/registry";
import type { AccountView } from "@/data/summary";
import type { UsageSnapshot } from "@/core/types";

const mockRun = jest.fn();
const mockAdd = jest.fn();
const mockUpdate = jest.fn();
const mockSave = jest.fn();
const mockHealth = jest.fn();
const mockLoadSpec = jest.fn();
const mockSaveSpec = jest.fn();
const mockDeleteSpec = jest.fn();
const mockRemove = jest.fn();
const mockInvalidate = jest.fn();
const mockDismiss = jest.fn();
const mockBack = jest.fn();
const mockError = jest.fn();
const mockButtons = new Map<string, { onPress: () => Promise<void> }>();
let mockPickTemplate: (id: string) => void;
const services = {
  accounts: { add: mockAdd, updateCredential: mockUpdate, remove: mockRemove },
  repos: {
    snapshots: { save: mockSave },
    health: { recordSuccess: mockHealth },
  },
};
let mockServices: typeof services | undefined = services;
const mockView: AccountView = {
  account: {
    id: "account",
    providerId: "custom-spec",
    label: "My API",
    authMethod: "apiKey",
    sortOrder: 0,
    createdAt: 1,
  },
  meta: providerById("custom-spec"),
  source: "auto",
  snapshot: null,
  health: null,
};
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "account" }),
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
jest.mock("@/authkit/loopback", () => ({ isLoopbackAvailable: () => true }));
jest.mock("@/data/hooks", () => ({
  keys: { views: ["views"], view: (id: string) => ["view", id] },
  useServices: () => ({ data: mockServices }),
  useAccountView: () => ({ data: mockView }),
}));
jest.mock("@/data/services", () => ({ newId: () => "account" }));
jest.mock("@/core/spec-engine", () => ({
  ...jest.requireActual("@/core/spec-engine"),
  runSpec: (...args: unknown[]) => mockRun(...args),
}));
jest.mock("@/providers/custom-spec", () => ({
  ...jest.requireActual("@/providers/custom-spec"),
  getCustomSpec: (...args: unknown[]) => mockLoadSpec(...args),
  setCustomSpec: (...args: unknown[]) => mockSaveSpec(...args),
  deleteCustomSpec: (...args: unknown[]) => mockDeleteSpec(...args),
}));
jest.mock("@/ui/haptics", () => ({
  haptics: {
    tap: jest.fn(),
    select: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: () => mockError(),
  },
}));
jest.mock("@/ui/controls", () => {
  const actual = jest.requireActual("@/ui/controls");
  const React = jest.requireActual("react");
  return {
    ...actual,
    Button: (props: { title: string; onPress: () => Promise<void> }) => {
      mockButtons.set(props.title, props);
      return React.createElement(actual.Button, props);
    },
    Segmented: (props: { label: string; onChange: (v: string) => void }) => {
      mockPickTemplate = props.onChange;
      return React.createElement(actual.Segmented, props);
    },
  };
});
const snapshot = (): UsageSnapshot => ({
  accountId: "validation",
  providerId: "custom-spec",
  fetchedAt: "2026-10-06T12:00:00Z",
  status: { type: "ok" },
  meters: [
    {
      id: "model",
      label: "Model quota",
      scope: { type: "model", name: "A" },
      kind: { type: "percent", used: 0.2 },
    },
  ],
});
beforeEach(() => {
  jest.clearAllMocks();
  mockRun.mockReset();
  mockLoadSpec.mockReset();
  mockServices = services;
  mockButtons.clear();
  for (const mock of [
    mockAdd,
    mockUpdate,
    mockSave,
    mockHealth,
    mockSaveSpec,
    mockDeleteSpec,
    mockRemove,
    mockInvalidate,
  ])
    mock.mockResolvedValue(undefined);
  mockLoadSpec.mockResolvedValue(JSON.parse(CUSTOM_SPEC_TEMPLATES[0].json));
  mockRun.mockResolvedValue(snapshot());
});

it("ignores invalid or already-selected template callbacks without changing the JSON", async () => {
  await render(<AddCustomSpecScreen />);
  const text = screen.getByLabelText("Spec JSON").props.value;
  await act(() => mockPickTemplate(CUSTOM_SPEC_TEMPLATES[0].id));
  await act(() => mockPickTemplate("missing"));
  expect(screen.getByLabelText("Spec JSON").props.value).toBe(text);
});

it("handles empty JSON and a queued empty-key action before starting a request", async () => {
  await render(<AddCustomSpecScreen />);
  await fireEvent.changeText(screen.getByLabelText("Spec JSON"), "");
  expect(screen.getByLabelText("Name").props.placeholder).toBeUndefined();
  await act(() => mockButtons.get("Check and add")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
  await fireEvent.changeText(
    screen.getByLabelText("Spec JSON"),
    CUSTOM_SPEC_TEMPLATES[0].json,
  );
  await act(() => mockButtons.get("Check and add")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
  expect(mockError).toHaveBeenCalledTimes(2);
});

it("blocks queued add calls before storage initializes", async () => {
  mockServices = undefined;
  await render(<AddCustomSpecScreen />);
  await act(() => mockButtons.get("Check and add")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
});

it("uses the generic name for an unnamed spec and serializes duplicate add requests", async () => {
  let resolve!: (value: UsageSnapshot) => void;
  mockRun.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await render(<AddCustomSpecScreen />);
  const spec = JSON.parse(CUSTOM_SPEC_TEMPLATES[0].json);
  delete spec.name;
  await fireEvent.changeText(
    screen.getByLabelText("Spec JSON"),
    JSON.stringify(spec),
  );
  await fireEvent.changeText(screen.getByLabelText("API key"), "key");
  await fireEvent.press(screen.getByText("Check and add"));
  await act(() => mockButtons.get("Check and add")!.onPress());
  expect(mockRun).toHaveBeenCalledTimes(1);
  await act(async () => resolve(snapshot()));
  expect(mockAdd.mock.calls[0][0].label).toBe("Custom API");
  expect(mockDismiss).toHaveBeenCalled();
});

it.each(["unsupported", "throw"])(
  "shows an unsuccessful custom reconnect validation: %s",
  async (kind) => {
    if (kind === "unsupported")
      mockRun.mockResolvedValueOnce({
        ...snapshot(),
        status: { type: "unsupported" },
      });
    else mockRun.mockRejectedValueOnce(new Error("network detail"));
    await render(<ReconnectScreen />);
    await fireEvent.changeText(screen.getByLabelText("API key"), "key");
    await fireEvent.press(screen.getByText("Check and update"));
    expect(screen.getByText("Could not update this connection")).toBeTruthy();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  },
);

it("shows live invalid JSON and handles queued malformed or missing-key reconnect actions", async () => {
  await render(<ReconnectScreen />);
  await act(() => mockButtons.get("Check and update")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
  await fireEvent.changeText(
    screen.getByLabelText("Spec JSON"),
    "invalid json",
  );
  await fireEvent.changeText(screen.getByLabelText("API key"), "key");
  expect(screen.getByText(/not valid JSON/)).toBeTruthy();
  await act(() => mockButtons.get("Check and update")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText("Spec JSON"), "");
  await act(() => mockButtons.get("Check and update")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
});

it("does not reconnect until storage initializes", async () => {
  mockServices = undefined;
  await render(<ReconnectScreen />);
  await act(() => mockButtons.get("Check and update")!.onPress());
  expect(mockRun).not.toHaveBeenCalled();
});

it("prevents duplicate custom reconnect saves and displays a persistence error", async () => {
  let resolve!: (value: UsageSnapshot) => void;
  mockRun.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  mockSave.mockRejectedValueOnce(new Error("disk"));
  await render(<ReconnectScreen />);
  await fireEvent.changeText(screen.getByLabelText("API key"), " key ");
  await fireEvent.press(screen.getByText("Check and update"));
  await act(() => mockButtons.get("Check and update")!.onPress());
  expect(mockRun).toHaveBeenCalledTimes(1);
  await act(async () => resolve(snapshot()));
  expect(mockUpdate).toHaveBeenCalledWith(
    "account",
    { type: "apiKey", key: "key" },
    expect.any(Object),
  );
  expect(screen.getByText(/Model quota:/)).toBeTruthy();
  expect(
    screen.getByText("Could not update the connection. Please try again."),
  ).toBeTruthy();
});

it.each([false, true])(
  "handles failed stored-spec reads after cancellation: %s",
  async (cancelled) => {
    let reject!: (error: Error) => void;
    mockLoadSpec.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectRead) => {
          reject = rejectRead;
        }),
    );
    const { rerender, unmount } = await render(<ReconnectScreen />);
    if (cancelled) await unmount();
    await act(async () => reject(new Error("local settings unavailable")));
    expect(mockUpdate).not.toHaveBeenCalled();
    if (cancelled) return;
    await rerender(<ReconnectScreen />);
    expect(mockLoadSpec).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Spec JSON").props.value).toBe("");
    await fireEvent.changeText(
      screen.getByLabelText("Spec JSON"),
      CUSTOM_SPEC_TEMPLATES[0].json,
    );
    await fireEvent.changeText(
      screen.getByLabelText("API key"),
      "replacement-key",
    );
    await fireEvent.press(screen.getByText("Check and update"));
    expect(mockUpdate).toHaveBeenCalledWith(
      "account",
      { type: "apiKey", key: "replacement-key" },
      { authMethod: "apiKey", clearHistory: false },
    );
    expect(mockBack).toHaveBeenCalledTimes(1);
  },
);

it("ignores delayed stored specs after unmount", async () => {
  let resolve!: (value: unknown) => void;
  mockLoadSpec.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { unmount } = await render(<ReconnectScreen />);
  await unmount();
  await act(async () => resolve(JSON.parse(CUSTOM_SPEC_TEMPLATES[0].json)));
  expect(mockRun).not.toHaveBeenCalled();
});
