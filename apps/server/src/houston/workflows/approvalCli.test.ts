import { assert, describe, it } from "@effect/vitest";

import { approvalRefusal } from "./approvalCli.ts";

describe("approvalRefusal", () => {
  it("lets an owner's terminal approve", () => {
    assert.isUndefined(approvalRefusal({}, true));
  });

  it("refuses a shell that carries a thread id, even with a terminal", () => {
    const refusal = approvalRefusal({ HOUSTON_THREAD_ID: "thread-7" }, true);
    assert.include(refusal ?? "", "thread-7");
    assert.include(refusal ?? "", "own terminal");
  });

  it("refuses without an interactive terminal", () => {
    assert.include(approvalRefusal({}, false) ?? "", "interactive terminal");
  });

  it("ignores an empty thread id", () => {
    assert.isUndefined(approvalRefusal({ HOUSTON_THREAD_ID: "  " }, true));
  });
});
