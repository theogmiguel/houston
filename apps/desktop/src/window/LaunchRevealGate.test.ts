import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeLaunchRevealGate, revealAfterBackendSettles } from "./LaunchRevealGate.ts";

const coverWithSplash = Effect.succeed(true);

describe("launch reveal gate", () => {
  it.effect("a failed start settles the splash-covered window onto the error view", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealAfterBackendSettles({
        gate,
        splashExists: coverWithSplash,
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* Effect.yieldNow;
      // Still behind the splash: the renderer painted, but the server has not settled.
      assert.isFalse(yield* Deferred.isDone(revealed));

      yield* gate.backendFailed;
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("a ready backend reveals the painted window", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealAfterBackendSettles({
        gate,
        splashExists: coverWithSplash,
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
      const reveal = yield* revealAfterBackendSettles({
        gate,
        splashExists: Effect.succeed(false),
        quitting: Effect.succeed(false),
        reveal: Deferred.succeed(revealed, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.forkChild);

      yield* gate.windowPainted;
      yield* Fiber.join(reveal);
      assert.isTrue(yield* Deferred.isDone(revealed));
    }),
  );

  it.effect("a quit in progress reveals nothing", () =>
    Effect.gen(function* () {
      const gate = yield* makeLaunchRevealGate;
      const revealed = yield* Deferred.make<void>();
      const reveal = yield* revealAfterBackendSettles({
        gate,
        splashExists: coverWithSplash,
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
