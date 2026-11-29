import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { stoppingPoll } from "./signals.ts";

const ticks = Stream.fromIterable([undefined, undefined, undefined]);

const counted = Effect.gen(function* () {
  const calls = yield* Ref.make(0);
  const count = Ref.updateAndGet(calls, (n) => n + 1);
  return { calls, count };
});

describe("the stopping count's poll", () => {
  it.effect("asks once per tick while the switch is off", () =>
    Effect.gen(function* () {
      const { calls, count } = yield* counted;
      const values = yield* Stream.runCollect(
        stoppingPoll({ switches: Stream.empty, initiallyOn: false, ticks, count }),
      );
      assert.deepEqual(values, [1, 2, 3]);
      assert.equal(yield* Ref.get(calls), 3);
    }),
  );

  it.effect("asks nothing while the switch is on, so only an off surface pays for it", () =>
    Effect.gen(function* () {
      const { calls, count } = yield* counted;
      const values = yield* Stream.runCollect(
        stoppingPoll({ switches: Stream.empty, initiallyOn: true, ticks, count }),
      );
      assert.deepEqual(values, []);
      assert.equal(yield* Ref.get(calls), 0);
    }),
  );
});
