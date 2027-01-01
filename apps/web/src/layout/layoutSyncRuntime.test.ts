import { afterEach, describe, expect, it } from "vite-plus/test";

import { getLayoutBehavior } from "./layoutBehavior";
import { resetLayoutDeviceSettings, updateLayoutDeviceSettings } from "./layoutDeviceSettings";
import { startAppLayoutSync } from "./layoutSyncRuntime";

afterEach(() => resetLayoutDeviceSettings());

describe("startAppLayoutSync", () => {
  it("applies the layout behavior settings of this device to the live layout", () => {
    const stop = startAppLayoutSync();
    try {
      updateLayoutDeviceSettings({ whenNoRoom: "always-shrink" });
      expect(getLayoutBehavior().whenNoRoom).toBe("always-shrink");
    } finally {
      stop();
    }
  });
});
