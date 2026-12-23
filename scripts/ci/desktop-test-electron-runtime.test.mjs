#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const desktopPackage = JSON.parse(
  NodeFS.readFileSync(NodePath.join(repoRoot, "apps/desktop/package.json"), "utf8"),
);

NodeTest.test("the desktop test script ensures the Electron runtime before Vitest starts", () => {
  const script = desktopPackage.scripts.test;
  const ensureIndex = script.indexOf("node scripts/ensure-electron-runtime.mjs");
  const vitestIndex = script.indexOf("vp test");

  NodeAssert.notEqual(ensureIndex, -1, "test script must run ensure-electron-runtime.mjs");
  NodeAssert.notEqual(vitestIndex, -1, "test script must run vp test");
  NodeAssert.ok(
    ensureIndex < vitestIndex,
    "ensure-electron-runtime.mjs must run before vp test so parallel workers never race the install",
  );
});
