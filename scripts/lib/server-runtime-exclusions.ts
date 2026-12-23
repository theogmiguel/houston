// @effect-diagnostics nodeBuiltinImport:off - Packaging runs before any Effect runtime exists.
/** Copies the staged server runtime without the files no code path loads on a target. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export type ServerRuntimePlatform = "linux" | "darwin";
export type ServerRuntimeArch = "x64" | "arm64";

export interface ServerRuntimeTarget {
  readonly platform: ServerRuntimePlatform;
  readonly arch: ServerRuntimeArch;
}

const NODE_PLATFORM: Record<ServerRuntimePlatform, string> = {
  linux: "linux",
  darwin: "darwin",
};

// Every platform node-pty ships a prebuild for; the archive targets are a subset.
const NODE_PLATFORMS = ["linux", "darwin", "win32"] as const;

// Per-surface on purpose: not shared with the desktop's UNLOADED_FILE_GLOBS
// (scripts/build-desktop-artifact.ts); both now keep @cursor/sdk-<target> because the SDK's
// sandbox locator needs it. The desktop's Windows server archive keeps the Linux
// package for its WSL server instead of the target's own.

// Files no runtime path loads on any platform: source maps and debug symbols serve
// debugging, type declarations serve the compiler, and a package's test/example trees
// and docs serve its own users. The server loads Cursor through require(), which
// resolves dist/cjs, and zod's @zod/source condition is zod's own dev-only path.
const UNLOADED_FILE_GLOBS = [
  "**/*.map",
  "**/*.pdb",
  "**/*.d.ts",
  "**/*.d.cts",
  "**/*.d.mts",
  "**/node_modules/**/{test,tests,__tests__,example,examples}/**",
  "**/node_modules/zod/src/**",
  "**/node_modules/koffi/{vendor,doc}/**",
  "**/node_modules/undici/docs/**",
  "**/node_modules/@cursor/sdk/dist/{esm,bundled}/**",
  // Web apps for Playwright's own CLI commands (show-trace, show, the HTML report), which Houston
  // never runs. vite/recorder stays: PWDEBUG makes the server's browser open it.
  "**/node_modules/playwright-core/lib/vite/{dashboard,htmlReport,traceViewer}/**",
] as const;

/** Every file that cannot load for `target`, as posix globs over the logical layout. */
export function resolveServerRuntimeExclusions(target: ServerRuntimeTarget): ReadonlyArray<string> {
  const platform = NODE_PLATFORM[target.platform];
  const foreignArch = target.arch === "arm64" ? "x64" : "arm64";
  return [
    ...UNLOADED_FILE_GLOBS,
    // node-pty ships a prebuild for every platform and architecture; only the
    // target's can load. ConPTY is the Windows console host.
    ...NODE_PLATFORMS.filter((other) => other !== platform).map(
      (other) => `**/node_modules/node-pty/prebuilds/${other}-*/**`,
    ),
    `**/node_modules/node-pty/prebuilds/${platform}-${foreignArch}/**`,
    // ConPTY is the Windows console host.
    "**/node_modules/node-pty/third_party/conpty/**",
    // ffi-rs loads the musl binding only without glibc (ffi-rs/index.js isMusl), and koffi only
    // in a musl process; Houston's Linux build requires glibc. koffi ships both in one package.
    ...(target.platform === "linux"
      ? [
          "**/node_modules/@yuuang/ffi-rs-linux-*-musl/**",
          "**/node_modules/@koromix/koffi-linux-*/musl_*/**",
        ]
      : []),
  ];
}

// pnpm keeps real files under node_modules/.pnpm/<pkg>/node_modules/<name>, and a
// package's bundled output can hold a second virtual store of its own.
const PNPM_VIRTUAL_STORE = /(^|\/)\.pnpm\/[^/]+\/node_modules\//g;

/**
 * Drops every pnpm virtual-store segment so the globs describe the resolved package
 * tree, which always sits under the staged `node_modules` root.
 */
export function logicalStagedPath(relativePath: string): string {
  const resolved = relativePath.replace(PNPM_VIRTUAL_STORE, "$1");
  return resolved.startsWith("node_modules/") ? resolved : `node_modules/${resolved}`;
}

/**
 * Node's glob matcher treats a leading dot as hidden, so `**` never crosses `.pnpm`.
 * Directories must carry a trailing slash for a `dir/**` glob to match them.
 * copyServerRuntime prunes excluded directories, so a dotfile inside one is staged as gone
 * even though this predicate, matching its file path alone, returns false.
 */
export function isExcludedServerRuntimePath(
  relativePath: string,
  globs: ReadonlyArray<string>,
): boolean {
  const logical = logicalStagedPath(relativePath);
  return globs.some((glob) => NodePath.posix.matchesGlob(logical, glob));
}

/** Stages `sourceDir` at `destinationDir`, pruning what `target` cannot load. */
export function copyServerRuntime(input: {
  readonly sourceDir: string;
  readonly destinationDir: string;
  readonly target: ServerRuntimeTarget;
}): void {
  const globs = resolveServerRuntimeExclusions(input.target);
  NodeFS.cpSync(input.sourceDir, input.destinationDir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => {
      const relativePath = NodePath.relative(input.sourceDir, source).split(NodePath.sep).join("/");
      if (relativePath === "") return true;
      const directory = NodeFS.lstatSync(source).isDirectory();
      return !isExcludedServerRuntimePath(directory ? `${relativePath}/` : relativePath, globs);
    },
  });
}
