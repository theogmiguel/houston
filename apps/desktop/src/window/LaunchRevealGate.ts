import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/**
 * Holds the first main-window reveal until the renderer has painted and the launch may
 * show the app. A failed start does not release it: the startup recovery window owns that
 * path and releases the reveal when it closes.
 */
export interface LaunchRevealGate {
  /** The window painted its first frame (`ready-to-show`, or `did-finish-load` on Linux). */
  readonly windowPainted: Effect.Effect<void>;
  readonly awaitWindowPainted: Effect.Effect<void>;
  readonly backendReady: Effect.Effect<void>;
  /** Records the failure without releasing the reveal. */
  readonly backendFailed: Effect.Effect<void>;
  readonly awaitBackendReady: Effect.Effect<void>;
}

export const makeLaunchRevealGate: Effect.Effect<LaunchRevealGate> = Effect.gen(function* () {
  const windowPainted = yield* Deferred.make<void>();
  const backendReady = yield* Deferred.make<void>();
  const backendFailed = yield* Deferred.make<void>();
  return {
    windowPainted: Deferred.succeed(windowPainted, undefined).pipe(Effect.asVoid),
    awaitWindowPainted: Deferred.await(windowPainted),
    backendReady: Deferred.succeed(backendReady, undefined).pipe(Effect.asVoid),
    backendFailed: Deferred.succeed(backendFailed, undefined).pipe(Effect.asVoid),
    awaitBackendReady: Deferred.await(backendReady),
  };
});

/**
 * Reveals the main window once it has painted and the launch may show it: when the
 * backend is ready, or when the covering window (the connecting splash or the startup
 * recovery window) is gone. A failed start alone never reveals, because the startup
 * recovery window takes the splash down and stays up until the user closes it.
 */
export const revealWhenLaunchSettles = Effect.fn("LaunchRevealGate.revealWhenLaunchSettles")(
  function* (input: {
    readonly gate: LaunchRevealGate;
    readonly coveringExists: Effect.Effect<boolean>;
    /** Completes when the covering window closes, so a dismissed splash cannot hide the app. */
    readonly coveringClosed: Effect.Effect<void>;
    readonly quitting: Effect.Effect<boolean>;
    readonly reveal: Effect.Effect<void>;
  }) {
    yield* input.gate.awaitWindowPainted;
    if (yield* input.coveringExists) {
      yield* Effect.race(input.gate.awaitBackendReady, input.coveringClosed);
    }
    if (yield* input.quitting) return;
    yield* input.reveal;
  },
);
