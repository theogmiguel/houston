import type { ProviderInstanceId } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import type { RunStartHold } from "./RunStartGate.ts";

export interface ProviderUpdateGateShape {
  /**
   * Marks the instances as updating while `effect` runs, and clears them when it ends, however
   * it ends. Calls nest: an instance stays marked until every caller has finished.
   */
  readonly whileUpdating: <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly isUpdating: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
}

/**
 * Tracks which provider instances have a CLI install in progress. A run started meanwhile would
 * spawn a half-replaced binary, so run admission asks this gate and waits for the install.
 */
export class ProviderUpdateGate extends Context.Service<
  ProviderUpdateGate,
  ProviderUpdateGateShape
>()("@houston-app/cli/houston/runStart/ProviderUpdateGate") {}

export const layer = Layer.effect(
  ProviderUpdateGate,
  Effect.gen(function* () {
    const updating = yield* Ref.make<ReadonlyMap<ProviderInstanceId, number>>(new Map());

    const adjust = (instanceIds: ReadonlyArray<ProviderInstanceId>, delta: 1 | -1) =>
      Ref.update(updating, (current) => {
        const next = new Map(current);
        for (const instanceId of new Set(instanceIds)) {
          const count = (next.get(instanceId) ?? 0) + delta;
          if (count > 0) next.set(instanceId, count);
          else next.delete(instanceId);
        }
        return next;
      });

    return ProviderUpdateGate.of({
      whileUpdating: Effect.fn("ProviderUpdateGate.whileUpdating")(function* (instanceIds, effect) {
        return yield* Effect.acquireUseRelease(
          adjust(instanceIds, 1),
          () => effect,
          () => adjust(instanceIds, -1),
        );
      }),
      // Read on every run start, so untraced: a span here would count against the span budget.
      isUpdating: Effect.fnUntraced(function* (instanceId) {
        return (yield* Ref.get(updating)).has(instanceId);
      }),
    });
  }),
);

/** The hold a run start gets while its provider's CLI is being replaced. */
export function providerUpdateHold(providerInstanceId: ProviderInstanceId): RunStartHold {
  return {
    type: "hold",
    releaseAt: null,
    reason: {
      kind: "provider_update",
      message: `Waiting for the provider update: ${providerInstanceId} is installing a new CLI version, so a new run cannot start. It starts when the update finishes.`,
      providerInstanceId,
    },
  };
}
