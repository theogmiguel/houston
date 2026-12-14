import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { desktopDir, resolveMacLauncherIconPaths } from "./electron-launcher.mjs";

const repoRoot = NodePath.resolve(desktopDir, "..", "..");

describe("resolveMacLauncherIconPaths", () => {
  it("uses the channel's 1024px brand icon when the checkout has it", () => {
    const paths = resolveMacLauncherIconPaths("/runtime", false, () => true);
    assert.strictEqual(
      paths.sourceIconPath,
      NodePath.join(repoRoot, "assets", "prod", "black-macos-1024.png"),
    );
    assert.strictEqual(paths.generatedIconPath, "/runtime/icon-prod.icns");
  });

  it("falls back to the packaged app icon when the brand icon is missing", () => {
    for (const development of [true, false]) {
      const paths = resolveMacLauncherIconPaths("/runtime", development, () => false);
      assert.strictEqual(paths.sourceIconPath, NodePath.join(desktopDir, "resources", "icon.png"));
    }
  });
});
