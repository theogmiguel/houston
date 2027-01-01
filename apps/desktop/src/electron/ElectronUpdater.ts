// @effect-diagnostics nodeBuiltinImport:off -- the updater spawns the AppImage relaunch and the .deb install itself.
import * as NodeChildProcess from "node:child_process";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import type { AppUpdater } from "electron-updater";

type AutoUpdater = AppUpdater;
type ElectronUpdaterModule = typeof import("electron-updater");

// AppImageUpdater relaunches the new AppImage while this process and its
// keepalive pipes are still alive. Closing every descriptor Electron inherited
// lets the old AppImage mount exit; exec keeps the detached spawn semantics.
const APPIMAGE_CLOSE_INHERITED_FDS_SCRIPT =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in 0|1|2) ;; *) eval "exec $fd>&-" 2>/dev/null ;; esac; done; exec "$@"';

export const appImageCloseInheritedFdsCommand = (
  command: string,
  args: readonly string[] = [],
): { readonly command: "bash"; readonly args: ReadonlyArray<string> } => ({
  command: "bash",
  args: ["-c", APPIMAGE_CLOSE_INHERITED_FDS_SCRIPT, "bash", command, ...args],
});

export const APPIMAGE_FILENAME_UPDATED_LOG = "AppImage filename updated after an update install.";

export const logAppImageFilenameUpdated =
  (log: (message: string) => void): ((path: string) => void) =>
  () =>
    log(APPIMAGE_FILENAME_UPDATED_LOG);

const APPIMAGE_SPAWN_PATCHED = Symbol.for("@houston-app/desktop/appimage-spawn-patched");

interface AppImageUpdaterPrototype {
  spawnLog?: (
    cmd: string,
    args?: string[],
    env?: NodeJS.ProcessEnv,
    stdio?: NodeChildProcess.StdioOptions,
  ) => Promise<boolean>;
  [APPIMAGE_SPAWN_PATCHED]?: boolean;
}

const patchAppImageSpawnLog = (
  module: typeof import("electron-updater"),
  autoUpdater: AutoUpdater,
): void => {
  // oxlint-disable-next-line houston/no-global-process-runtime -- the updater patch runs before the Effect runtime exists.
  if (process.platform !== "linux" || !(autoUpdater instanceof module.AppImageUpdater)) return;
  const prototype = module.AppImageUpdater.prototype as unknown as AppImageUpdaterPrototype;
  if (prototype[APPIMAGE_SPAWN_PATCHED] === true) return;
  prototype.spawnLog = function (cmd, args = [], env, stdio = "ignore") {
    const wrapped = appImageCloseInheritedFdsCommand(cmd, args);
    return new Promise<boolean>((resolve, reject) => {
      try {
        const child = NodeChildProcess.spawn(wrapped.command, [...wrapped.args], {
          stdio,
          env,
          detached: true,
        });
        child.on("error", reject);
        child.unref();
        if (child.pid !== undefined) resolve(true);
      } catch (error) {
        reject(error);
      }
    });
  };
  prototype[APPIMAGE_SPAWN_PATCHED] = true;
};

interface DebUpdaterInternals {
  readonly installerPath: string | null;
  readonly downloadedUpdateHelper: { readonly downloadedFileInfo: unknown } | null;
  quitAndInstallCalled: boolean;
  readonly app: { relaunch: () => void };
  readonly _logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  hasCommand: (cmd: string) => boolean;
  detectPackageManager: (pms: Array<string>) => string;
  runCommandWithSudoIfNeeded: (commandWithArgs: Array<string>) => string;
  spawnSyncLog: (cmd: string, args?: Array<string>, env?: object) => string;
  sanitizeEnvPath: (envPath: string) => string;
  doInstall: (options: { readonly isForceRunAfter: boolean }) => boolean;
  quitAndInstall: (isSilent: boolean, isForceRunAfter: boolean) => void;
}

// pkexec exits 126 when the authentication dialog is dismissed and 127 when authorization is
// refused. electron-updater's apt-get fallback would only ask for the password a second time.
const PKEXEC_AUTHORIZATION_EXIT_CODES: ReadonlySet<number> = new Set([126, 127]);

// pkexec visits every descriptor below the soft limit; an inherited limit near 1e9 stalls it for
// minutes. The shell lowers only a higher limit, and installs anyway if it cannot.
const LIMIT_INSTALL_OPEN_FILES = '[ "$(ulimit -n)" -le 1024 ] 2>/dev/null || ulimit -S -n 1024;';

const isPkexecAuthorizationExit = (command: string, exitCode: number | null): boolean =>
  command === "pkexec" && exitCode !== null && PKEXEC_AUTHORIZATION_EXIT_CODES.has(exitCode);

const summarizeDebStderr = (stderr: string): string | undefined => {
  const line = stderr
    .split(/[\r\n]+/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line ? line.slice(0, 240) : undefined;
};

// Only retry with `apt-get install -f -y` when dpkg actually reported unmet dependencies.
// Otherwise a failed dpkg (e.g. dpkg lock held by unattended-upgrades) would trigger a second
// password prompt and `apt-get install -f -y` would exit 0 with nothing upgraded.
const DEB_DEPENDENCY_ERROR_PATTERN = /depend|abhängig|зависим/i;

export class DebInstallCommandError extends Schema.TaggedError<DebInstallCommandError>()(
  "DebInstallCommandError",
  {
    command: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    stderr: Schema.optional(Schema.String),
  },
) {
  get authorizationDenied(): boolean {
    return isPkexecAuthorizationExit(this.command, this.exitCode);
  }

  get hasDependencyError(): boolean {
    return this.stderr !== undefined && DEB_DEPENDENCY_ERROR_PATTERN.test(this.stderr);
  }

  override get message(): string {
    const detail = this.stderr ? summarizeDebStderr(this.stderr) : undefined;
    if (this.authorizationDenied) {
      return this.exitCode === 127
        ? `pkexec exited with code 127 (expected 0): authorization was refused or no polkit authentication agent is running, so the update was not installed.${detail ? ` (${detail})` : ""}`
        : `pkexec exited with code ${this.exitCode} (expected 0): the authentication dialog was dismissed or authorization was refused, so the update was not installed.`;
    }
    return `${this.command} exited with code ${this.exitCode ?? "null"} (expected 0) while installing the .deb update${detail ? `: ${detail}` : "."}`;
  }
}

const isDebInstallCommandError = Schema.is(DebInstallCommandError);

// DebUpdater runs pkexec/sudo and dpkg through spawnSync, which freezes the main thread for the
// whole polkit prompt and install. This resolves the exact command it would run (sudo choice,
// quoting, PATH sanitizing) and runs it asynchronously instead.
const runWithSudoInBackground = (
  module: ElectronUpdaterModule,
  updater: DebUpdaterInternals,
  commandWithArgs: Array<string>,
): Promise<void> => {
  const spawnSyncLog = (module.DebUpdater.prototype as unknown as DebUpdaterInternals).spawnSyncLog;
  let resolved: { readonly cmd: string; readonly args: Array<string> } | undefined;
  updater.spawnSyncLog = function (cmd, args = [], env) {
    if (cmd === "command") return spawnSyncLog.call(this, cmd, args, env);
    resolved = { cmd, args };
    return "";
  };
  try {
    updater.runCommandWithSudoIfNeeded(commandWithArgs);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).spawnSyncLog;
  }
  if (resolved === undefined) {
    return Promise.reject(
      new Error(
        `electron-updater resolved no install command for ${commandWithArgs[0] ?? "<empty>"}; expected one sudo or package manager invocation.`,
      ),
    );
  }
  const { cmd, args } = resolved;
  updater._logger.info(`Executing: ${cmd} with args: ${args}`);
  return new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(`${LIMIT_INSTALL_OPEN_FILES} ${cmd}`, args, {
      env: { ...process.env, PATH: updater.sanitizeEnvPath(process.env.PATH ?? "") },
      shell: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) return resolve();
      updater._logger.error(stderr);
      const trimmedStderr = stderr.trim();
      reject(
        new DebInstallCommandError({
          command: cmd,
          exitCode: status,
          ...(trimmedStderr.length > 0 ? { stderr: trimmedStderr.slice(0, 1024) } : {}),
        }),
      );
    });
  });
};

/** Installs the downloaded .deb without blocking, then lets electron-updater relaunch and quit. */
const installDebInBackground = async (
  module: ElectronUpdaterModule,
  updater: DebUpdaterInternals,
  options: { readonly isSilent: boolean; readonly isForceRunAfter: boolean },
  beforeQuit: () => Promise<void>,
): Promise<void> => {
  if (updater.quitAndInstallCalled) return;
  const installerPath = updater.installerPath;
  if (installerPath === null || updater.downloadedUpdateHelper?.downloadedFileInfo == null) {
    throw new Error(
      "No downloaded update file to install; expected a downloaded .deb before quitAndInstall.",
    );
  }
  if (!updater.hasCommand("dpkg") && !updater.hasCommand("apt")) {
    throw new Error("Neither dpkg nor apt command found. Cannot install .deb package.");
  }
  // Only the first command is recorded: the runner never throws, so upstream's fallback never runs.
  let install: Array<string> | undefined;
  module.DebUpdater.installWithCommandRunner(
    updater.detectPackageManager(["dpkg", "apt"]) as "dpkg" | "apt",
    installerPath,
    (commandWithArgs) => {
      install ??= commandWithArgs;
    },
    updater._logger,
  );
  if (install === undefined) {
    throw new Error("electron-updater chose no .deb install command; expected dpkg or apt.");
  }
  const installCommand = install;
  updater.quitAndInstallCalled = true;
  try {
    await runWithSudoInBackground(module, updater, installCommand).catch((error: unknown) => {
      if (installCommand[0] !== "dpkg") throw error;
      if (
        isDebInstallCommandError(error) &&
        (error.authorizationDenied || !error.hasDependencyError)
      ) {
        throw error;
      }
      updater._logger.warn(String(error instanceof Error ? error.message : error));
      updater._logger.warn(
        "dpkg installation failed, trying to fix broken dependencies with apt-get",
      );
      return runWithSudoInBackground(module, updater, ["apt-get", "install", "-f", "-y"]);
    });
  } finally {
    updater.quitAndInstallCalled = false;
  }
  await beforeQuit();
  // The package is installed; electron-updater's own quitAndInstall relaunches and quits.
  updater.doInstall = function ({ isForceRunAfter }) {
    if (isForceRunAfter) this.app.relaunch();
    return true;
  };
  try {
    updater.quitAndInstall(options.isSilent, options.isForceRunAfter);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).doInstall;
  }
};

/** Callers share one load; a rejected load is forgotten, so the next use tries again. */
export const loadUntilSuccess = <A>(load: () => Promise<A>): (() => Promise<A>) => {
  let pending: Promise<A> | undefined;
  return () =>
    (pending ??= load().catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
};

// electron-updater and its dependencies are evaluated on first use, not at launch.
const loadAutoUpdater = loadUntilSuccess(() =>
  import("electron-updater").then((module) => {
    const autoUpdater = module.autoUpdater;
    patchAppImageSpawnLog(module, autoUpdater);
    // The path is local state, so it stays out of logs and telemetry.
    autoUpdater.on(
      "appimage-filename-updated",
      logAppImageFilenameUpdated((message) => autoUpdater.logger?.info(message)),
    );
    return { module, autoUpdater };
  }),
);
const withLoadedUpdater = <A, E = never, R = never>(
  f: (loaded: {
    readonly module: ElectronUpdaterModule;
    readonly autoUpdater: AutoUpdater;
  }) => Effect.Effect<A, E, R>,
) => Effect.promise(loadAutoUpdater).pipe(Effect.flatMap(f));
const withAutoUpdater = <A, E = never, R = never>(
  f: (updater: AutoUpdater) => Effect.Effect<A, E, R>,
) => withLoadedUpdater(({ autoUpdater }) => f(autoUpdater));

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0];

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    /** `beforeQuit` runs once the update is installed, right before the app relaunches and quits. */
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
      readonly beforeQuit?: Effect.Effect<void>;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@houston-app/desktop/electron/ElectronUpdater") {}

/** @public */
export const make = ElectronUpdater.of({
  setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function (options) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.setFeedURL(options);
      return Effect.void;
    });
  }),
  setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.autoDownload = value;
      return Effect.void;
    });
  }),
  setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.autoInstallOnAppQuit = value;
      return Effect.void;
    });
  }),
  setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.channel = channel;
      return Effect.void;
    });
  }),
  setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.allowPrerelease = value;
      return Effect.void;
    });
  }),
  allowDowngrade: withAutoUpdater((autoUpdater) => Effect.succeed(autoUpdater.allowDowngrade)),
  setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.allowDowngrade = value;
      return Effect.void;
    });
  }),
  setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
    return withAutoUpdater((autoUpdater) => {
      autoUpdater.fullChangelog = value;
      return Effect.void;
    });
  }),
  setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
    function (value) {
      return withAutoUpdater((autoUpdater) => {
        autoUpdater.disableDifferentialDownload = value;
        return Effect.void;
      });
    },
  ),
  checkForUpdates: withAutoUpdater((autoUpdater) => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => autoUpdater.checkForUpdates(),
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  downloadUpdate: withAutoUpdater((autoUpdater) => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => autoUpdater.downloadUpdate(),
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function ({
    isSilent,
    isForceRunAfter,
    beforeQuit = Effect.void,
  }) {
    return withLoadedUpdater(({ module, autoUpdater }) => {
      const channel = autoUpdater.channel;
      const toError = (cause: unknown) =>
        new ElectronUpdaterQuitAndInstallError({
          channel,
          isSilent,
          isForceRunAfter,
          cause,
        });
      if (autoUpdater instanceof module.DebUpdater) {
        return Effect.context<never>().pipe(
          Effect.map((context) => Effect.runPromiseWith(context)),
          Effect.flatMap((runPromise) =>
            Effect.tryPromise({
              try: () =>
                installDebInBackground(
                  module,
                  autoUpdater as unknown as DebUpdaterInternals,
                  { isSilent, isForceRunAfter },
                  () => runPromise(beforeQuit),
                ),
              catch: toError,
            }),
          ),
        );
      }
      return beforeQuit.pipe(
        Effect.andThen(
          Effect.try({
            try: () => autoUpdater.quitAndInstall(isSilent, isForceRunAfter),
            catch: toError,
          }),
        ),
      );
    });
  }),
  on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
    const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
    return withAutoUpdater((autoUpdater) => {
      const eventTarget = autoUpdater as unknown as {
        on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
        removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
      };
      return Effect.acquireRelease(
        Effect.sync(() => {
          eventTarget.on(eventName, untypedListener);
        }),
        () =>
          Effect.sync(() => {
            eventTarget.removeListener(eventName, untypedListener);
          }),
      );
    }).pipe(Effect.asVoid);
  }),
});

export const layer = Layer.succeed(ElectronUpdater, make);
