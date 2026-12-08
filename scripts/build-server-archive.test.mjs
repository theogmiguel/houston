#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  copyServerRuntime,
  isExcludedServerRuntimePath,
  logicalStagedPath,
  resolveServerRuntimeExclusions,
} from "./lib/server-runtime-exclusions.ts";

const excluded = (relativePath, target) =>
  isExcludedServerRuntimePath(relativePath, resolveServerRuntimeExclusions(target));

NodeTest.describe("server runtime exclusions", () => {
  NodeTest.it("keeps the target's node-pty prebuild and drops every other one", () => {
    const target = { platform: "linux", arch: "x64" };
    NodeAssert.equal(excluded("node_modules/node-pty/prebuilds/linux-x64/pty.node", target), false);
    for (const foreign of ["linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64"]) {
      NodeAssert.equal(
        excluded(`node_modules/node-pty/prebuilds/${foreign}/pty.node`, target),
        true,
        foreign,
      );
    }
    NodeAssert.equal(excluded("node_modules/node-pty/third_party/conpty/conpty.dll", target), true);
  });

  NodeTest.it("follows each target platform and architecture", () => {
    const darwinArm = { platform: "darwin", arch: "arm64" };
    NodeAssert.equal(
      excluded("node_modules/node-pty/prebuilds/darwin-arm64/pty.node", darwinArm),
      false,
    );
    NodeAssert.equal(
      excluded("node_modules/node-pty/prebuilds/darwin-x64/pty.node", darwinArm),
      true,
    );
    NodeAssert.equal(
      excluded("node_modules/node-pty/prebuilds/win32-x64/pty.node", darwinArm),
      true,
    );

    const windows = { platform: "win", arch: "x64" };
    NodeAssert.equal(
      excluded("node_modules/node-pty/prebuilds/win32-x64/pty.node", windows),
      false,
    );
    NodeAssert.equal(
      excluded("node_modules/node-pty/prebuilds/win32-arm64/pty.node", windows),
      true,
    );
    NodeAssert.equal(excluded("node_modules/node-pty/prebuilds/linux-x64/pty.node", windows), true);
    // ConPTY is the Windows console host.
    NodeAssert.equal(
      excluded("node_modules/node-pty/third_party/conpty/conpty.dll", windows),
      false,
    );
  });

  NodeTest.it("matches pnpm's virtual-store layout through the logical path", () => {
    const target = { platform: "linux", arch: "x64" };
    const physical = ".pnpm/effect@4.1.2/node_modules/effect/dist/internal/http.js.map";
    NodeAssert.equal(logicalStagedPath(physical), "node_modules/effect/dist/internal/http.js.map");
    NodeAssert.equal(excluded(physical, target), true);
    NodeAssert.equal(
      excluded(".pnpm/effect@4.1.2/node_modules/effect/dist/internal/http.js", target),
      false,
    );
    // A bundled package can carry a second virtual store inside its output.
    NodeAssert.equal(
      logicalStagedPath(
        ".pnpm/a@1/node_modules/a/dist/node_modules/.pnpm/b@1/node_modules/b/index.d.ts",
      ),
      "node_modules/a/dist/node_modules/b/index.d.ts",
    );
  });

  NodeTest.it("drops unloaded files and keeps runtime entry points", () => {
    const target = { platform: "linux", arch: "x64" };
    for (const unloaded of [
      "node_modules/pkg/dist/index.js.map",
      "node_modules/pkg/dist/index.d.ts",
      "node_modules/pkg/dist/index.d.cts",
      "node_modules/pkg/native.pdb",
      "node_modules/pkg/test/fixture.js",
      "node_modules/pkg/examples/demo.js",
      "node_modules/@cursor/sdk/dist/esm/index.js",
      "node_modules/@cursor/sdk/dist/bundled/index.js",
    ]) {
      NodeAssert.equal(excluded(unloaded, target), true, unloaded);
    }
    for (const kept of [
      "node_modules/pkg/dist/index.js",
      "node_modules/pkg/native.node",
      "node_modules/@cursor/sdk/dist/cjs/index.js",
      "node_modules/@cursor/sdk/package.json",
      "node_modules/pkg/LICENSE",
    ]) {
      NodeAssert.equal(excluded(kept, target), false, kept);
    }
  });

  NodeTest.it("stages a tree with the excluded files gone and the kept files present", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-server-stage-"));
    try {
      const source = NodePath.join(root, "source");
      const destination = NodePath.join(root, "destination");
      const files = [
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/win32-x64/pty.node",
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
        ".pnpm/node-pty@1/node_modules/node-pty/third_party/conpty/conpty.dll",
        ".pnpm/@cursor+sdk@1/node_modules/@cursor/sdk/dist/cjs/index.js",
        ".pnpm/@cursor+sdk@1/node_modules/@cursor/sdk/dist/esm/index.js",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.js",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.d.ts",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.js.map",
        ".pnpm/pkg@1/node_modules/pkg/test/fixture.js",
      ];
      for (const file of files) {
        const path = NodePath.join(source, file);
        NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
        NodeFS.writeFileSync(path, "x");
      }
      copyServerRuntime({
        sourceDir: source,
        destinationDir: destination,
        target: { platform: "linux", arch: "x64" },
      });
      const exists = (file) => NodeFS.existsSync(NodePath.join(destination, file));
      for (const kept of [
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ".pnpm/@cursor+sdk@1/node_modules/@cursor/sdk/dist/cjs/index.js",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.js",
      ]) {
        NodeAssert.equal(exists(kept), true, kept);
      }
      for (const gone of [
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/win32-x64/pty.node",
        ".pnpm/node-pty@1/node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
        ".pnpm/node-pty@1/node_modules/node-pty/third_party/conpty/conpty.dll",
        ".pnpm/@cursor+sdk@1/node_modules/@cursor/sdk/dist/esm/index.js",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.d.ts",
        ".pnpm/pkg@1/node_modules/pkg/dist/index.js.map",
        ".pnpm/pkg@1/node_modules/pkg/test/fixture.js",
      ]) {
        NodeAssert.equal(exists(gone), false, gone);
      }
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
