import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isRunningCustomFrontend, resetRunningCustomFrontendForTest } from "./customFrontend";

function stubBridge(bridge: unknown) {
  vi.stubGlobal("window", { hostBridge: bridge });
}

describe("isRunningCustomFrontend", () => {
  afterEach(() => {
    resetRunningCustomFrontendForTest();
    vi.unstubAllGlobals();
  });

  it("reads the host once per page load", () => {
    const isCustomFrontend = vi.fn(() => true);
    stubBridge({ isCustomFrontend });
    expect(isRunningCustomFrontend()).toBe(true);
    expect(isRunningCustomFrontend()).toBe(true);
    expect(isCustomFrontend).toHaveBeenCalledOnce();
  });

  it("is false on the bundled frontend and on a host that cannot tell", () => {
    stubBridge({ isCustomFrontend: () => false });
    expect(isRunningCustomFrontend()).toBe(false);
    resetRunningCustomFrontendForTest();
    stubBridge({});
    expect(isRunningCustomFrontend()).toBe(false);
    resetRunningCustomFrontendForTest();
    stubBridge(undefined);
    expect(isRunningCustomFrontend()).toBe(false);
  });
});
