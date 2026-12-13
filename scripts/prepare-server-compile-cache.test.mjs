#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const require = NodeModule.createRequire(import.meta.url);
const {
  assertRunnableTarget,
  generateServerCompileCache,
  GENERATION_TIMEOUT_MS,
  readServerCompileCacheManifest,
  resolveLinuxResources,
  resolvePackagedExecutable,
  serverCompileCacheCommand,
  serverCompileCacheScript,
} = require("./prepare-server-compile-cache.cjs");

function tempResources() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-after-pack-"));
  const resources = NodePath.join(root, "linux-unpacked", "resources");
  NodeFS.mkdirSync(resources, { recursive: true });
  return {
    root,
    resources,
    manifest: (entries) => {
      const directory = NodePath.join(resources, "server-compile-cache");
      NodeFS.mkdirSync(directory, { recursive: true });
      for (const entry of entries) {
        NodeFS.writeFileSync(NodePath.join(directory, entry.file), "cache");
      }
      NodeFS.writeFileSync(
        NodePath.join(directory, "manifest.json"),
        JSON.stringify({ format: 1, runtime: "test-runtime", entries }),
      );
    },
  };
}

const ENTRY = { module: "app/apps/server/dist/binCli-test.mjs", file: "abcdef12" };

NodeTest.test("the hook reads the Linux resources and the configured executable", () => {
  const appOutDir = NodePath.join(NodeOS.tmpdir(), "linux-unpacked");
  NodeAssert.equal(resolveLinuxResources(appOutDir), NodePath.join(appOutDir, "resources"));
  NodeAssert.equal(
    resolvePackagedExecutable({
      appOutDir,
      packager: { platformSpecificBuildOptions: { executableName: "houston" } },
    }),
    NodePath.join(appOutDir, "houston"),
  );
  NodeAssert.throws(() => resolvePackagedExecutable({ appOutDir, packager: {} }), /executableName/);
});

NodeTest.test("a cross-architecture Linux build is refused with both architectures named", () => {
  NodeAssert.doesNotThrow(() => assertRunnableTarget({ arch: 1, hostArch: "x64" }));
  NodeAssert.doesNotThrow(() => assertRunnableTarget({ arch: 3, hostArch: "arm64" }));
  // Node names 32-bit ARM "arm"; electron-builder names it armv7l.
  NodeAssert.doesNotThrow(() => assertRunnableTarget({ arch: 2, hostArch: "arm" }));
  NodeAssert.throws(
    () => assertRunnableTarget({ arch: 3, hostArch: "x64" }),
    /linux\/arm64 on a x64 host/,
  );
  NodeAssert.throws(() => assertRunnableTarget({ arch: 9, hostArch: "x64" }), /arch 9/);
});

NodeTest.test(
  "the generation command runs the packaged binary as Node and drops inherited caches",
  () => {
    const command = serverCompileCacheCommand({
      executable: "/opt/Houston/houston",
      script: "/tmp/houston-server-cache-1/generate.cjs",
      env: {
        PATH: "/usr/bin",
        NODE_COMPILE_CACHE: "/tmp/inherited",
        NODE_OPTIONS: "--require something",
        APPIMAGE: "/tmp/Houston.AppImage",
      },
    });
    NodeAssert.equal(command.executable, "/opt/Houston/houston");
    NodeAssert.equal(command.env.ELECTRON_RUN_AS_NODE, "1");
    NodeAssert.equal(command.env.PATH, "/usr/bin");
    NodeAssert.equal(command.env.NODE_COMPILE_CACHE, undefined);
    NodeAssert.equal(command.env.NODE_OPTIONS, undefined);
    NodeAssert.equal(command.env.APPIMAGE, undefined);
    // A script file, never -e: Electron's eval context leaks __filename = "[eval]".
    NodeAssert.deepEqual(command.args, ["/tmp/houston-server-cache-1/generate.cjs"]);
  },
);

NodeTest.test(
  "the generation script requires the packaged bundle and targets the resources",
  () => {
    const script = serverCompileCacheScript({
      bundle: "/opt/Houston/resources/app/apps/desktop/dist-electron/serverCompileCache.cjs",
      resources: "/opt/Houston/resources",
    });
    NodeAssert.match(
      script,
      /require\("\/opt\/Houston\/resources\/app\/apps\/desktop\/dist-electron\/serverCompileCache\.cjs"\)/,
    );
    NodeAssert.match(script, /generatePreparedServerCache\("\/opt\/Houston\/resources"\)/);
    NodeAssert.match(script, /process\.exit\(1\)/);
  },
);

NodeTest.test("the manifest reader accepts a generated cache", () => {
  const fixture = tempResources();
  try {
    fixture.manifest([ENTRY]);
    const manifest = readServerCompileCacheManifest(fixture.resources);
    NodeAssert.equal(manifest.runtime, "test-runtime");
    NodeAssert.deepEqual(manifest.entries, [ENTRY]);
  } finally {
    NodeFS.rmSync(fixture.root, { recursive: true, force: true });
  }
});

NodeTest.test("the manifest reader names the offending value", () => {
  const cases = [
    {
      write: () => {},
      error: /cannot read .*manifest\.json/,
    },
    {
      write: (fixture) => fixture.manifest([]),
      error: /entries \[\], expected a non-empty array/,
    },
    {
      write: (fixture) => fixture.manifest([{ ...ENTRY, file: "not-hex" }]),
      error: /file "not-hex", expected 8 hex characters/,
    },
    {
      write: (fixture) => fixture.manifest([{ ...ENTRY, module: "elsewhere/binCli.mjs" }]),
      error: /module "elsewhere\/binCli\.mjs", expected app\/apps\/server\/dist\/<file>\.mjs/,
    },
    {
      write: (fixture) => {
        fixture.manifest([{ ...ENTRY, file: "deadbeef" }]);
        NodeFS.rmSync(NodePath.join(fixture.resources, "server-compile-cache", "deadbeef"));
      },
      error: /names missing file deadbeef/,
    },
    {
      write: (fixture) => {
        fixture.manifest([ENTRY]);
        NodeFS.chmodSync(
          NodePath.join(fixture.resources, "server-compile-cache", ENTRY.file),
          0o600,
        );
      },
      error: /abcdef12: mode 0600, expected world-readable/,
    },
    {
      write: (fixture) => {
        fixture.manifest([ENTRY]);
        const path = NodePath.join(fixture.resources, "server-compile-cache", "manifest.json");
        NodeFS.writeFileSync(path, JSON.stringify({ format: 2, runtime: "x", entries: [ENTRY] }));
      },
      error: /format 2, expected 1/,
    },
  ];
  for (const { write, error } of cases) {
    const fixture = tempResources();
    try {
      write(fixture);
      NodeAssert.throws(() => readServerCompileCacheManifest(fixture.resources), error);
    } finally {
      NodeFS.rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

NodeTest.test("generation spawns once and returns the validated manifest", () => {
  const fixture = tempResources();
  try {
    const calls = [];
    const manifest = generateServerCompileCache({
      resources: fixture.resources,
      executable: "/opt/Houston/houston",
      env: {},
      spawnSync: (executable, args, options) => {
        calls.push({ executable, args, options });
        fixture.manifest([ENTRY]);
        return { status: 0 };
      },
    });
    NodeAssert.equal(calls.length, 1);
    NodeAssert.equal(calls[0].executable, "/opt/Houston/houston");
    NodeAssert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, "1");
    NodeAssert.equal(calls[0].options.timeout, GENERATION_TIMEOUT_MS);
    NodeAssert.equal(manifest.entries.length, 1);
  } finally {
    NodeFS.rmSync(fixture.root, { recursive: true, force: true });
  }
});

NodeTest.test(
  "generation fails loudly on a non-zero exit, a missing manifest or an un-runnable host",
  () => {
    const fixture = tempResources();
    try {
      NodeAssert.throws(
        () =>
          generateServerCompileCache({
            resources: fixture.resources,
            executable: "/opt/Houston/houston",
            env: {},
            spawnSync: () => ({ status: 7 }),
          }),
        /exited with 7/,
      );
      NodeAssert.throws(
        () =>
          generateServerCompileCache({
            resources: fixture.resources,
            executable: "/opt/Houston/houston",
            env: {},
            spawnSync: () => ({ status: 0 }),
          }),
        /cannot read .*manifest\.json/,
      );
      NodeAssert.throws(
        () =>
          generateServerCompileCache({
            resources: fixture.resources,
            executable: "/opt/Houston/houston",
            env: {},
            spawnSync: () => ({
              status: null,
              signal: "SIGTERM",
              error: Object.assign(new Error("spawnSync houston ETIMEDOUT"), { code: "ETIMEDOUT" }),
            }),
          }),
        /generation timed out after 5 minutes/,
      );
      NodeAssert.throws(
        () =>
          generateServerCompileCache({
            resources: fixture.resources,
            executable: "/opt/Houston/houston",
            env: {},
            spawnSync: () => ({ status: null, error: new Error("Exec format error") }),
          }),
        /cannot run \/opt\/Houston\/houston on this host: Exec format error/,
      );
    } finally {
      NodeFS.rmSync(fixture.root, { recursive: true, force: true });
    }
  },
);
