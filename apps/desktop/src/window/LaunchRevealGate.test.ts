import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeLaunchRevealGate, revealWhenLaunchSettles } from "./LaunchRevealGate.ts";

const coverWithSplash = Effect.succeed(true);
const splashStaysOpen = Effect.never;

describe("launch reveal gate", () => {
  it.effect("a failed start keeps the splash-covered window hidden until the covering closes", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const coveringClosed = yield* Deferred.make<void>();
      const reveal = yield* revealWhenLaunchSettles({
        gate,
        coveringExists: coverWithSplash,
        coveringClosed: Deferred.await(coveringClosed),
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* Effect.yieldNow;
      // Still behind the splash: the renderer painted, but the server has not settled.
      assert.isFalse(yield* Deferred.isDone(revealed));

      // The failure is recorded, not revealed: startup recovery owns that path.
      yield* gate.backendFailed;
      yield* Effect.yieldNow;
      assert.isFalse(yield* Deferred.isDone(revealed));

      // The startup recovery window closed: the covering surface is gone.
      yield* Deferred.succeed(coveringClosed, undefined);
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("a ready backend reveals the painted window", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealWhenLaunchSettles({
        gate,
        coveringExists: coverWithSplash,
        coveringClosed: splashStaysOpen,
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.backendReady;
      yield* gate.windowPainted;
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("without a splash the window reveals as soon as it paints", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealWhenLaunchSettles({
        gate,
        coveringExists: Effect.succeed(false),
        coveringClosed: splashStaysOpen,
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("closing the splash reveals the painted window without waiting for the backend", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const coveringClosed = yield* Deferred.make<void>();
      const reveal = yield* revealWhenLaunchSettles({
        gate,
        coveringExists: coverWithSplash,
        coveringClosed: Deferred.await(coveringClosed),
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* Effect.yieldNow;
      // The splash still covers the window, so the backend keeps it hidden.
      assert.isFalse(yield* Deferred.isDone(revealed));

      // The user closed the only visible window; the painted app takes over.
      yield* Deferred.succeed(coveringClosed, undefined);
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("a quit in progress reveals nothing", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealWhenLaunchSettles({
        gate,
        coveringExists: coverWithSplash,
        coveringClosed: splashStaysOpen,
        quitting: Effect.succeed(true),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* gate.backendReady;
      yield* Fiber.join(reveal);
      assert.isFalse(yield* Deferred.isDone(revealed));
    }),
  );
});
