#!/usr/bin/env node
/* oxlint-disable houston/no-global-process-runtime -- Standalone packaging hook has no Effect runtime. */
// electron-builder `afterPack` hook: compiles the V8 cache under the binary that ships (the
// runtime identity includes Electron's version), before signing so a macOS signature seals it.
// Linux requires the cache; Windows and macOS ship without it when it cannot be generated.

const NodeChildProcess = require("node:child_process");
const NodeFS = require("node:fs");
const NodeOS = require("node:os");
const NodePath = require("node:path");

const SERVER_COMPILE_CACHE = "server-compile-cache";
const MANIFEST_FILE = "manifest.json";
// The desktop bundle that re-exports generatePreparedServerCache.
const GENERATOR_BUNDLE = "apps/desktop/dist-electron/serverCompileCache.cjs";
// Mirrors builder-util's Arch enum, the value electron-builder hands the hook.
const ARCH_NAMES = ["ia32", "x64", "armv7l", "arm64", "universal"];
const ENTRY_MODULE = /^apps\/server\/dist\/[^/\\]+\.mjs$/;
const ENTRY_FILE = /^[a-f0-9]{8}$/;
// The build step carries signing and publishing credentials, which compiling the server never needs.
const CREDENTIAL_VARIABLE = /^(WIN_)?CSC_|^(APPLE|AZURE|TAURI_SIGNING)_|TOKEN|SECRET|PASSWORD/i;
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

/**
 * Where electron-builder put the packaged app. `appRoot` and `serverRoot` are the
 * resources entries holding the desktop bundles and the server: Windows archives
 * both, Linux and macOS ship one plain directory.
 */
function resolvePackagedLayout(context) {
  const { appOutDir, electronPlatformName: platform, packager } = context;
  if (platform === "linux") {
    const executableName = packager?.platformSpecificBuildOptions?.executableName;
    if (typeof executableName !== "string" || executableName === "") {
      throw new Error("[after-pack] the Linux build config names no executableName");
    }
    return {
      resources: NodePath.join(appOutDir, "resources"),
      executable: NodePath.join(appOutDir, executableName),
      appRoot: "app",
      serverRoot: "app",
    };
  }
  const product = packager?.appInfo?.productFilename;
  if (typeof product !== "string" || product === "") {
    throw new Error(
      `[after-pack] productFilename ${JSON.stringify(product)}, expected the packaged app's name`,
    );
  }
  if (platform === "win32") {
    return {
      resources: NodePath.join(appOutDir, "resources"),
      executable: NodePath.join(appOutDir, `${product}.exe`),
      appRoot: "app.asar",
      serverRoot: "server.asar",
    };
  }
  if (platform === "darwin") {
    const contents = NodePath.join(appOutDir, `${product}.app`, "Contents");
    return {
      resources: NodePath.join(contents, "Resources"),
      executable: NodePath.join(contents, "MacOS", product),
      appRoot: "app",
      serverRoot: "app",
    };
  }
  throw new Error(
    `[after-pack] platform ${JSON.stringify(platform)}, expected linux, win32 or darwin`,
  );
}

/**
 * The packaged binary is the target architecture, so a cross-architecture build
 * cannot run it to generate a cache that matches. Fail with both names.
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
      `[after-pack] cannot generate the server compile cache for ${input.platform ?? "linux"}/${normalizedTarget} on a ${input.hostArch} host: the packaged binary cannot run here. Build on the target architecture.`,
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
  for (const name of Object.keys(env)) {
    if (CREDENTIAL_VARIABLE.test(name)) delete env[name];
  }
  return { executable: input.executable, args: [input.script], env };
}

/** Reads and checks the manifest the runtime consumes; throws with the offending value. */
function readServerCompileCacheManifest(resources, serverRoot = "app") {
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
    if (
      typeof entry?.module !== "string" ||
      !entry.module.startsWith(`${serverRoot}/`) ||
      !ENTRY_MODULE.test(entry.module.slice(serverRoot.length + 1))
    ) {
      throw new Error(
        `[after-pack] ${path}: module ${JSON.stringify(entry?.module)}, expected ${serverRoot}/apps/server/dist/<file>.mjs`,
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
        bundle: NodePath.join(input.resources, input.appRoot ?? "app", GENERATOR_BUNDLE),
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
  return readServerCompileCacheManifest(input.resources, input.serverRoot);
}

async function buildPackagedCache(context) {
  assertRunnableTarget({
    arch: context.arch,
    hostArch: process.arch,
    platform: context.electronPlatformName,
  });
  const manifest = generateServerCompileCache({
    ...resolvePackagedLayout(context),
    env: process.env,
  });
  console.log(
    `[after-pack] server compile cache: ${manifest.entries.length} entries, runtime ${manifest.runtime}`,
  );
}

/** electron-builder calls this after packing the unpacked app, before signing it. */
async function afterPack(context) {
  if (context.electronPlatformName === "linux") return buildPackagedCache(context);
  try {
    await buildPackagedCache(context);
  } catch (error) {
    // A partial or unverified cache must not ship.
    const { resources } = resolvePackagedLayout(context);
    NodeFS.rmSync(NodePath.join(resources, SERVER_COMPILE_CACHE), { recursive: true, force: true });
    // A workflow command makes the skip visible on the run summary, not only in the log.
    const prefix = process.env.GITHUB_ACTIONS === "true" ? "::warning::" : "";
    console.warn(
      `${prefix}[after-pack] no server compile cache in this package, so its first launch compiles cold: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

module.exports = {
  afterPack,
  assertRunnableTarget,
  generateServerCompileCache,
  GENERATION_TIMEOUT_MS,
  readServerCompileCacheManifest,
  resolvePackagedLayout,
  serverCompileCacheCommand,
  serverCompileCacheScript,
  SERVER_COMPILE_CACHE,
};
