import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  acquireDesktopSingleInstanceLock,
  isUpdateRelaunchLaunch,
  runPrimaryLaunch,
} from "./DesktopApp.ts";

describe("primary launch sequence", () => {
  it.effect("opens the main window before the server can report ready", () =>
    Effect.gen(function* () {
      const order: string[] = [];
      const record = (name: string) => Effect.sync(() => void order.push(name));
      const windowCreated = yield* Deferred.make<void>();
      const serverReady = yield* Deferred.make<void>();

      const launch = yield* runPrimaryLaunch({
        showConnectingSplash: record("splash"),
        publishStarting: record("starting"),
        createMainWindow: record("main-window").pipe(
          Effect.andThen(Deferred.succeed(windowCreated, undefined)),
        ),
        startBackend: Deferred.await(serverReady).pipe(Effect.andThen(record("server-ready"))),
        startActivation: record("activation"),
        reconcileWsl: record("wsl"),
      }).pipe(Effect.forkChild);

      yield* Deferred.await(windowCreated);
      // The renderer is already loading while the readiness probe is still pending.
      assert.deepStrictEqual(order, ["splash", "starting", "main-window"]);

      yield* Deferred.succeed(serverReady, undefined);
      yield* Fiber.join(launch);
      assert.deepStrictEqual(order, [
        "splash",
        "starting",
        "main-window",
        "server-ready",
        "activation",
        "wsl",
      ]);
    }),
  );
});

describe("update relaunch detection", () => {
  it("recognises the environment electron-updater passes to the new AppImage", () => {
    assert.isTrue(
      isUpdateRelaunchLaunch({ appImageSilentInstall: "true", restartMarkerFresh: false }),
    );
  });

  it("recognises the restart marker the install writes before quitting", () => {
    assert.isTrue(
      isUpdateRelaunchLaunch({ appImageSilentInstall: undefined, restartMarkerFresh: true }),
    );
  });

  it("treats any other launch as an ordinary one", () => {
    assert.isFalse(
      isUpdateRelaunchLaunch({ appImageSilentInstall: undefined, restartMarkerFresh: false }),
    );
    assert.isFalse(
      isUpdateRelaunchLaunch({ appImageSilentInstall: "false", restartMarkerFresh: false }),
    );
  });
});

describe("single instance lock during an update relaunch", () => {
  it.effect("keeps retrying until the old process releases the lock", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const lockHeld = yield* acquireDesktopSingleInstanceLock({
        updateRelaunch: true,
        requestLock: Effect.sync(() => {
          attempts += 1;
          return attempts >= 3;
        }),
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      assert.isTrue(yield* Fiber.join(lockHeld));
      assert.strictEqual(attempts, 3);
    }),
  );

  it.effect("gives up after the bounded window when the lock never frees", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const lockHeld = yield* acquireDesktopSingleInstanceLock({
        updateRelaunch: true,
        requestLock: Effect.sync(() => {
          attempts += 1;
          return false;
        }),
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust("20 seconds");
      assert.isFalse(yield* Fiber.join(lockHeld));
      assert.isAbove(attempts, 1);
    }),
  );

  it.effect("does not retry an ordinary second launch", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const lockHeld = yield* acquireDesktopSingleInstanceLock({
        updateRelaunch: false,
        requestLock: Effect.sync(() => {
          attempts += 1;
          return false;
        }),
      });
      assert.isFalse(lockHeld);
      assert.strictEqual(attempts, 1);
    }),
  );
});
