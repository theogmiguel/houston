import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  LaunchAutoPullOutcome,
  WORKTREE_SETUP_STAGE_ORDER,
  worktreeSetupStageLabel,
} from "./worktreeSetup.ts";

describe("worktree setup stages", () => {
  it("puts the launch pull first and labels every stage", () => {
    expect(WORKTREE_SETUP_STAGE_ORDER[0]).toBe("pull");
    expect(new Set(WORKTREE_SETUP_STAGE_ORDER).size).toBe(WORKTREE_SETUP_STAGE_ORDER.length);
    for (const id of WORKTREE_SETUP_STAGE_ORDER) {
      expect(worktreeSetupStageLabel(id).length).toBeGreaterThan(0);
    }
  });

  it("decodes the launch pull outcome vocabulary", () => {
    const decode = Schema.decodeUnknownSync(LaunchAutoPullOutcome);
    const outcomes = [
      "pulled",
      "up-to-date",
      "skipped:disabled",
      "skipped:not-a-repository",
      "skipped:not-on-default-branch",
      "skipped:no-upstream",
      "skipped:working-tree-changes",
      "skipped:local-commits-ahead",
      "failed",
      "timed-out",
    ];
    for (const outcome of outcomes) {
      expect(decode(outcome)).toBe(outcome);
    }
    expect(() => decode("skipped:not-behind")).toThrow();
  });
});
