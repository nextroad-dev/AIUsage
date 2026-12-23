import { act, renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import Constants from "expo-constants";

import { useUpdateNotice } from "@/data/update-check";

const mockSet = jest.fn().mockResolvedValue(undefined);
const mockGet = jest.fn().mockResolvedValue(null);
let mockServices: unknown = {
  repos: { settings: { get: mockGet, set: mockSet } },
};
jest.mock("@/data/hooks", () => ({
  useServices: () => ({ data: mockServices }),
}));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.0.0" } },
}));

const latest = { version: "1.1.0", url: "https://release.test/1.1.0" };
async function setup(seed = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  if (seed) client.setQueryData(["latestRelease"], latest);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    ...(await renderHook(() => useUpdateNotice(), { wrapper })),
    client,
  };
}

describe("update notice hook", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockServices = { repos: { settings: { get: mockGet, set: mockSet } } };
    Constants.expoConfig = { version: "1.0.0" } as never;
  });

  it("shows a newer release after loading dismissal preferences and persists dismissal immediately", async () => {
    const s = await setup();
    await waitFor(() => expect(s.result.current.notice).toEqual(latest));
    expect(mockGet).toHaveBeenCalledWith("update-dismissed-version");
    await act(() => {
      s.result.current.dismiss();
    });
    expect(mockSet).toHaveBeenCalledWith("update-dismissed-version", "1.1.0");
    expect(s.client.getQueryData(["updateDismissed"])).toBe("1.1.0");
    await waitFor(() => expect(s.result.current.notice).toBeUndefined());
    await act(() => {
      s.result.current.dismiss();
    });
    expect(mockSet).toHaveBeenCalledTimes(1);
  });

  it("does not dismiss while app services or installed version are unavailable", async () => {
    mockServices = undefined;
    const s = await setup();
    await act(() => {
      s.result.current.dismiss();
    });
    expect(mockSet).not.toHaveBeenCalled();
    Constants.expoConfig = null;
    mockServices = { repos: { settings: { get: mockGet, set: mockSet } } };
    await s.rerender({});
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(s.result.current.notice).toBeUndefined();
  });

  it("fetches release metadata through the global network adapter", async () => {
    const doFetch = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "v1.1.0", html_url: latest.url }),
    } as Response);
    try {
      const s = await setup(false);
      await waitFor(() => expect(s.result.current.notice).toEqual(latest));
      expect(doFetch).toHaveBeenCalledWith(
        expect.stringContaining("/releases/latest"),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      doFetch.mockRestore();
    }
  });
});
