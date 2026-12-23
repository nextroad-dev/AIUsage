import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";

import { getServices } from "@/data/services";
import {
  BACKGROUND_TASK,
  syncBackgroundRegistration,
} from "@/refresh/background";
import { runRefreshCycle } from "@/refresh/coordinator";

jest.mock("expo-background-task", () => ({
  BackgroundTaskResult: { Success: "success", Failed: "failed" },
  BackgroundTaskStatus: { Restricted: "restricted", Available: "available" },
  getStatusAsync: jest.fn(),
  registerTaskAsync: jest.fn(),
  unregisterTaskAsync: jest.fn(),
}));
jest.mock("expo-task-manager", () => ({
  defineTask: jest.fn(),
  isTaskRegisteredAsync: jest.fn(),
}));
jest.mock("@/data/services", () => ({ getServices: jest.fn() }));
jest.mock("@/refresh/coordinator", () => ({ runRefreshCycle: jest.fn() }));

const task = jest.mocked(TaskManager.defineTask).mock.calls[0][1];

describe("background refresh", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .mocked(BackgroundTask.getStatusAsync)
      .mockResolvedValue(BackgroundTask.BackgroundTaskStatus.Available);
    jest.mocked(TaskManager.isTaskRegisteredAsync).mockResolvedValue(false);
  });

  it("registers only when needed and unregisters only active tasks", async () => {
    await expect(syncBackgroundRegistration(true)).resolves.toBe("active");
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith(
      BACKGROUND_TASK,
      {
        minimumInterval: 60,
      },
    );
    jest.mocked(TaskManager.isTaskRegisteredAsync).mockResolvedValue(true);
    await expect(syncBackgroundRegistration(true)).resolves.toBe("active");
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledTimes(1);
    await expect(syncBackgroundRegistration(false)).resolves.toBe("off");
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledWith(
      BACKGROUND_TASK,
    );
    jest.mocked(TaskManager.isTaskRegisteredAsync).mockResolvedValue(false);
    await expect(syncBackgroundRegistration(false)).resolves.toBe("off");
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledTimes(1);
  });

  it("reports restrictions and OS failures without throwing", async () => {
    jest
      .mocked(BackgroundTask.getStatusAsync)
      .mockResolvedValue(BackgroundTask.BackgroundTaskStatus.Restricted);
    await expect(syncBackgroundRegistration(true)).resolves.toBe("restricted");
    expect(TaskManager.isTaskRegisteredAsync).not.toHaveBeenCalled();
    jest
      .mocked(BackgroundTask.getStatusAsync)
      .mockRejectedValue(new Error("OS unavailable"));
    await expect(syncBackgroundRegistration(true)).resolves.toBe("restricted");
  });

  it("honors the persisted setting and tolerates failed public data requests", async () => {
    const read = jest.fn().mockResolvedValue({ backgroundRefresh: false });
    const refreshPublicData = jest.fn().mockRejectedValue(new Error("offline"));
    const cycleDeps = {};
    jest.mocked(getServices).mockResolvedValue({
      repos: { settings: { getJson: read } },
      cycleDeps,
      refreshPublicData,
    } as never);
    await expect(task({} as never)).resolves.toBe(
      BackgroundTask.BackgroundTaskResult.Success,
    );
    expect(runRefreshCycle).not.toHaveBeenCalled();
    read.mockResolvedValue({ backgroundRefresh: true });
    await expect(task({} as never)).resolves.toBe(
      BackgroundTask.BackgroundTaskResult.Success,
    );
    expect(runRefreshCycle).toHaveBeenCalledWith(cycleDeps, {
      budgetMs: 20_000,
    });
    expect(refreshPublicData).toHaveBeenCalledTimes(1);
  });

  it("reports failed execution when opening services fails", async () => {
    jest
      .mocked(getServices)
      .mockRejectedValue(new Error("database unavailable"));
    await expect(task({} as never)).resolves.toBe(
      BackgroundTask.BackgroundTaskResult.Failed,
    );
  });
});
