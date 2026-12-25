#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  copyServerRuntime,
  isExcludedServerRuntimePath,
  logicalStagedPath,
  resolveServerRuntimeExclusions,
} from "./lib/server-runtime-exclusions.ts";

const REPO_ROOT = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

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
      "node_modules/playwright-core/lib/vite/traceViewer/index.html",
      "node_modules/playwright-core/lib/vite/dashboard/index.html",
      "node_modules/playwright-core/lib/vite/htmlReport/report.js",
      "node_modules/@koromix/koffi-linux-x64/musl_x64/koffi.node",
    ]) {
      NodeAssert.equal(excluded(unloaded, target), true, unloaded);
    }
    for (const kept of [
      "node_modules/pkg/dist/index.js",
      "node_modules/pkg/native.node",
      "node_modules/@cursor/sdk/dist/cjs/index.js",
      "node_modules/@cursor/sdk/package.json",
      "node_modules/playwright-core/lib/coreBundle.js",
      "node_modules/playwright-core/lib/vite/recorder/index.html",
      "node_modules/@koromix/koffi-linux-x64/linux_x64/koffi.node",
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

  NodeTest.it("keeps every real file a target's runtime resolves loadable", () => {
    // Mirrors SUPPORTED in build-server-archive.mjs, which is a script and cannot be imported.
    const targets = [
      { platform: "linux", arch: "x64" },
      { platform: "linux", arch: "arm64" },
      { platform: "darwin", arch: "x64" },
      { platform: "darwin", arch: "arm64" },
    ];
    // The same createRequire calls the server makes, from the modules that make them.
    const cursorRequire = NodeModule.createRequire(
      NodePath.join(REPO_ROOT, "packages/provider-cursor/src/server/sdk.ts"),
    );
    const serverRequire = NodeModule.createRequire(
      NodePath.join(REPO_ROOT, "apps/server/package.json"),
    );
    const staged = (resolved) =>
      logicalStagedPath(
        NodePath.relative(NodePath.join(REPO_ROOT, "node_modules"), resolved)
          .split(NodePath.sep)
          .join("/"),
      );
    const filesUnder = (dir) =>
      NodeFS.readdirSync(dir, { recursive: true, encoding: "utf8" })
        .map((file) => NodePath.join(dir, file))
        .filter((file) => NodeFS.statSync(file).isFile());

    let packageRoot = NodePath.dirname(cursorRequire.resolve("@cursor/sdk"));
    const nameAt = (dir) => {
      const manifest = NodePath.join(dir, "package.json");
      return NodeFS.existsSync(manifest)
        ? JSON.parse(NodeFS.readFileSync(manifest, "utf8")).name
        : "";
    };
    while (nameAt(packageRoot) !== "@cursor/sdk") packageRoot = NodePath.dirname(packageRoot);
    const cjs = NodePath.join(packageRoot, "dist/cjs");
    const cjsChunks = NodeFS.readdirSync(cjs, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".js"))
      .map((file) => NodePath.join(cjs, file));
    NodeAssert.ok(cjsChunks.length > 1);
    const nodePtyManifest = serverRequire.resolve("node-pty/package.json");

    for (const target of targets) {
      const label = `${target.platform}-${target.arch}`;
      const loadable = (file) =>
        NodeAssert.equal(excluded(file, target), false, `${label}: ${file}`);
      for (const specifier of ["@cursor/sdk", "@cursor/sdk/sqlite"]) {
        const entry = cursorRequire.resolve(specifier);
        NodeAssert.match(entry, /\/dist\/cjs\//, specifier);
        loadable(staged(entry));
      }
      for (const chunk of cjsChunks) loadable(staged(chunk));
      loadable(staged(nodePtyManifest));
      const prebuilds = NodePath.join(
        NodePath.dirname(nodePtyManifest),
        "prebuilds",
        `${target.platform}-${target.arch}`,
      );
      NodeAssert.ok(NodeFS.existsSync(prebuilds), prebuilds);
      for (const file of filesUnder(prebuilds)) loadable(staged(file));
      // Keeping @cursor/sdk-<target> is load-bearing: it holds the sandbox locator, and
      // dropping it makes Cursor fall back to an insecure sandbox with tree-sitter off.
      // Only the host target is installed, so other targets have nothing to check.
      const platformPackage = NodePath.join(REPO_ROOT, "node_modules/@cursor", `sdk-${label}`);
      if (NodeFS.existsSync(platformPackage)) {
        for (const file of filesUnder(platformPackage)) loadable(staged(file));
      }
    }
  });
});
