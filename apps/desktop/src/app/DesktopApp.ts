import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { DESKTOP_UPDATE_RESTART_MARKER_FILE } from "@houston-app/contracts";
import * as NetService from "@houston-app/shared/Net";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { installDesktopIpcHandlers } from "../ipc/DesktopIpcHandlers.ts";
import * as DesktopAppActivation from "./DesktopAppActivation.ts";
import * as DesktopAppIdentity from "./DesktopAppIdentity.ts";
import * as DesktopAppLinks from "./DesktopAppLinks.ts";
import * as DesktopApplicationMenu from "../window/DesktopApplicationMenu.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopBackendManager from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopServerStatus from "../backend/DesktopServerStatus.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyLocalStorage from "./DesktopLegacyLocalStorage.ts";
import * as DesktopLifecycle from "./DesktopLifecycle.ts";
import * as DesktopLinuxUrlHandler from "./DesktopLinuxUrlHandler.ts";
import * as DesktopObservability from "./DesktopObservability.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopCustomFrontend from "../houston/customFrontend/DesktopCustomFrontend.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopStartupRecovery from "./DesktopStartupRecovery.ts";
import * as DesktopState from "./DesktopState.ts";
import * as DesktopV1Cleanup from "./DesktopV1Cleanup.ts";
import * as DesktopRemoteUpdates from "../updates/DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../tray/DesktopTray.ts";
import * as DesktopWslBackend from "../wsl/DesktopWslBackend.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as HostProcess from "@houston-app/shared/HostProcess";

const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
const MAX_TCP_PORT = 65_535;
const DESKTOP_BACKEND_PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;

// Electron releases its single-instance object when a request fails, so the next
// call is a fresh attempt. An update relaunch races the old process, which still
// holds the lock while it exits.
const UPDATE_RELAUNCH_LOCK_RETRY_WINDOW = Duration.seconds(15);
const UPDATE_RELAUNCH_LOCK_RETRY_DELAY = Duration.millis(250);
// Matches the server's restart-marker TTL: an older marker is left over from a failed install, and
// trusting it would make an ordinary second launch spin on the lock.
const UPDATE_RESTART_MARKER_FRESHNESS = Duration.minutes(1);

export const isUpdateRelaunchLaunch = (input: {
  readonly appImageSilentInstall: string | undefined;
  readonly restartMarkerFresh: boolean;
}): boolean => input.appImageSilentInstall === "true" || input.restartMarkerFresh;

const detectUpdateRelaunch = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const env = yield* HostProcess.Environment;
  const marker = yield* fileSystem
    .stat(environment.path.join(environment.baseDir, "runtime", DESKTOP_UPDATE_RESTART_MARKER_FILE))
    .pipe(Effect.option);
  const now = yield* Clock.currentTimeMillis;
  const restartMarkerFresh = Option.match(
    Option.flatMap(marker, (info) => info.mtime),
    {
      onNone: () => false,
      onSome: (writtenAt) =>
        now - writtenAt.getTime() < Duration.toMillis(UPDATE_RESTART_MARKER_FRESHNESS),
    },
  );
  return isUpdateRelaunchLaunch({
    appImageSilentInstall: env.APPIMAGE_SILENT_INSTALL,
    restartMarkerFresh,
  });
});

export const acquireDesktopSingleInstanceLock = Effect.fn("desktop.app.acquireSingleInstanceLock")(
  function* (input: {
    readonly updateRelaunch: boolean;
    readonly requestLock: Effect.Effect<boolean>;
    readonly retryWindow?: Duration.Input;
  }): Effect.fn.Return<boolean> {
    if (yield* input.requestLock) return true;
    if (!input.updateRelaunch) return false;
    const retryWindow = Duration.toNanosUnsafe(
      input.retryWindow ?? UPDATE_RELAUNCH_LOCK_RETRY_WINDOW,
    );
    const startedAt = yield* Clock.monotonicTimeNanos;
    while ((yield* Clock.monotonicTimeNanos) - startedAt < retryWindow) {
      yield* Effect.sleep(UPDATE_RELAUNCH_LOCK_RETRY_DELAY);
      if (yield* input.requestLock) return true;
    }
    return false;
  },
);

const makeDesktopRunId = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((random) => random.uuidV4()),
  Effect.map((value) => value.replaceAll("-", "").slice(0, 12)),
);

export class DesktopBackendPortUnavailableError extends Schema.TaggedError<DesktopBackendPortUnavailableError>()(
  "DesktopBackendPortUnavailableError",
  {
    startPort: Schema.Int,
    maxPort: Schema.Int,
    hosts: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `No desktop backend port is available on hosts ${this.hosts.join(", ")} between ${this.startPort} and ${this.maxPort}.`;
  }
}

export class DesktopDevelopmentBackendPortRequiredError extends Schema.TaggedError<DesktopDevelopmentBackendPortRequiredError>()(
  "DesktopDevelopmentBackendPortRequiredError",
  {},
) {
  override get message(): string {
    return "HOUSTON_PORT is required in desktop development.";
  }
}

const { logInfo: logBootstrapInfo, logWarning: logBootstrapWarning } =
  DesktopObservability.makeComponentLogger("desktop-bootstrap");

const { logInfo: logStartupInfo, logError: logStartupError } =
  DesktopObservability.makeComponentLogger("desktop-startup");

const resolveDesktopBackendPort = Effect.fn("resolveDesktopBackendPort")(function* (
  configuredPort: Option.Option<number>,
) {
  if (Option.isSome(configuredPort)) {
    return {
      port: configuredPort.value,
      selectedByScan: false,
    } as const;
  }

  const net = yield* NetService.NetService;
  for (let port = DEFAULT_DESKTOP_BACKEND_PORT; port <= MAX_TCP_PORT; port += 1) {
    let availableOnEveryHost = true;

    for (const host of DESKTOP_BACKEND_PORT_PROBE_HOSTS) {
      if (!(yield* net.canListenOnHost(port, host))) {
        availableOnEveryHost = false;
        break;
      }
    }

    if (availableOnEveryHost) {
      return {
        port,
        selectedByScan: true,
      } as const;
    }
  }

  return yield* new DesktopBackendPortUnavailableError({
    startPort: DEFAULT_DESKTOP_BACKEND_PORT,
    maxPort: MAX_TCP_PORT,
    hosts: DESKTOP_BACKEND_PORT_PROBE_HOSTS,
  });
});

const handleFatalStartupError = Effect.fn("desktop.startup.handleFatalStartupError")(function* (
  stage: string,
  error: unknown,
): Effect.fn.Return<
  void,
  never,
  | DesktopShutdown.DesktopShutdown
  | DesktopState.DesktopState
  | ElectronApp.ElectronApp
  | ElectronDialog.ElectronDialog
> {
  const shutdown = yield* DesktopShutdown.DesktopShutdown;
  const state = yield* DesktopState.DesktopState;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const message = error instanceof Error ? error.message : String(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  yield* logStartupError("fatal startup error", {
    stage,
    message,
    ...(detail.length > 0 ? { detail } : {}),
  });
  const wasQuitting = yield* Ref.getAndSet(state.quitting, true);
  if (!wasQuitting) {
    yield* electronDialog.showErrorBox(
      "Houston failed to start",
      `Stage: ${stage}\n${message}${detail}`,
    );
  }
  yield* shutdown.request;
  yield* electronApp.quit;
});

const fatalStartupCause = <E>(stage: string, cause: Cause.Cause<E>) =>
  handleFatalStartupError(stage, Cause.pretty(cause)).pipe(Effect.andThen(Effect.failCause(cause)));

export interface PrimaryLaunchSteps<R = never> {
  readonly showConnectingSplash: Effect.Effect<unknown, never, R>;
  readonly publishStarting: Effect.Effect<unknown, never, R>;
  readonly createMainWindow: Effect.Effect<unknown, never, R>;
  readonly startBackend: Effect.Effect<unknown, never, R>;
  readonly startActivation: Effect.Effect<unknown, never, R>;
  readonly reconcileWsl: Effect.Effect<unknown, never, R>;
}

/**
 * Opens the connecting window before the primary backend starts, so the renderer
 * loads while the server boots. The renderer tolerates a server that appears later:
 * "starting" is published before the window exists, so its first read never says
 * that no server is running.
 */
/**
 * Starts the saved custom frontend in the background and opens the first window at once. The
 * window loads the bundle; `start` reloads it once the saved frontend answers, so a server that
 * never does costs the switch a probe timeout instead of delaying the window and the backend.
 */
export const openFirstWindowWhileFrontendStarts = <E, R, E2, R2>(
  startFrontend: Effect.Effect<void, E, R>,
  openWindow: Effect.Effect<void, E2, R2>,
) => Effect.forkScoped(startFrontend, { startImmediately: true }).pipe(Effect.andThen(openWindow));

export const runPrimaryLaunch = Effect.fn("desktop.app.runPrimaryLaunch")(function* <R>(
  steps: PrimaryLaunchSteps<R>,
): Effect.fn.Return<void, never, R> {
  yield* steps.showConnectingSplash;
  yield* steps.publishStarting;
  yield* steps.createMainWindow;
  yield* steps.startBackend;
  yield* steps.startActivation;
  yield* steps.reconcileWsl;
});

const stopAllPoolInstances = Effect.fn("desktop.app.stopAllPoolInstances")(
  function* (): Effect.fn.Return<void, never, DesktopBackendPool.DesktopBackendPool> {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const instances = yield* pool.list;
    yield* Effect.forEach(
      instances,
      (instance) => instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),
      { concurrency: "unbounded" },
    );
  },
);

const bootstrap = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
  const appActivation = yield* DesktopAppActivation.DesktopAppActivation;
  yield* logBootstrapInfo("bootstrap start");

  const settings = yield* desktopSettings.get;
  const electronProtocol = yield* ElectronProtocol.ElectronProtocol;
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  yield* electronProtocol.registerDesktopProtocol({
    scheme: ElectronProtocol.getDesktopScheme(environment.isDevelopment),
    custom: frontend.current,
    unavailablePage: frontend.unavailablePage,
    ...(environment.isDevelopment
      ? { targetOrigin: Option.getOrThrow(environment.devServerUrl) }
      : { assetDirectory: environment.clientAssetsDir }),
  });
  yield* installDesktopIpcHandlers();
  yield* logBootstrapInfo("bootstrap ipc handlers registered");
  // Before any window: the preload merges these items before the app reads storage.
  yield* (yield* DesktopLegacyLocalStorage.DesktopLegacyLocalStorage).load(
    yield* (yield* DesktopAppIdentity.DesktopAppIdentity).resolveUserDataPath,
  );

  yield* snapShot.initialize;

  if (!settings.localEnvironmentEnabled) {
    yield* logBootstrapInfo("bootstrap skipping local environment (disabled in settings)");
    if (!(yield* Ref.get(state.quitting))) {
      yield* openFirstWindowWhileFrontendStarts(
        frontend.start,
        desktopWindow.createMainIfBackendReady,
      );
    }
    return;
  }

  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const primaryBackend = yield* pool.primary;
  const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
  const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;

  if (environment.isDevelopment && Option.isNone(environment.configuredBackendPort)) {
    return yield* new DesktopDevelopmentBackendPortRequiredError();
  }

  const backendPortSelection = yield* resolveDesktopBackendPort(environment.configuredBackendPort);
  const backendPort = backendPortSelection.port;
  yield* logBootstrapInfo(
    backendPortSelection.selectedByScan
      ? "selected backend port via sequential scan"
      : "using configured backend port",
    {
      port: backendPort,
      ...(backendPortSelection.selectedByScan ? { startPort: DEFAULT_DESKTOP_BACKEND_PORT } : {}),
    },
  );

  if (settings.serverExposureMode !== environment.defaultDesktopSettings.serverExposureMode) {
    yield* logBootstrapInfo("bootstrap restoring persisted server exposure mode", {
      mode: settings.serverExposureMode,
    });
  }
  const serverExposureState = yield* serverExposure.configureFromSettings({ port: backendPort });
  const backendConfig = yield* serverExposure.backendConfig;
  yield* logBootstrapInfo("bootstrap resolved backend endpoint", {
    baseUrl: backendConfig.httpBaseUrl.href,
  });
  if (serverExposureState.endpointUrl) {
    yield* logBootstrapInfo("bootstrap enabled network access", {
      endpointUrl: serverExposureState.endpointUrl,
    });
  } else if (
    settings.serverExposureMode === "network-accessible" &&
    serverExposureState.mode === "local-only"
  ) {
    yield* logBootstrapWarning(
      "bootstrap fell back to local-only because no advertised network host was available",
    );
  }

  if (!(yield* Ref.get(state.quitting))) {
    yield* runPrimaryLaunch({
      showConnectingSplash: desktopWindow.showConnectingSplash({
        wsl: settings.wslOnly === true && settings.wslBackendEnabled === true,
      }),
      // The renderer reads the status from its first call: a cold launch must not
      // answer "no server" while the server is still starting.
      publishStarting: (yield* DesktopServerStatus.DesktopServerStatus).starting({
        baseDir: environment.baseDir,
        logPath: DesktopBackendPool.primaryServerLogFilePath(environment),
      }),
      createMainWindow: openFirstWindowWhileFrontendStarts(
        frontend.start,
        desktopWindow.createMainEarly,
      ).pipe(
        Effect.catch((error) =>
          logStartupError("failed to open the main window before the server", { error }),
        ),
      ),
      startBackend: primaryBackend.start.pipe(
        Effect.andThen(logBootstrapInfo("bootstrap backend start requested")),
      ),
      startActivation: appActivation.start.pipe(
        Effect.tap(() => logBootstrapInfo("desktop app control socket ready")),
        Effect.catch((error) =>
          logStartupError("desktop app control socket unavailable", { error }),
        ),
      ),
      reconcileWsl: Effect.forkScoped(wslBackend.reconcile),
    });
  }
}).pipe(Effect.withSpan("desktop.bootstrap"));

const startup = Effect.gen(function* () {
  const appIdentity = yield* DesktopAppIdentity.DesktopAppIdentity;
  const applicationMenu = yield* DesktopApplicationMenu.DesktopApplicationMenu;
  const electronApp = yield* ElectronApp.ElectronApp;
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const linuxUrlHandler = yield* DesktopLinuxUrlHandler.DesktopLinuxUrlHandler;
  const appLinks = yield* DesktopAppLinks.DesktopAppLinks;
  const shellEnvironment = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const preReadyElectronOptions = yield* DesktopPreReadyPlatform.DesktopPreReadyElectronOptions;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const previewPasskeys = yield* PreviewPasskeys.PreviewPasskeys;
  const desktopTray = yield* DesktopTray.DesktopTray;

  yield* shellEnvironment.installIntoProcess;
  const hasCommandLinePasswordStore =
    preReadyElectronOptions.linuxPasswordStoreCommandLine !== null;
  const linuxElectronOptions =
    environment.platform === "linux" && !hasCommandLinePasswordStore
      ? DesktopPreReadyPlatform.resolveEarlyLinuxElectronOptionsFromProcess(
          yield* HostProcess.HomeDirectory,
        )
      : preReadyElectronOptions.linux;
  if (linuxElectronOptions !== null && !hasCommandLinePasswordStore) {
    if (
      linuxElectronOptions.passwordStore !== null ||
      preReadyElectronOptions.linux?.passwordStore !== null
    ) {
      yield* electronApp.removeCommandLineSwitch("password-store");
    }
    if (linuxElectronOptions.passwordStore !== null) {
      yield* electronApp.appendCommandLineSwitch(
        "password-store",
        linuxElectronOptions.passwordStore,
      );
    }
  }
  const userDataPath = yield* appIdentity.resolveUserDataPath;
  yield* electronApp.setName(environment.appName);
  yield* electronApp.setPath("userData", userDataPath);
  // A second launch must focus the running window instead of opening another profile.
  const updateRelaunch = yield* detectUpdateRelaunch;
  const hasSingleInstanceLock = yield* acquireDesktopSingleInstanceLock({
    updateRelaunch,
    requestLock: electronApp.requestSingleInstanceLock,
  });
  if (!hasSingleInstanceLock) {
    yield* electronApp.quit;
    return yield* Effect.interrupt;
  }
  yield* logStartupInfo("runtime logging configured", { logDir: environment.logDir });
  yield* desktopSettings.load;

  if (linuxElectronOptions !== null) {
    yield* logStartupInfo("linux password store configured", {
      passwordStore: hasCommandLinePasswordStore
        ? "command-line"
        : (linuxElectronOptions.passwordStore ?? "electron-default"),
      xdgCurrentDesktop: process.env.XDG_CURRENT_DESKTOP ?? null,
      xdgSessionDesktop: process.env.XDG_SESSION_DESKTOP ?? null,
    });
  }

  yield* appIdentity.configure;
  yield* lifecycle.register;
  yield* appLinks.configure;

  yield* electronApp.whenReady.pipe(
    Effect.withSpan("desktop.electron.whenReady"),
    Effect.catchCause((cause) => fatalStartupCause("whenReady", cause)),
  );
  yield* logStartupInfo("app ready");
  // Build the service so the cleanup runs once at startup in packaged builds, as the
  // installed host does, even when Settings never asks for its report.
  yield* DesktopV1Cleanup.DesktopV1Cleanup;
  if (environment.platform === "linux") {
    const selectedBackend = yield* safeStorage.selectedStorageBackend;
    yield* logStartupInfo("safe storage ready", {
      backend: Option.getOrElse(selectedBackend, () => "unknown"),
    });
  }
  yield* appIdentity.configure;
  yield* previewPasskeys.configure;
  yield* applicationMenu.configure;
  // electron-updater loads after the first window, off the path to it.
  yield* updates.configure(DesktopUpdates.afterFirstWindow(yield* DesktopState.DesktopState));
  yield* DesktopRemoteUpdates.listen;
  yield* DesktopStartupRecovery.listen;
  yield* linuxUrlHandler.register;
  yield* desktopTray.initialize.pipe(
    Effect.catchCause((cause) => logStartupError("desktop tray unavailable", { cause })),
  );
  yield* bootstrap.pipe(Effect.catchCause((cause) => fatalStartupCause("bootstrap", cause)));
}).pipe(Effect.withSpan("desktop.startup"));

const scopedProgram = Effect.scoped(
  Effect.gen(function* () {
    const runId = yield* makeDesktopRunId;
    yield* Effect.annotateLogsScoped({ scope: "desktop", runId });
    yield* Effect.annotateCurrentSpan({ scope: "desktop", runId });

    const shutdown = yield* DesktopShutdown.DesktopShutdown;
    const rendererHistory = yield* DesktopRendererHistory.DesktopRendererHistory;

    yield* Effect.addFinalizer(() =>
      // Quit can outrun layer finalizers; stop pooled backends here so they receive SIGTERM before OS teardown.
      stopAllPoolInstances().pipe(
        Effect.ensuring(rendererHistory.shutdown),
        Effect.ensuring(shutdown.markComplete),
        Effect.withSpan("desktop.app.shutdown"),
      ),
    );

    yield* startup;
    yield* shutdown.awaitRequest;
  }),
);

export const program = scopedProgram.pipe(Effect.withSpan("desktop.app"));
