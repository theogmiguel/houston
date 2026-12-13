import { describe, expect, it } from "@effect/vitest";

import { isAllowedPreviewPermission } from "./PreviewPermissions.ts";

describe("preview permissions", () => {
  it("denies display capture so a preview page cannot record the screen", () => {
    expect(isAllowedPreviewPermission("display-capture")).toBe(false);
  });

  it("keeps camera, microphone and other untrusted capabilities denied", () => {
    for (const permission of ["media", "notifications", "local-fonts"]) {
      expect(isAllowedPreviewPermission(permission)).toBe(false);
    }
  });
});
