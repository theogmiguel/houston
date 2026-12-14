import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  inCheckoutOf,
  isLiveStreamDrop,
  resubscribingOnDrop,
  threadStateOf,
} from "./liveHouston.ts";

const at = (millis: number) => DateTime.makeUnsafe(millis);
const shell = (
  fields: Partial<Parameters<typeof threadStateOf>[1] & object> = {},
): NonNullable<Parameters<typeof threadStateOf>[1]> => ({
  status: "idle",
  settledOverride: null,
  settledAt: null,
  updatedAt: at(1_000),
  createdAt: at(500),
  latestRunCompletedAt: null,
  archivedAt: null,
  deletedAt: null,
  ...fields,
});

it("a thread with no turn running is idle since its latest turn ended, not since it last changed", () => {
  // Renamed or tagged later than its last turn: updatedAt moved, the turn did not.
  const state = threadStateOf(
    "t",
    shell({ latestRunCompletedAt: at(2_000), updatedAt: at(9_000) }),
  );
  assert.deepStrictEqual(state.holds, ["idle"]);
  assert.equal(state.since.idle, "1970-01-01T00:00:02.000Z");
  // A thread that never ran has been idle since it was made.
  assert.equal(threadStateOf("t", shell()).since.idle, "1970-01-01T00:00:00.500Z");
  const failed = threadStateOf(
    "t",
    shell({ status: "failed", latestRunCompletedAt: at(3_000), updatedAt: at(9_000) }),
  );
  assert.equal(failed.since.failed, "1970-01-01T00:00:03.000Z");
});

it("an archived thread is archived and nothing else, and a snooze changes nothing", () => {
  const archived = threadStateOf(
    "t",
    shell({ archivedAt: at(7_000), settledOverride: "settled", settledAt: at(5_000) }),
  );
  assert.deepStrictEqual(archived.holds, ["archived"]);
  assert.equal(archived.since.archived, "1970-01-01T00:00:07.000Z");
  // Snoozing is not among the fields a thread's state is read from.
  const snoozed = threadStateOf("t", { ...shell(), snoozedUntil: at(99_000) } as never);
  assert.deepStrictEqual(snoozed.holds, ["idle"]);
});

it.effect("a subscriber the event store dropped is subscribed again at once, a few times", () =>
  Effect.gen(function* () {
    const drop = {
      _tag: "OrchestratorDomainEventStreamError",
      cause: { _tag: "LiveStreamBufferError" },
    };
    assert.isTrue(isLiveStreamDrop(drop));
    assert.isFalse(isLiveStreamDrop({ _tag: "OrchestratorDomainEventStreamError", cause: "x" }));
    const subscribe = (script: ReadonlyArray<"drop" | "ok" | "boom">) => {
      const state = { subscriptions: 0 };
      const source = Stream.suspend(() => {
        const step = script[state.subscriptions++] ?? "ok";
        return step === "drop"
          ? Stream.concat(Stream.make(state.subscriptions), Stream.fail(drop))
          : step === "boom"
            ? Stream.fail({ _tag: "Other" })
            : Stream.make(state.subscriptions);
      });
      return { state, stream: resubscribingOnDrop(source, 3) };
    };
    const once = subscribe(["drop", "ok"]);
    assert.deepStrictEqual(yield* Stream.runCollect(once.stream), [1, 2]);
    assert.equal(once.state.subscriptions, 2);
    // Anything but a drop is the caller's to handle.
    const other = subscribe(["boom"]);
    assert.deepStrictEqual(yield* Effect.flip(Stream.runCollect(other.stream)), {
      _tag: "Other",
    });
    assert.equal(other.state.subscriptions, 1);
  }),
);

it.effect(
  "a stream dropped again and again, with nothing delivered between, fails with the drop",
  () =>
    Effect.gen(function* () {
      const drop = { _tag: "LiveStreamBufferError" };
      let subscriptions = 0;
      const source = Stream.suspend(() => {
        subscriptions++;
        return Stream.fail(drop);
      });
      const failed = yield* Effect.flip(Stream.runCollect(resubscribingOnDrop(source, 3)));
      assert.strictEqual(failed, drop);
      assert.equal(subscriptions, 4, "the first subscription and three more");
    }),
);

it("a thread with a turn running is none of them", () => {
  for (const status of ["queued", "preparing", "starting", "running", "waiting"] as const) {
    assert.deepStrictEqual(threadStateOf("t", shell({ status })).holds, [], status);
  }
});

it("a failed thread is idle and failed, and a finished one is only idle", () => {
  assert.deepStrictEqual(threadStateOf("t", shell({ status: "failed" })).holds, ["idle", "failed"]);
  assert.deepStrictEqual(threadStateOf("t", shell({ status: "completed" })).holds, ["idle"]);
  assert.deepStrictEqual(threadStateOf("t", shell({ status: "interrupted" })).holds, ["idle"]);
});

it("a settled thread is settled since it was settled, and a reopened one is not", () => {
  const settled = threadStateOf("t", shell({ settledOverride: "settled", settledAt: at(5_000) }));
  assert.deepStrictEqual(settled.holds, ["settled", "idle"]);
  assert.equal(settled.since.settled, "1970-01-01T00:00:05.000Z");
  assert.deepStrictEqual(threadStateOf("t", shell({ settledOverride: "active" })).holds, ["idle"]);
});

it("a thread that is gone, or marked deleted, is deleted and nothing else", () => {
  assert.deepStrictEqual(threadStateOf("t", null).holds, ["deleted"]);
  const marked = threadStateOf("t", shell({ deletedAt: at(9_000), settledOverride: "settled" }));
  assert.deepStrictEqual(marked.holds, ["deleted"]);
  assert.equal(marked.since.deleted, "1970-01-01T00:00:09.000Z");
});

const checkout =
  (managed: ReadonlyArray<string>, withThreads: ReadonlyArray<string>) => (target: string) =>
    inCheckoutOf(target, {
      isManaged: (folder) => Effect.succeed(managed.includes(folder)),
      belongsToProject: (folder) => Effect.succeed(withThreads.includes(folder)),
    });

it.effect(
  "a path is in a checkout only inside a managed worktree a registered project's thread works in",
  () =>
    Effect.gen(function* () {
      const inside = checkout(["/w/app/feature"], ["/w/app/feature"]);
      assert.isTrue(yield* inside("/w/app/feature/src/a.ts"));
      assert.isTrue(yield* inside("/w/app/feature"));
      assert.isFalse(yield* inside("/w/app/other/src/a.ts"));
      // A managed folder nobody works in is not open to watching.
      assert.isFalse(yield* checkout(["/w/app/feature"], [])("/w/app/feature/a.ts"));
    }),
);

it.effect(
  "a thread that records a broad folder as its worktree opens nothing beyond Houston's own",
  () =>
    Effect.gen(function* () {
      // The recorded folders are a home directory and the filesystem root; neither is a managed shape.
      const broad = checkout(["/w/app/feature"], ["/home/me", "/", "/w/app"]);
      assert.isFalse(yield* broad("/home/me/.ssh/config"));
      assert.isFalse(yield* broad("/etc/hostname"));
      assert.isFalse(yield* broad("/w/app/other/a.ts"));
    }),
);
