import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Gate from "./ProviderUpdateGate.ts";

class Reader extends Context.Service<Reader, { readonly gate: Gate.ProviderUpdateGateShape }>()(
  "@houston-app/cli/houston/runStart/ProviderUpdateGate.test/Reader",
) {}

const A = ProviderInstanceId.make("codex");
const B = ProviderInstanceId.make("opencode");

const withGate = <A, E>(effect: (gate: Gate.ProviderUpdateGateShape) => Effect.Effect<A, E>) =>
  Effect.service(Gate.ProviderUpdateGate).pipe(Effect.flatMap(effect), Effect.provide(Gate.layer));

describe("ProviderUpdateGate", () => {
  it.effect("marks only the named instances while the effect runs", () =>
    withGate((gate) =>
      Effect.gen(function* () {
        assert.isFalse(yield* gate.isUpdating(A));
        yield* gate.whileUpdating(
          [A],
          Effect.gen(function* () {
            assert.isTrue(yield* gate.isUpdating(A));
            assert.isFalse(yield* gate.isUpdating(B));
          }),
        );
        assert.isFalse(yield* gate.isUpdating(A));
      }),
    ),
  );

  it.effect("keeps an instance marked until every nested caller has finished", () =>
    withGate((gate) =>
      Effect.gen(function* () {
        yield* gate.whileUpdating(
          [A, B],
          Effect.gen(function* () {
            yield* gate.whileUpdating([A], Effect.void);
            assert.isTrue(yield* gate.isUpdating(A));
            assert.isTrue(yield* gate.isUpdating(B));
          }),
        );
        assert.isFalse(yield* gate.isUpdating(A));
        assert.isFalse(yield* gate.isUpdating(B));
      }),
    ),
  );

  it.effect("clears the mark when the effect fails", () =>
    withGate((gate) =>
      Effect.gen(function* () {
        yield* gate.whileUpdating([A], Effect.fail("install failed")).pipe(Effect.ignore);
        assert.isFalse(yield* gate.isUpdating(A));
      }),
    ),
  );

  it.effect("shares one gate between layers that each provide it to a consumer", () =>
    Effect.gen(function* () {
      const reader = yield* Reader;
      const gate = yield* Effect.service(Gate.ProviderUpdateGate);
      yield* gate.whileUpdating(
        [A],
        Effect.gen(function* () {
          assert.isTrue(yield* reader.gate.isUpdating(A));
        }),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.effect(
            Reader,
            Effect.map(Effect.service(Gate.ProviderUpdateGate), (gate) => Reader.of({ gate })),
          ).pipe(Layer.provide(Gate.layer)),
          Gate.layer,
        ),
      ),
    ),
  );
});
