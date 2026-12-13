import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { threadStateOf } from "./liveHouston.ts";

const at = (millis: number) => DateTime.makeUnsafe(millis);
const shell = (
  fields: Partial<Parameters<typeof threadStateOf>[1] & object> = {},
): NonNullable<Parameters<typeof threadStateOf>[1]> => ({
  status: "idle",
  settledOverride: null,
  settledAt: null,
  updatedAt: at(1_000),
  deletedAt: null,
  ...fields,
});

it("a thread with no turn running is idle since it last changed", () => {
  const state = threadStateOf("t", shell());
  assert.deepStrictEqual(state.holds, ["idle"]);
  assert.equal(state.since.idle, "1970-01-01T00:00:01.000Z");
});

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
  const settled = threadStateOf(
    "t",
    shell({ settledOverride: "settled", settledAt: at(5_000) }),
  );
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
