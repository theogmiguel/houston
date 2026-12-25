import { wrapSkillBlock } from "@houston-app/shared/composerSkillBlock";
import { describe, expect, it } from "vite-plus/test";

import { resolvePlanFollowUpSubmission } from "./proposedPlan";

describe("resolvePlanFollowUpSubmission", () => {
  it.each(["", "Consider this "])(
    "keeps context-bearing feedback in plan mode with prose %j",
    (prose) => {
      const draftText = `${prose}[PR #42](houston-context://v1/review-comment/pr-42)`;
      expect(resolvePlanFollowUpSubmission({ draftText, planMarkdown: "# Plan" })).toEqual({
        text: draftText,
        interactionMode: "plan",
      });
    },
  );
  it("sends an expanded skill as its text, not as the fenced block", () => {
    const draftText = `Follow \n${wrapSkillBlock("tdd", "# TDD\n\nTest first.")}\n`;
    const { text, interactionMode } = resolvePlanFollowUpSubmission({
      draftText,
      planMarkdown: "# Plan",
    });
    expect(text).toBe("Follow \n# TDD\n\nTest first.");
    expect(text).not.toContain("```skill:");
    expect(interactionMode).toBe("plan");
  });
  it("switches to default mode when implementing the ready plan without extra text", () => {
    expect(
      resolvePlanFollowUpSubmission({
        draftText: "   ",
        planMarkdown: "## Ship it\n\n- step 1\n",
      }),
    ).toEqual({
      text: "PLEASE IMPLEMENT THIS PLAN:\n## Ship it\n\n- step 1",
      interactionMode: "default",
    });
  });
});
