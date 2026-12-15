// @effect-diagnostics globalDate:off globalDateInEffect:off - `daily` reads its time of day on the machine clock, which only a local Date spells.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { type WorkflowDefinition, sleep, workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { cron, daily, every } from "../../workflows/triggers.ts";
import { Tick } from "../../workflows/triggers.ts";
import { primitivesHarness } from "./primitives.testkit.ts";

const inEnvironment = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const at = (iso: string) => Date.parse(iso);
const ID = "cron:0 9 * * *:UTC";

const daily9 = workflow(
  "nine",
  { version: 1, payload: Tick, triggers: [cron("0 9 * * *", { timezone: "UTC" })] },
  () => Effect.void,
);

/** Runs a sweep and reads what it did: the runs by key, and the next time each trigger saved. */
const world = Effect.gen(function* () {
  const workflows = yield* Workflows.Workflows;
  const sql = yield* SqlClient.SqlClient;
  return {
    sweep: workflows.sweep,
    runs: Effect.map(
      Effect.orDie(sql<{ idempotency_key: string; status: string; detail: string | null }>`
        SELECT idempotency_key, status, detail FROM workflow_runs ORDER BY started_at, rowid
      `),
      (rows) =>
        rows.map((row) => ({ key: row.idempotency_key, status: row.status, detail: row.detail })),
    ),
    saved: Effect.map(
      Effect.orDie(
        sql<{
          trigger_id: string;
          next_at: string;
        }>`SELECT trigger_id, next_at FROM workflow_triggers`,
      ),
      (rows) =>
        Object.fromEntries(
          rows
            .filter((row) => !row.trigger_id.endsWith("#queued"))
            .map((row) => [row.trigger_id, row.next_at]),
        ),
    ),
    workflows,
  };
});

const scenario = <A>(
  definition: WorkflowDefinition,
  body: (
    harness: Effect.Success<typeof world>,
    controls: { readonly clock: { readonly close: Effect.Effect<void> } },
  ) => Effect.Effect<A, never, never>,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot, clock, database } = yield* primitivesHarness({ definitions: [definition] });
      yield* clock.close;
      return yield* boot(
        Effect.gen(function* () {
          const harness = yield* world;
          return yield* body(harness, { clock });
        }).pipe(Effect.provide(database)),
      );
    }),
  );

/**
 * Server stops and starts: each `phase` is a server that runs its sweep at the time the test clock
 * has been set to, so a clock set between phases is a clock that jumped while the server was down
 * and no sweep saw the time in between.
 */
const phases = (
  definition: WorkflowDefinition,
  body: (
    phase: <A>(
      time: string,
      use: (harness: Effect.Success<typeof world>) => Effect.Effect<A, never, never>,
    ) => Effect.Effect<A, never, never>,
  ) => Effect.Effect<void, never, never>,
) =>
  inEnvironment(
    Effect.gen(function* () {
      const { boot, clock, database } = yield* primitivesHarness({ definitions: [definition] });
      yield* clock.close;
      yield* body((time, use) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(at(time));
          return yield* Effect.orDie(
            boot(
              Effect.gen(function* () {
                return yield* use(yield* world);
              }).pipe(Effect.provide(database)),
            ),
          );
        }),
      );
    }),
  );

const keyAt = (iso: string) => `trigger:nine/${ID}:${iso}`;

it.effect("a cron schedule runs at each time it names, once", () =>
  scenario(daily9, (it_) =>
    Effect.gen(function* () {
      yield* it_.sweep;
      assert.deepStrictEqual(yield* it_.saved, { [`nine/${ID}`]: "1970-01-01T09:00:00.000Z" });
      yield* TestClock.setTime(at("1970-01-01T09:00:30Z"));
      yield* it_.sweep;
      yield* it_.sweep;
      assert.deepStrictEqual(
        (yield* it_.runs).map((run) => run.key),
        [keyAt("1970-01-01T09:00:00.000Z")],
      );
      assert.deepStrictEqual(yield* it_.saved, { [`nine/${ID}`]: "1970-01-02T09:00:00.000Z" });
      yield* TestClock.setTime(at("1970-01-02T09:00:10Z"));
      yield* it_.sweep;
      assert.lengthOf(yield* it_.runs, 2);
    }),
  ),
);

it.effect("a time missed by more than ten minutes is skipped, one inside them still runs", () =>
  phases(daily9, (phase) =>
    Effect.gen(function* () {
      yield* phase("1970-01-01T00:00:00Z", (it_) => it_.sweep);
      // Back at 09:20: the 09:00 run is not made up.
      yield* phase("1970-01-01T09:20:00Z", (it_) =>
        Effect.gen(function* () {
          yield* it_.sweep;
          assert.lengthOf(yield* it_.runs, 0);
          assert.deepStrictEqual(yield* it_.saved, { [`nine/${ID}`]: "1970-01-02T09:00:00.000Z" });
        }),
      );
      // Down across the next two times, back five minutes into the third: only that one runs.
      yield* phase("1970-01-04T09:05:00Z", (it_) =>
        Effect.gen(function* () {
          yield* it_.sweep;
          assert.deepStrictEqual(
            (yield* it_.runs).map((run) => run.key),
            [keyAt("1970-01-04T09:00:00.000Z")],
          );
        }),
      );
    }),
  ),
);

it.effect(
  "a clock set back does not run a time again, and one set forward is on time for what it is on time for",
  () =>
    phases(daily9, (phase) =>
      Effect.gen(function* () {
        yield* phase("1970-01-01T00:00:00Z", (it_) => it_.sweep);
        yield* phase("1970-01-01T09:00:05Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 1);
          }),
        );
        // Set back two hours, so 09:00 is in front of the clock again: the saved next time is the
        // next day's, and nothing runs.
        yield* phase("1970-01-01T07:00:00Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 1);
            assert.deepStrictEqual(yield* it_.saved, {
              [`nine/${ID}`]: "1970-01-02T09:00:00.000Z",
            });
          }),
        );
        // Forward to a minute past the next day's time: it runs, and the first is not run again.
        yield* phase("1970-01-02T09:01:00Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.deepStrictEqual(
              (yield* it_.runs).map((run) => run.key),
              [keyAt("1970-01-01T09:00:00.000Z"), keyAt("1970-01-02T09:00:00.000Z")],
            );
          }),
        );
      }),
    ),
);

const holdWith = (overlap: "queue" | "skip" | "allow") =>
  workflow(
    "hold",
    {
      version: 1,
      payload: Tick,
      returns: Schema.String,
      overlap,
      triggers: [cron("0 * * * *", { timezone: "UTC" })],
    },
    Effect.fn(function* (tick) {
      yield* sleep("hold", "90 minutes");
      return tick.scheduledAt;
    }),
  );

const holdKey = (iso: string) => `trigger:hold/cron:0 * * * *:UTC:${iso}`;

it.effect(
  "overlap: skip records a skipped run, with the reason, for a time that finds one running",
  () =>
    scenario(holdWith("skip"), (it_, { clock }) =>
      Effect.gen(function* () {
        yield* it_.sweep;
        yield* TestClock.setTime(at("1970-01-01T01:00:10Z"));
        yield* it_.sweep;
        yield* TestClock.setTime(at("1970-01-01T02:00:10Z"));
        yield* it_.sweep;
        const runs = yield* it_.runs;
        assert.deepStrictEqual(
          runs.map((run) => [run.key, run.status === "skipped"]),
          [
            [holdKey("1970-01-01T01:00:00.000Z"), false],
            [holdKey("1970-01-01T02:00:00.000Z"), true],
          ],
        );
        assert.include(runs[1]?.detail ?? "", "had not ended when 1970-01-01T02:00:00.000Z came");
        assert.include(runs[1]?.detail ?? "", 'overlap is "skip"');
        void clock;
      }),
    ),
);

it.effect(
  "overlap: skip keeps skipping while one run outlasts more skipped times than a list holds",
  () =>
    scenario(
      workflow(
        "hold",
        {
          version: 1,
          payload: Tick,
          returns: Schema.String,
          overlap: "skip",
          triggers: [cron("0 * * * *", { timezone: "UTC" })],
        },
        Effect.fn(function* (tick) {
          yield* sleep("hold", "30 days");
          return tick.scheduledAt;
        }),
      ),
      (it_) =>
        Effect.gen(function* () {
          yield* it_.sweep;
          // 30 hourly times find the first run still going: more skipped rows than the 25 a
          // look-back would read.
          for (let hour = 1; hour <= 30; hour++) {
            const day = hour >= 24 ? "02" : "01";
            const clock = String(hour % 24).padStart(2, "0");
            yield* TestClock.setTime(at(`1970-01-${day}T${clock}:00:10Z`));
            yield* it_.sweep;
          }
          const runs = yield* it_.runs;
          assert.lengthOf(
            runs.filter((run) => run.status !== "skipped"),
            1,
          );
          assert.lengthOf(runs, 30);
        }),
    ),
);

it.effect("overlap: allow starts a run at every time, whatever is running", () =>
  scenario(holdWith("allow"), (it_) =>
    Effect.gen(function* () {
      yield* it_.sweep;
      for (const hour of ["01", "02", "03"]) {
        yield* TestClock.setTime(at(`1970-01-01T${hour}:00:10Z`));
        yield* it_.sweep;
      }
      const runs = yield* it_.runs;
      assert.lengthOf(runs, 3);
      assert.isFalse(runs.some((run) => run.status === "skipped"));
    }),
  ),
);

it.effect(
  "overlap: queue holds a time until the run before it ends, then starts it with its own time",
  () =>
    scenario(holdWith("queue"), (it_) =>
      Effect.gen(function* () {
        yield* it_.sweep;
        yield* TestClock.setTime(at("1970-01-01T01:00:10Z"));
        yield* it_.sweep;
        yield* TestClock.setTime(at("1970-01-01T02:00:10Z"));
        yield* it_.sweep;
        yield* TestClock.setTime(at("1970-01-01T03:00:10Z"));
        yield* it_.sweep;
        // The first run sleeps until 02:30: the 02:00 and 03:00 times wait behind it.
        assert.deepStrictEqual(
          (yield* it_.runs).map((run) => run.key),
          [holdKey("1970-01-01T01:00:00.000Z"), holdKey("1970-01-01T02:00:00.000Z")],
        );
      }),
    ),
);

it.effect(
  "overlap: queue stops at its limit and records the time it would not queue, naming the limit",
  () =>
    scenario(
      workflow(
        "hold",
        {
          version: 1,
          payload: Tick,
          returns: Schema.String,
          triggers: [cron("0 * * * *", { timezone: "UTC" })],
        },
        Effect.fn(function* (tick) {
          yield* sleep("hold", "30 days");
          return tick.scheduledAt;
        }),
      ),
      (it_) =>
        Effect.gen(function* () {
          yield* it_.sweep;
          yield* TestClock.setTime(at("1970-01-01T12:00:10Z"));
          yield* it_.sweep;
          const runs = yield* it_.runs;
          // One running; ten waiting are not runs yet; the twelfth hour found the queue full.
          assert.deepStrictEqual(
            runs.map((run) => run.status === "skipped"),
            [false, true],
          );
          const skipped = runs[1];
          assert.equal(skipped?.key, holdKey("1970-01-01T12:00:00.000Z"));
          assert.include(skipped?.detail ?? "", "10 times of this schedule were already waiting");
          assert.include(skipped?.detail ?? "", "the most that wait (10)");
          assert.include(skipped?.detail ?? "", "1970-01-01T12:00:00.000Z");
        }),
    ),
);

// A time on the server's own clock, which is how `daily` reads its time of day.
const localAt = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(2026, 0, day, hour, minute, second).toISOString();
const DAILY_ID = "daily:09:00:all";
const dailyKey = (iso: string) => `trigger:morning/${DAILY_ID}:${iso}`;
const morning = workflow(
  "morning",
  { version: 1, payload: Tick, triggers: [daily("09:00")] },
  () => Effect.void,
);

it.effect(
  "daily: a clock set back does not run a time again, and one set forward runs only the time it is on time for",
  () =>
    phases(morning, (phase) =>
      Effect.gen(function* () {
        yield* phase(localAt(12, 0), (it_) => it_.sweep);
        yield* phase(localAt(12, 9, 0, 5), (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 1);
          }),
        );
        // Set back to before the time that ran: the next time saved is the next day's.
        yield* phase(localAt(12, 7), (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 1);
            assert.deepStrictEqual(yield* it_.saved, {
              [`morning/${DAILY_ID}`]: new Date(2026, 0, 13, 9).toISOString(),
            });
          }),
        );
        // Forward three days and a minute: the day it is on time for runs, the two it slept through do not.
        yield* phase(localAt(15, 9, 1), (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.deepStrictEqual(
              (yield* it_.runs).map((run) => run.key),
              [dailyKey(localAt(12, 9)), dailyKey(localAt(15, 9))],
            );
          }),
        );
        // Back to the morning of the time that already ran: nothing runs twice.
        yield* phase(localAt(15, 8, 59), (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 2);
          }),
        );
        yield* phase(localAt(15, 9, 2), (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 2);
          }),
        );
      }),
    ),
);

const EVERY_ID = "every:3600000";
const hourly = workflow(
  "hourly",
  { version: 1, payload: Tick, triggers: [every("1 hour")] },
  () => Effect.void,
);

it.effect(
  "every: a clock set forward runs once, and one set back waits no longer than the interval",
  () =>
    phases(hourly, (phase) =>
      Effect.gen(function* () {
        yield* phase("1970-01-01T00:00:00Z", (it_) => it_.sweep);
        yield* phase("1970-01-01T01:00:10Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 1);
          }),
        );
        // A day forward: one run for the one time that was saved, not one for each hour slept through.
        yield* phase("1970-01-02T01:00:00Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 2);
            assert.deepStrictEqual(yield* it_.saved, {
              [`hourly/${EVERY_ID}`]: "1970-01-02T02:00:00.000Z",
            });
          }),
        );
        // A day back: the saved time is a day ahead, and the schedule must not wait for it.
        yield* phase("1970-01-01T05:00:00Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            const next = (yield* it_.saved)[`hourly/${EVERY_ID}`]!;
            assert.isAtMost(
              Date.parse(next) - at("1970-01-01T05:00:00Z"),
              3_600_000,
              `next time saved after the clock was set back: ${next}`,
            );
          }),
        );
        yield* phase("1970-01-01T06:00:10Z", (it_) =>
          Effect.gen(function* () {
            yield* it_.sweep;
            assert.lengthOf(yield* it_.runs, 3);
          }),
        );
      }),
    ),
);
