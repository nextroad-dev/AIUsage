import { getServices } from "@/data/services";
import { AccountService } from "@/authkit/account-service";
import { credentialManager, credentialStore } from "@/authkit";
import { dispatchOneOffAlert } from "@/alerts/dispatch";
import { CodexResetService } from "@/data/codex-reset/service";
import { mockFetch, syncMockAccounts } from "@/dev/mock-data";

const mockList = jest.fn();
const mockSettings = { getJson: jest.fn() };
const mockRepos = {
  accounts: { list: () => mockList() },
  settings: mockSettings,
};
const mockGetEnabled = jest.fn();
const mockRefresh = jest.fn();
const mockGetRepos = jest.fn(async () => mockRepos);
jest.mock("@/db", () => ({ getRepos: () => mockGetRepos() }));
jest.mock("@/authkit", () => ({ credentialManager: {}, credentialStore: {} }));
jest.mock("@/authkit/account-service", () => ({
  AccountService: jest.fn().mockImplementation(() => ({})),
}));
jest.mock("@/alerts/dispatch", () => ({ dispatchOneOffAlert: jest.fn() }));
jest.mock("@/alerts/expo-notifier", () => ({ expoNotifier: {} }));
jest.mock("@/widgets/sync", () => ({ syncWidget: jest.fn() }));
jest.mock("@/data/codex-reset/service", () => ({
  CodexResetService: jest.fn().mockImplementation(() => ({
    getEnabled: () => mockGetEnabled(),
    refresh: () => mockRefresh(),
  })),
}));
jest.mock("@/dev/mock-data", () => ({
  MOCK_DATA: true,
  mockFetch: jest.fn((real) => real),
  syncMockAccounts: jest.fn(),
}));

describe("application service wiring", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetEnabled.mockResolvedValue(true);
    mockSettings.getJson.mockResolvedValue(null);
    mockList.mockResolvedValue([]);
    mockRefresh.mockResolvedValue({
      data: {
        generatedAt: null,
        lastResetAt: new Date(Date.now() - 1000).toISOString(),
        nearTerm: null,
        next24Hours: null,
      },
    });
  });

  it("shares initialization, wires credentials and clocks, and publishes public reset alerts", async () => {
    const first = getServices();
    expect(getServices()).toBe(first);
    const services = await first;
    expect(AccountService).toHaveBeenCalledWith(mockRepos, credentialStore);
    expect(services.credentials).toBe(credentialStore);
    expect(services.manager).toBe(credentialManager);
    expect(services.refreshDeps.now()).toBeInstanceOf(Date);
    expect(CodexResetService).toHaveBeenCalled();
    const resetOptions = jest.mocked(CodexResetService).mock.calls[0][0];
    expect(resetOptions.now()).toEqual(expect.any(Number));
    expect(mockFetch).toHaveBeenCalled();
    expect(syncMockAccounts).toHaveBeenCalled();
    const doFetch = jest
      .spyOn(global, "fetch")
      .mockResolvedValue({ status: 200 } as Response);
    try {
      await expect(
        services.refreshDeps.fetch("https://service.test"),
      ).resolves.toMatchObject({
        status: 200,
      });
      expect(doFetch).toHaveBeenCalledWith("https://service.test");
    } finally {
      doFetch.mockRestore();
    }
    await services.refreshPublicData();
    expect(mockRefresh).not.toHaveBeenCalled();
    mockList.mockResolvedValue([
      { id: "other", providerId: "poe" },
      { id: "manual", providerId: "codex", manual: {} },
      { id: "old", providerId: "codex", authMethod: "manual" },
      { id: "web", providerId: "codex", authMethod: "webviewSession" },
      { id: "oauth", providerId: "codex", authMethod: "oauthPkce" },
    ]);
    await services.refreshPublicData();
    expect(dispatchOneOffAlert).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "oauth", kind: "global-reset" }),
      expect.objectContaining({ now: expect.any(Function), alerts: undefined }),
    );
    const alertDeps = jest.mocked(dispatchOneOffAlert).mock.calls[0][1];
    expect(alertDeps.now()).toEqual(expect.any(Number));
    mockRefresh.mockResolvedValueOnce({ data: null });
    await services.refreshPublicData();
    expect(dispatchOneOffAlert).toHaveBeenCalledTimes(1);
    mockGetEnabled.mockResolvedValueOnce(false);
    await services.refreshPublicData();
    expect(mockRefresh).toHaveBeenCalledTimes(2);
  });

  it("uses the real network and skips demo-account setup outside development", async () => {
    const original = __DEV__;
    (global as unknown as { __DEV__: boolean }).__DEV__ = false;
    try {
      await jest.isolateModulesAsync(async () => {
        jest.requireMock("@/dev/mock-data").MOCK_DATA = false;
        const services = await jest
          .requireActual<typeof import("@/data/services")>("@/data/services")
          .getServices();
        expect(services.repos).toBe(mockRepos);
        expect(
          jest.requireMock("@/dev/mock-data").syncMockAccounts,
        ).not.toHaveBeenCalled();
        expect(
          jest.requireMock("@/dev/mock-data").mockFetch,
        ).not.toHaveBeenCalled();
      });
    } finally {
      (global as unknown as { __DEV__: boolean }).__DEV__ = original;
    }
  });

  it.each(['database', 'demo setup'])('retries service initialization after a failed %s', async (stage) => {
    const failure = new Error('initialization temporarily unavailable');
    await jest.isolateModulesAsync(async () => {
      const demo = jest.requireMock('@/dev/mock-data');
      if (stage === 'database') mockGetRepos.mockRejectedValueOnce(failure);
      else demo.syncMockAccounts.mockRejectedValueOnce(failure);
      const { getServices: initialize } = jest.requireActual<typeof import('@/data/services')>('@/data/services');
      const first = initialize();
      expect(initialize()).toBe(first);
      await expect(first).rejects.toBe(failure);

      const retry = initialize();
      expect(retry).not.toBe(first);
      expect(initialize()).toBe(retry);
      const services = await retry;
      expect(services.repos).toBe(mockRepos);
      expect(await initialize()).toBe(services);
    });
  });
});
