import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { Alert, Share } from "react-native";

import BackupSettingsScreen from "@/app/settings/backup";
import { BackupError } from "@/backup/crypto";
import type { Button as ButtonType } from "@/ui/controls";

type ButtonProps = React.ComponentProps<typeof ButtonType>;
const mockButtons = new Map<string, ButtonProps>();
const mockCreate = jest.fn();
const mockInspect = jest.fn();
const mockRestore = jest.fn();
const mockInvalidate = jest.fn().mockResolvedValue(undefined);
const mockLoad = jest.fn().mockResolvedValue([]);
const mockSync = jest.fn().mockResolvedValue(undefined);
const mockReconcile = jest.fn().mockResolvedValue({ sent: 0 });
let mockServices: unknown = {
  repos: {},
  accounts: {},
  credentials: {},
  cycleDeps: {},
};
const inspection = {
  payload: { accounts: [] },
  summary: { accounts: 2, withCredentials: 0 },
};

jest.mock("@/ui/controls", () => {
  const actual =
    jest.requireActual<typeof import("@/ui/controls")>("@/ui/controls");
  return {
    ...actual,
    Button: (props: ButtonProps) => {
      mockButtons.set(props.title, props);
      return <actual.Button {...props} />;
    },
  };
});
jest.mock("@/backup/archive", () => ({
  createEncryptedBackup: (...args: unknown[]) => mockCreate(...args),
  inspectEncryptedBackup: (...args: unknown[]) => mockInspect(...args),
  restoreBackupPayload: (...args: unknown[]) => mockRestore(...args),
}));
jest.mock("@/components/screen", () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock("@/data/hooks", () => ({
  keys: { views: ["views"] },
  useServices: () => ({ data: mockServices }),
}));
jest.mock("@/data/load", () => ({
  loadViews: (...args: unknown[]) => mockLoad(...args),
}));
jest.mock("@/widgets/sync", () => ({
  syncWidget: (...args: unknown[]) => mockSync(...args),
}));
jest.mock("@/data/alert-schedules", () => ({
  reconcileAlertSchedules: (...args: unknown[]) => mockReconcile(...args),
}));

const pressQueued = (title: string) => mockButtons.get(title)!.onPress();
async function prepareRestore() {
  await fireEvent.press(screen.getByRole("radio", { name: "Restore" }));
  await fireEvent.changeText(
    screen.getByLabelText("Backup text"),
    " encrypted ",
  );
  await fireEvent.changeText(
    screen.getByLabelText("Backup password"),
    "secret1234",
  );
}
async function prepareExport() {
  await fireEvent.changeText(screen.getByLabelText("Password"), "secret1234");
  await fireEvent.changeText(
    screen.getByLabelText("Confirm password"),
    "secret1234",
  );
}

describe("backup settings edge contracts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockButtons.clear();
    mockServices = { repos: {}, accounts: {}, credentials: {}, cycleDeps: {} };
    mockCreate.mockResolvedValue({
      content: "encrypted",
      summary: { accounts: 2 },
    });
    mockInspect.mockResolvedValue(inspection);
    mockRestore.mockResolvedValue({ imported: 2, needsSignIn: 0 });
    mockLoad.mockResolvedValue([]);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["weak-password", "Use a password with at least 10 characters."],
    ["wrong-password", "Wrong password, or the backup was modified."],
    [
      "unsupported-version",
      "This backup was made by a newer version of AI Usage.",
    ],
    ["invalid-format", "This is not a valid AI Usage backup."],
  ] as const)(
    "explains export error %s and clears an earlier export",
    async (code, message) => {
      await render(<BackupSettingsScreen />);
      await prepareExport();
      await fireEvent.press(screen.getByText("Create encrypted backup"));
      await waitFor(() =>
        expect(screen.getByLabelText("Encrypted backup")).toBeTruthy(),
      );
      mockCreate.mockRejectedValueOnce(
        new BackupError(code, "private diagnostic"),
      );
      await fireEvent.press(screen.getByText("Create encrypted backup"));
      await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
      expect(screen.queryByLabelText("Encrypted backup")).toBeNull();
      expect(screen.queryByText("private diagnostic")).toBeNull();
    },
  );

  it("uses a safe fallback for unexpected export errors and tolerates unavailable sharing", async () => {
    mockCreate.mockRejectedValueOnce(new Error("secret"));
    const share = jest
      .spyOn(Share, "share")
      .mockRejectedValue(new Error("sharing unavailable"));
    await render(<BackupSettingsScreen />);
    await prepareExport();
    await fireEvent.press(screen.getByText("Create encrypted backup"));
    await waitFor(() =>
      expect(
        screen.getByText("Could not create the backup. Please try again."),
      ).toBeTruthy(),
    );
    await fireEvent.press(screen.getByText("Create encrypted backup"));
    await waitFor(() => expect(screen.getByText("Share")).toBeTruthy());
    await act(async () => {
      await pressQueued("Share");
    });
    expect(share).toHaveBeenCalledWith({
      message: "encrypted",
      title: "AIUsage-backup.aiusage",
    });
    expect(screen.getByLabelText("Encrypted backup")).toBeTruthy();
  });

  it("ignores queued export and restore callbacks while services are unavailable", async () => {
    mockServices = undefined;
    await render(<BackupSettingsScreen />);
    await act(async () => {
      await pressQueued("Create encrypted backup");
    });
    await prepareRestore();
    await act(async () => {
      await pressQueued("Restore backup");
    });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockInspect).not.toHaveBeenCalled();
    expect(mockRestore).not.toHaveBeenCalled();
  });

  it("ignores another export callback while its first request is pending", async () => {
    let resolve!: (value: unknown) => void;
    mockCreate.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await render(<BackupSettingsScreen />);
    await prepareExport();
    await act(() => {
      void pressQueued("Create encrypted backup");
    });
    await act(async () => {
      await pressQueued("Create encrypted backup");
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    await act(() => {
      resolve({ content: "encrypted", summary: { accounts: 0 } });
    });
    await waitFor(() =>
      expect(screen.getByText("Backup ready (0 accounts)")).toBeTruthy(),
    );
  });

  it("validates empty input at both public restore entry points", async () => {
    await render(<BackupSettingsScreen />);
    await fireEvent.press(screen.getByRole("radio", { name: "Restore" }));
    await act(async () => {
      await pressQueued("Verify backup");
    });
    expect(
      screen.getByText("Paste the backup text and enter its password."),
    ).toBeTruthy();
    await act(async () => {
      await pressQueued("Restore backup");
    });
    expect(
      screen.getByText("Paste the backup text and enter its password."),
    ).toBeTruthy();
    await fireEvent.changeText(
      screen.getByLabelText("Backup text"),
      "encrypted",
    );
    await act(async () => {
      await pressQueued("Verify backup");
      await pressQueued("Restore backup");
    });
    expect(mockInspect).not.toHaveBeenCalled();
  });

  it("ignores queued verification and restore while inspection is pending", async () => {
    let resolve!: (value: unknown) => void;
    mockInspect.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await render(<BackupSettingsScreen />);
    await prepareRestore();
    await act(() => {
      void pressQueued("Verify backup");
    });
    await act(async () => {
      await pressQueued("Verify backup");
      await pressQueued("Restore backup");
    });
    expect(mockInspect).toHaveBeenCalledTimes(1);
    expect(mockRestore).not.toHaveBeenCalled();
    await act(() => {
      resolve(inspection);
    });
    await waitFor(() =>
      expect(screen.getByText("2 accounts (0 with credentials)")).toBeTruthy(),
    );
  });

  it.each(["Verify backup", "Restore backup"])(
    "reports malformed input from %s and permits corrected input",
    async (title) => {
      mockInspect.mockRejectedValueOnce(new Error("private diagnostic"));
      await render(<BackupSettingsScreen />);
      await prepareRestore();
      await act(async () => {
        await pressQueued(title);
      });
      expect(screen.getByText("Could not read the backup.")).toBeTruthy();
      expect(mockRestore).not.toHaveBeenCalled();
      await fireEvent.changeText(
        screen.getByLabelText("Backup text"),
        "corrected",
      );
      await fireEvent.changeText(
        screen.getByLabelText("Backup password"),
        "correct-password",
      );
      await act(async () => {
        await pressQueued("Verify backup");
      });
      expect(mockInspect).toHaveBeenLastCalledWith(
        "corrected",
        "correct-password",
      );
      expect(screen.getByText("2 accounts (0 with credentials)")).toBeTruthy();
    },
  );

  it("ignores duplicate confirmation callbacks and reconciles failed local view reads", async () => {
    let resolve!: (value: unknown) => void;
    mockRestore.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    mockLoad.mockRejectedValueOnce(new Error("database unavailable"));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await render(<BackupSettingsScreen />);
    await prepareRestore();
    await fireEvent.press(screen.getByText("Replace all"));
    await act(async () => {
      await pressQueued("Restore backup");
    });
    const confirm = alert.mock.calls[0][2]![1].onPress!;
    await act(() => {
      confirm();
      confirm();
    });
    await act(async () => {
      await pressQueued("Restore backup");
    });
    expect(mockRestore).toHaveBeenCalledTimes(1);
    await act(() => {
      resolve({ imported: 2, needsSignIn: 0 });
    });
    await waitFor(() => expect(mockLoad).toHaveBeenCalled());
    expect(mockSync).not.toHaveBeenCalled();
    expect(screen.getByText("Restored 2 accounts")).toBeTruthy();
  });
});
