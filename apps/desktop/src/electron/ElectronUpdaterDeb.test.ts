// @effect-diagnostics nodeBuiltinImport:off -- a synchronous fs watcher proves the main thread stays free.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { autoUpdater, DebUpdater } from "electron-updater";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively and picks its autoUpdater class from
// resources/package-type the first time the singleton is read.
const electronApp = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const NodeHoistedFS = process.getBuiltinModule("node:fs");
  const NodeOs = process.getBuiltinModule("node:os");
  const NodePath = process.getBuiltinModule("node:path");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const resourcesPath = NodeHoistedFS.mkdtempSync(
    NodePath.join(NodeOs.tmpdir(), "houston-deb-resources-"),
  );
  NodeHoistedFS.writeFileSync(NodePath.join(resourcesPath, "package-type"), "deb");
  Object.assign(process, { resourcesPath });
  const state = { relaunches: 0, quits: 0, onQuit: (): void => undefined };
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "Houston",
      isPackaged: true,
      relaunch: () => {
        state.relaunches += 1;
      },
      quit: () => {
        state.quits += 1;
        state.onQuit();
      },
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return state;
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

const inheritedPath = process.env.PATH ?? "";
const isDebInstallCommandError = Schema.is(ElectronUpdater.DebInstallCommandError);

/** Puts fake pkexec, dpkg and apt-get first on PATH and points the updater at a downloaded .deb. */
const fakeDebInstall = (tools: {
  readonly pkexec: string;
  readonly dpkg: (dir: string) => string;
  readonly aptGet: (dir: string) => string;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-deb-install-" });
    const bin = path.join(dir, "bin");
    yield* fileSystem.makeDirectory(bin);
    const scripts = { pkexec: tools.pkexec, dpkg: tools.dpkg(dir), "apt-get": tools.aptGet(dir) };
    for (const [name, script] of Object.entries(scripts)) {
      yield* fileSystem.writeFileString(path.join(bin, name), `#!/bin/bash\n${script}\n`);
      yield* fileSystem.chmod(path.join(bin, name), 0o755);
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => vi.stubEnv("PATH", `${bin}:${inheritedPath}`)),
      () => Effect.sync(() => vi.unstubAllEnvs()),
    );

    assert.instanceOf(autoUpdater, DebUpdater);
    autoUpdater.logger = null;
    const debPath = path.join(dir, "Houston-1.0.1-amd64.deb");
    // A finished install leaves the singleton marked as installing, as the app is about to quit.
    Object.assign(autoUpdater, {
      quitAndInstallCalled: false,
      downloadedUpdateHelper: {
        file: debPath,
        downloadedFileInfo: { isAdminRightsRequired: false },
      },
    });
    return { dir, debPath };
  });

/** Sets this process's soft open-file limit, which the install commands inherit, then restores it. */
const withSoftOpenFileLimit = (limit: number) => {
  const prlimit = (...args: Array<string>) =>
    NodeChildProcess.execFileSync("prlimit", [`--pid=${process.pid}`, ...args], {
      encoding: "utf8",
    });
  return Effect.acquireRelease(
    Effect.sync(() => {
      const previous = prlimit("--nofile", "--noheadings", "--output=SOFT").trim();
      prlimit(`--nofile=${limit}:`);
      return previous;
    }),
    (previous) => Effect.sync(() => prlimit(`--nofile=${previous}:`)),
  );
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater .deb install",
  () => {
    it.live("keeps the main process responsive while dpkg installs, then quits", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { dir, debPath } = yield* fakeDebInstall({
          pkexec: '[ "$1" = --disable-internal-agent ] && shift\nexec "$@"',
          // Blocks on one read of a FIFO that only the main event loop's watcher writes to. The
          // read's bound only lets a blocked main thread (the bug) fail instead of hanging forever.
          dpkg: (dir) =>
            `mkfifo '${dir}/released'\nexec 3<>'${dir}/released'\ntouch '${dir}/started'\nread -t 10 _ <&3 || exit 1\necho "$@" > '${dir}/installed'`,
          aptGet: () => "exit 1",
        });
        const releasedPath = path.join(dir, "released");
        const installedPath = path.join(dir, "installed");
        const quit = yield* Deferred.make<void>();
        electronApp.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);
        const relaunchesBefore = electronApp.relaunches;

        // The watcher fires only if the main thread is free while dpkg runs.
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            NodeFS.watch(dir, (_event, name) => {
              if (name !== "started") return;
              // Non-blocking: once dpkg has given up there is no reader, and the open fails instead
              // of wedging the main thread.
              try {
                const fifo = NodeFS.openSync(
                  releasedPath,
                  NodeFS.constants.O_WRONLY | NodeFS.constants.O_NONBLOCK,
                );
                NodeFS.writeSync(fifo, "\n");
                NodeFS.closeSync(fifo);
              } catch {}
            }),
          ),
          (watcher) => Effect.sync(() => watcher.close()),
        );

        let installedBeforeQuit: boolean | undefined;
        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({
          isSilent: true,
          isForceRunAfter: true,
          beforeQuit: Effect.sync(() => {
            installedBeforeQuit = NodeFS.existsSync(installedPath);
          }),
        });
        yield* Deferred.await(quit);

        assert.strictEqual(
          (yield* fileSystem.readFileString(installedPath)).trim(),
          `-i ${debPath}`,
        );
        assert.isTrue(installedBeforeQuit);
        assert.strictEqual(electronApp.relaunches - relaunchesBefore, 1);
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );

    it.live("fails without a second password prompt when the polkit dialog is dismissed", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { dir } = yield* fakeDebInstall({
          // pkexec's exit code when the user dismisses the authentication dialog.
          pkexec: "exit 126",
          dpkg: () => "exit 0",
          aptGet: (dir) => `touch '${dir}/apt-get-ran'`,
        });
        const relaunchesBefore = electronApp.relaunches;
        const quitsBefore = electronApp.quits;
        let beforeQuitRan = false;

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        const error = yield* electronUpdater
          .quitAndInstall({
            isSilent: true,
            isForceRunAfter: true,
            beforeQuit: Effect.sync(() => {
              beforeQuitRan = true;
            }),
          })
          .pipe(Effect.flip);

        assert.strictEqual(error._tag, "ElectronUpdaterQuitAndInstallError");
        assert.isTrue(isDebInstallCommandError(error.cause));
        assert.include(String((error.cause as Error).message), "pkexec exited with code 126");
        assert.isFalse(NodeFS.existsSync(path.join(dir, "apt-get-ran")));
        assert.isFalse(beforeQuitRan);
        assert.strictEqual(electronApp.relaunches, relaunchesBefore);
        assert.strictEqual(electronApp.quits, quitsBefore);
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );

    it.live(
      "fails without running apt-get when dpkg fails for a non-dependency reason like a lock",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { dir } = yield* fakeDebInstall({
            pkexec: '[ "$1" = --disable-internal-agent ] && shift\nexec "$@"',
            dpkg: () =>
              'echo "dpkg: error: dpkg frontend lock was locked by another process" >&2\nexit 2',
            aptGet: (dir) => `touch '${dir}/apt-get-ran'\nexit 0`,
          });
          const relaunchesBefore = electronApp.relaunches;
          const quitsBefore = electronApp.quits;
          let beforeQuitRan = false;

          const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
          const error = yield* electronUpdater
            .quitAndInstall({
              isSilent: true,
              isForceRunAfter: true,
              beforeQuit: Effect.sync(() => {
                beforeQuitRan = true;
              }),
            })
            .pipe(Effect.flip);

          assert.strictEqual(error._tag, "ElectronUpdaterQuitAndInstallError");
          assert.isTrue(isDebInstallCommandError(error.cause));
          assert.include(
            String((error.cause as Error).message),
            "dpkg frontend lock was locked by another process",
          );
          assert.isFalse(NodeFS.existsSync(path.join(dir, "apt-get-ran")));
          assert.isFalse(beforeQuitRan);
          assert.strictEqual(electronApp.relaunches, relaunchesBefore);
          assert.strictEqual(electronApp.quits, quitsBefore);
        }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );

    it.live("runs apt-get install -f -y when dpkg reports unmet dependencies", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { dir } = yield* fakeDebInstall({
          pkexec: '[ "$1" = --disable-internal-agent ] && shift\nexec "$@"',
          dpkg: () =>
            'echo "dpkg: dependency problems prevent configuration of houston:" >&2\nexit 1',
          aptGet: (dir) => `touch '${dir}/apt-get-ran'\nexit 0`,
        });
        const quit = yield* Deferred.make<void>();
        electronApp.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);
        const relaunchesBefore = electronApp.relaunches;

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({
          isSilent: true,
          isForceRunAfter: true,
        });
        yield* Deferred.await(quit);

        assert.isTrue(NodeFS.existsSync(path.join(dir, "apt-get-ran")));
        assert.strictEqual(electronApp.relaunches - relaunchesBefore, 1);
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );

    it.live("explains missing polkit agent on pkexec exit 127", () =>
      Effect.gen(function* () {
        yield* fakeDebInstall({
          pkexec:
            'echo "Error executing command as another user: No authentication agent found" >&2\nexit 127',
          dpkg: () => "exit 0",
          aptGet: () => "exit 0",
        });

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        const error = yield* electronUpdater
          .quitAndInstall({
            isSilent: true,
            isForceRunAfter: true,
          })
          .pipe(Effect.flip);

        assert.strictEqual(error._tag, "ElectronUpdaterQuitAndInstallError");
        assert.isTrue(isDebInstallCommandError(error.cause));
        assert.include(String((error.cause as Error).message), "no polkit authentication agent");
        assert.include(String((error.cause as Error).message), "No authentication agent found");
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );

    // pkexec visits every descriptor below the soft limit. Setting the inherited one here keeps
    // the assertion meaningful on a machine whose own limit is already 1024.
    it.live.each([
      { inherited: 4096, expected: 1024 },
      { inherited: 512, expected: 512 },
    ])(
      "runs both install commands with $expected open files when $inherited are inherited",
      ({ inherited, expected }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { dir } = yield* fakeDebInstall({
            pkexec:
              'ulimit -Sn >> "$(dirname "$0")/../limits"\n[ "$1" = --disable-internal-agent ] && shift\nexec "$@"',
            dpkg: () =>
              'echo "dpkg: dependency problems prevent configuration of houston:" >&2\nexit 1',
            aptGet: () => "exit 0",
          });
          yield* withSoftOpenFileLimit(inherited);
          const quit = yield* Deferred.make<void>();
          electronApp.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);

          const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
          yield* electronUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
          yield* Deferred.await(quit);

          assert.strictEqual(
            yield* fileSystem.readFileString(path.join(dir, "limits")),
            `${expected}\n${expected}\n`,
          );
        }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );
  },
);
