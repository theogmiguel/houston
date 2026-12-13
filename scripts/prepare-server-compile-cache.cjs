#!/usr/bin/env node
/* oxlint-disable houston/no-global-process-runtime -- Standalone packaging hook has no Effect runtime. */
// electron-builder `afterPack` hook for Linux: generates the prepared V8 compile
// cache from the packed layout, under the exact binary that ships (the runtime
// identity includes Electron's version). Wired by the Linux build config only.

const NodeChildProcess = require("node:child_process");
const NodeFS = require("node:fs");
const NodeOS = require("node:os");
const NodePath = require("node:path");

const SERVER_COMPILE_CACHE = "server-compile-cache";
const MANIFEST_FILE = "manifest.json";
// The desktop bundle that re-exports generatePreparedServerCache.
const GENERATOR_BUNDLE = "app/apps/desktop/dist-electron/serverCompileCache.cjs";
// Mirrors builder-util's Arch enum, the value electron-builder hands the hook.
const ARCH_NAMES = ["ia32", "x64", "armv7l", "arm64", "universal"];
const ENTRY_MODULE = /^app\/apps\/server\/dist\/[^/\\]+\.mjs$/;
const ENTRY_FILE = /^[a-f0-9]{8}$/;
// Generation compiles the whole server graph in well under a minute; five minutes
// bounds a hung module without failing a slow CI runner.
const GENERATION_TIMEOUT_MS = 5 * 60 * 1000;

/** The deb installs the cache root-owned, so every shipped file must be world-readable. */
function assertWorldReadable(path) {
  const mode = NodeFS.statSync(path).mode & 0o777;
  if ((mode & 0o004) === 0) {
    throw new Error(
      `[after-pack] ${path}: mode 0${mode.toString(8).padStart(3, "0")}, expected world-readable (0644)`,
    );
  }
}

/** Where electron-builder puts the packaged resources for a Linux target. */
function resolveLinuxResources(appOutDir) {
  return NodePath.join(appOutDir, "resources");
}

/** The packaged host executable, named by the Linux `executableName` build option. */
function resolvePackagedExecutable(context) {
  const executableName = context.packager?.platformSpecificBuildOptions?.executableName;
  if (typeof executableName !== "string" || executableName === "") {
    throw new Error("[after-pack] the Linux build config names no executableName");
  }
  return NodePath.join(context.appOutDir, executableName);
}

/**
 * The packaged binary is the target architecture, so a cross-architecture Linux
 * build cannot run it to generate a cache that matches. Fail with both names.
 */
function assertRunnableTarget(input) {
  const target = ARCH_NAMES[input.arch];
  if (target === undefined) {
    throw new Error(`[after-pack] unsupported electron-builder arch ${input.arch}`);
  }
  // Node reports 32-bit ARM as "arm"; electron-builder names it armv7l.
  const normalizedTarget = target === "armv7l" ? "arm" : target;
  if (input.hostArch !== normalizedTarget) {
    throw new Error(
      `[after-pack] cannot generate the server compile cache for linux/${normalizedTarget} on a ${input.hostArch} host: the packaged binary cannot run here. Build on the target architecture.`,
    );
  }
}

/**
 * The generation program. It runs from a file, never `-e`: Electron's eval context
 * exposes `__filename` as "[eval]", which the bundled server reads through
 * `createRequire(typeof __filename === "string" ? __filename : import.meta.url)`.
 */
function serverCompileCacheScript(input) {
  return [
    `const { generatePreparedServerCache } = require(${JSON.stringify(input.bundle)});`,
    `generatePreparedServerCache(${JSON.stringify(input.resources)}).then(`,
    `() => process.exit(0),`,
    `(error) => { console.error(error); process.exit(1); },`,
    `);`,
  ].join("\n");
}

/** The headless generation command: the packaged binary acting as Node on a script file. */
function serverCompileCacheCommand(input) {
  const env = { ...input.env, ELECTRON_RUN_AS_NODE: "1" };
  // A compile cache inherited from the build shell makes generation refuse to start.
  delete env.NODE_COMPILE_CACHE;
  delete env.NODE_OPTIONS;
  delete env.APPIMAGE;
  return { executable: input.executable, args: [input.script], env };
}

/** Reads and checks the manifest the runtime consumes; throws with the offending value. */
function readServerCompileCacheManifest(resources) {
  const directory = NodePath.join(resources, SERVER_COMPILE_CACHE);
  const path = NodePath.join(directory, MANIFEST_FILE);
  let manifest;
  try {
    manifest = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `[after-pack] cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (manifest?.format !== 1) {
    throw new Error(`[after-pack] ${path}: format ${JSON.stringify(manifest?.format)}, expected 1`);
  }
  if (typeof manifest.runtime !== "string" || manifest.runtime === "") {
    throw new Error(
      `[after-pack] ${path}: runtime ${JSON.stringify(manifest.runtime)}, expected a string`,
    );
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    throw new Error(
      `[after-pack] ${path}: entries ${JSON.stringify(manifest.entries)}, expected a non-empty array`,
    );
  }
  for (const entry of manifest.entries) {
    if (typeof entry?.module !== "string" || !ENTRY_MODULE.test(entry.module)) {
      throw new Error(
        `[after-pack] ${path}: module ${JSON.stringify(entry?.module)}, expected app/apps/server/dist/<file>.mjs`,
      );
    }
    if (typeof entry.file !== "string" || !ENTRY_FILE.test(entry.file)) {
      throw new Error(
        `[after-pack] ${path}: file ${JSON.stringify(entry.file)}, expected 8 hex characters`,
      );
    }
    if (!NodeFS.existsSync(NodePath.join(directory, entry.file))) {
      throw new Error(
        `[after-pack] ${path}: entry ${entry.module} names missing file ${entry.file}`,
      );
    }
    assertWorldReadable(NodePath.join(directory, entry.file));
  }
  assertWorldReadable(path);
  return manifest;
}

/**
 * Generates the cache into the packaged resources and returns the validated
 * manifest. `spawnSync` is injectable so the packaging rule is testable.
 */
function generateServerCompileCache(input) {
  const prepared = NodePath.join(input.resources, SERVER_COMPILE_CACHE);
  NodeFS.rmSync(prepared, { recursive: true, force: true });
  const scriptDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-server-cache-"));
  try {
    const script = NodePath.join(scriptDir, "generate.cjs");
    NodeFS.writeFileSync(
      script,
      serverCompileCacheScript({
        bundle: NodePath.join(input.resources, GENERATOR_BUNDLE),
        resources: input.resources,
      }),
    );
    const command = serverCompileCacheCommand({
      executable: input.executable,
      script,
      env: input.env,
    });
    const spawn = input.spawnSync ?? NodeChildProcess.spawnSync;
    const result = spawn(command.executable, command.args, {
      env: command.env,
      stdio: "inherit",
      timeout: GENERATION_TIMEOUT_MS,
    });
    if (result.error?.code === "ETIMEDOUT") {
      throw new Error(
        `[after-pack] server compile cache generation timed out after ${GENERATION_TIMEOUT_MS / 60000} minutes`,
      );
    }
    if (result.error !== undefined) {
      throw new Error(
        `[after-pack] cannot run ${command.executable} on this host: ${result.error.message}`,
      );
    }
    if (result.status !== 0) {
      throw new Error(
        `[after-pack] server compile cache generation exited with ${result.status ?? `signal ${result.signal}`}`,
      );
    }
  } finally {
    NodeFS.rmSync(scriptDir, { recursive: true, force: true });
  }
  return readServerCompileCacheManifest(input.resources);
}

/** electron-builder calls this after packing `release/linux-unpacked`. */
async function afterPack(context) {
  assertRunnableTarget({ arch: context.arch, hostArch: process.arch });
  const resources = resolveLinuxResources(context.appOutDir);
  const executable = resolvePackagedExecutable(context);
  const manifest = generateServerCompileCache({
    resources,
    executable,
    env: process.env,
  });
  console.log(
    `[after-pack] server compile cache: ${manifest.entries.length} entries, runtime ${manifest.runtime}`,
  );
}

module.exports = {
  afterPack,
  assertRunnableTarget,
  generateServerCompileCache,
  GENERATION_TIMEOUT_MS,
  readServerCompileCacheManifest,
  resolveLinuxResources,
  resolvePackagedExecutable,
  serverCompileCacheCommand,
  serverCompileCacheScript,
  SERVER_COMPILE_CACHE,
};
