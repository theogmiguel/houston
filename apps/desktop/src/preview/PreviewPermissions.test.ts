import { describe, expect, it } from "@effect/vitest";

import { isAllowedPreviewPermission } from "./PreviewPermissions.ts";

describe("preview permissions", () => {
  it("grants display capture so the armed recording tab can start on Electron 45", () => {
    expect(isAllowedPreviewPermission("display-capture")).toBe(true);
  });

  it("keeps camera, microphone and other untrusted capabilities denied", () => {
    for (const permission of ["media", "notifications", "local-fonts"]) {
      expect(isAllowedPreviewPermission(permission)).toBe(false);
    }
  });
});
