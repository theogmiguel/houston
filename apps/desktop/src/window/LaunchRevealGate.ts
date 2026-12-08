import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/**
 * Holds the first main-window reveal until the renderer has painted and the primary
 * backend has settled. A failed start settles it too, so the window opens on the error
 * view instead of staying hidden behind the connecting splash.
 */
export interface LaunchRevealGate {
  /** The window painted its first frame (`ready-to-show`, or `did-finish-load` on Linux). */
  readonly windowPainted: Effect.Effect<void>;
  readonly awaitWindowPainted: Effect.Effect<void>;
  readonly backendReady: Effect.Effect<void>;
  readonly backendFailed: Effect.Effect<void>;
  readonly awaitBackendSettled: Effect.Effect<void>;
}

export const makeLaunchRevealGate: Effect.Effect<LaunchRevealGate> = Effect.gen(function* () {
  const windowPainted = yield* Deferred.make<void>();
  const backendSettled = yield* Deferred.make<void>();
  const settleBackend = Deferred.succeed(backendSettled, undefined).pipe(Effect.asVoid);
  return {
    windowPainted: Deferred.succeed(windowPainted, undefined).pipe(Effect.asVoid),
    awaitWindowPainted: Deferred.await(windowPainted),
    backendReady: settleBackend,
    backendFailed: settleBackend,
    awaitBackendSettled: Deferred.await(backendSettled),
  };
});

/**
 * Reveals the main window once it has painted and, while the connecting splash covers
 * it, once the backend has settled or the splash is gone. Without a splash there is
 * nothing to cover the window, so it reveals as soon as it paints.
 */
export const revealAfterBackendSettles = Effect.fn("LaunchRevealGate.revealAfterBackendSettles")(
  function* (input: {
    readonly gate: LaunchRevealGate;
    readonly splashExists: Effect.Effect<boolean>;
    /** Completes when the splash window closes, so a dismissed splash cannot hide the app. */
    readonly splashClosed: Effect.Effect<void>;
    readonly quitting: Effect.Effect<boolean>;
    readonly reveal: Effect.Effect<void>;
  }) {
    yield* input.gate.awaitWindowPainted;
    if (yield* input.splashExists) {
      yield* Effect.race(input.gate.awaitBackendSettled, input.splashClosed);
    }
    if (yield* input.quitting) return;
    yield* input.reveal;
  },
);
