import { assert, it } from "@effect/vitest";

import { forgetClosedWatches, noteTurnedDown } from "./WorkflowEngine.ts";

it("what is noted of a wait that is no longer open is forgotten, and of the open ones is kept", () => {
  const lookedAt = new Map<string, number>([
    ["watch:run-1/checks", 1],
    ["watch:run-2/checks", 2],
    ["cron:0 9 * * *", 3],
  ]);
  const noChecksSince = new Map<string, number>([
    ["watch:run-1/checks", 1],
    ["watch:run-2/checks", 2],
  ]);
  forgetClosedWatches(new Set(["watch:run-2/checks"]), lookedAt, noChecksSince);
  assert.deepStrictEqual([...lookedAt.keys()], ["watch:run-2/checks", "cron:0 9 * * *"]);
  assert.deepStrictEqual([...noChecksSince.keys()], ["watch:run-2/checks"]);
});

it("the items an engine remembers turning down stop at a limit, forgetting the oldest", () => {
  const turnedDown = new Set<string>();
  for (const item of ["a", "b", "c", "d"]) noteTurnedDown(turnedDown, item, 3);
  assert.deepStrictEqual([...turnedDown], ["b", "c", "d"]);
});
