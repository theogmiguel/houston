/* oxlint-disable houston/no-global-process-runtime -- Runs in the packaged engine before an Effect runtime exists. */
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeV8 from "node:v8";
import * as NodeZlib from "node:zlib";
import * as NodeURL from "node:url";

export const runtimeIdentity = () =>
  [
    process.versions.electron,
    process.version,
    process.platform,
    process.arch,
    NodeV8.cachedDataVersionTag(),
  ].join("-");

// Node 24's portable key is CRC32 of the one-byte ESM type followed by the relative filename.
// Generation verifies this against files produced by the packaged engine before shipping them.
export const cacheKey = (active: string, filename: string) =>
  NodeZlib.crc32(NodePath.relative(active, filename), NodeZlib.crc32(Buffer.from([1])))
    .toString(16)
    .padStart(8, "0");

export function seedPreparedCache(prepared: string, active: string, runtime: string): boolean {
  try {
    const manifest: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
    );
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      !("format" in manifest) ||
      manifest.format !== 1 ||
      !("runtime" in manifest) ||
      manifest.runtime !== runtime ||
      !("entries" in manifest) ||
      !Array.isArray(manifest.entries) ||
      manifest.entries.length === 0
    )
      return false;
    for (const entry of manifest.entries) {
      if (
        typeof entry?.module !== "string" ||
        typeof entry?.file !== "string" ||
        !/^[a-f0-9]{8}$/.test(entry.file) ||
        !/^((app|server)\.asar|app)\/apps\/server\/dist\/[^/\\]+\.mjs$/.test(entry.module)
      )
        return false;
      const source = NodePath.join(prepared, entry.file);
      const destination = NodePath.join(
        active,
        cacheKey(active, NodePath.join(NodePath.dirname(prepared), entry.module)),
      );
      try {
        // Node replaces cache files atomically. A directory link would instead allow writes into signed resources.
        if (process.platform === "win32") NodeFS.linkSync(source, destination);
        else NodeFS.symlinkSync(source, destination);
      } catch {}
      if (!NodeFS.existsSync(destination)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// A seeded server skips its startup flush. Windows force-kills it on quit, so it keeps
// flushing there, or modules the shipped cache lacks would recompile at every launch.
export const skipsStartupFlush = (seeded: boolean, platform: NodeJS.Platform) =>
  seeded && platform !== "win32";

export interface PreparedServerCacheLayout {
  readonly kind: "asar" | "unpacked";
  /** Directory holding the `app`/`server.asar` entry and the prepared cache sibling. */
  readonly resources: string;
}

/**
 * Matches packaged server entries: Windows `server.asar`/`app.asar` archives and the
 * unpacked `app/apps/server/dist` layout Linux and macOS ship with `asar: false`.
 * Dev entries (`<repo>/apps/server/dist`) match neither shape. Separator-agnostic so
 * the pure matching is testable for every layout on any host.
 */
export function resolvePreparedServerCacheLayout(entry: string): PreparedServerCacheLayout | null {
  const archiveResources = entry.match(/^(.*)[\\/](?:app|server)\.asar[\\/]/)?.[1];
  if (archiveResources !== undefined) return { kind: "asar", resources: archiveResources };
  const unpackedResources = entry.match(/^(.*)[\\/]app[\\/]apps[\\/]server[\\/]dist[\\/]/)?.[1];
  if (unpackedResources !== undefined) return { kind: "unpacked", resources: unpackedResources };
  return null;
}

export function enablePreparedServerCache(entry: string, cacheRoot: string): boolean {
  try {
    const layout = resolvePreparedServerCacheLayout(entry);
    if (!layout) return false;
    const resources = NodeFS.realpathSync(layout.resources);
    // Keep different installations and builds separate without reading or copying their source files.
    const prepared = NodePath.join(resources, "server-compile-cache");
    // Unpacked layouts also describe dev/mac trees, so only take the prepared path when a
    // cache actually shipped; the caller then keeps its plain compile-cache fallback.
    if (
      (layout.kind === "unpacked" || process.env.APPIMAGE) &&
      !NodeFS.existsSync(NodePath.join(prepared, "manifest.json"))
    )
      return false;
    const identity = NodeZlib.crc32(resources).toString(16);
    NodeFS.mkdirSync(NodePath.join(cacheRoot, "server"), { recursive: true });
    const directory = process.env.APPIMAGE
      ? NodeFS.mkdtempSync(NodePath.join(cacheRoot, "server", "appimage-"))
      : NodePath.join(cacheRoot, "server", identity);
    if (process.env.APPIMAGE) {
      // Each mount has different module paths; discard its links rather than accumulating caches.
      process.once("exit", () => {
        try {
          NodeFS.rmSync(directory, { recursive: true, force: true });
        } catch {}
      });
    }
    const result = NodeModule.enableCompileCache({
      directory,
      portable: true,
    });
    const active = NodeModule.getCompileCacheDir();
    if (result.status !== NodeModule.constants.compileCacheStatus.ENABLED || !active) return false;
    const seeded = seedPreparedCache(prepared, active, runtimeIdentity());
    if (skipsStartupFlush(seeded, process.platform))
      Reflect.set(globalThis, Symbol.for("houston.preparedServerCache"), true);
    return true;
  } catch {
    return false;
  }
}

// Shipping the generated cache adds about 11 MB to the installed app; accepted for the faster
// first server start after an install or update (exception recorded in its pull request).
export async function generatePreparedServerCache(resourcesInput: string): Promise<void> {
  const resources = NodeFS.realpathSync(resourcesInput);
  const prepared = NodePath.join(resources, "server-compile-cache");
  // Linux and macOS ship a plain `app` directory (`asar: false`), not an archive.
  const archive = NodeFS.existsSync(NodePath.join(resources, "server.asar"))
    ? "server.asar"
    : NodeFS.existsSync(NodePath.join(resources, "app.asar"))
      ? "app.asar"
      : "app";
  const dist = NodePath.join(resources, archive, "apps/server/dist");
  NodeFS.mkdirSync(prepared, { recursive: true });
  const result = NodeModule.enableCompileCache({ directory: prepared, portable: true });
  if (result.status !== NodeModule.constants.compileCacheStatus.ENABLED)
    throw new Error("Cannot enable release compile cache");
  const cli = NodeFS.readdirSync(dist).find((file) => /^binCli-.*\.mjs$/.test(file));
  if (!cli) throw new Error("Missing bundled server CLI");
  await import(NodeURL.pathToFileURL(NodePath.join(dist, cli)).href);
  NodeModule.flushCompileCache();
  const active = NodeModule.getCompileCacheDir()!;
  const entries = NodeFS.readdirSync(dist)
    .filter((file) => file.endsWith(".mjs"))
    .flatMap((file) => {
      const key = cacheKey(active, NodePath.join(dist, file));
      if (!NodeFS.existsSync(NodePath.join(active, key))) return [];
      const destination = NodePath.join(prepared, key);
      NodeFS.copyFileSync(NodePath.join(active, key), destination);
      // Node writes cache entries 0600; the deb installs them root-owned, so an
      // installed user could not read them. World-readable is what makes them usable.
      NodeFS.chmodSync(destination, 0o644);
      return [{ module: `${archive}/apps/server/dist/${file}`, file: key }];
    });
  if (!entries.some((entry) => entry.module.endsWith(`/${cli}`)))
    throw new Error("Packaged engine cache key format is unsupported");
  const manifest = NodePath.join(prepared, "manifest.json");
  NodeFS.writeFileSync(
    manifest,
    JSON.stringify({ format: 1, runtime: runtimeIdentity(), entries }),
  );
  NodeFS.chmodSync(manifest, 0o644);
  NodeFS.rmSync(active, { recursive: true });
}
