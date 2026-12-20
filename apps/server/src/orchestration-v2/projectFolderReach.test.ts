// @effect-diagnostics nodeBuiltinImport:off - both platforms' path rules are compared here.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

import { isInsideFolder } from "./projectFolderReach.ts";

describe("isInsideFolder", () => {
  it.each([
    ["/work/app", "/work/app", true],
    ["/work/app", "/work/app/api", true],
    ["/work/app", "/work/app/..api", true],
    ["/work/app", "/work/app-docs", false],
    ["/work/app", "/work", false],
    ["/work/app", "/Work/app/api", false],
  ] as const)("posix: %s holds %s → %s", (root, folder, inside) => {
    assert.equal(isInsideFolder(root, folder, NodePath.posix), inside);
  });

  it.each([
    ["C:\\Dev\\app", "c:\\dev\\app\\api", true],
    ["C:\\Dev\\app", "C:/Dev/app/api", true],
    ["C:\\Dev\\app", "C:\\Dev\\app-docs", false],
    ["C:\\Dev\\app", "D:\\Dev\\app\\api", false],
  ] as const)("windows: %s holds %s → %s", (root, folder, inside) => {
    assert.equal(isInsideFolder(root, folder, NodePath.win32), inside);
  });
});
