import { WORKSPACE_NEVER_POLICY, type OrchestratorFixtureInput } from "../shared.ts";

/** Installs Claude's permission callback, which is where a question is reported. */
export const CLAUDE_QUESTION_PARK_POLICY = {
  ...WORKSPACE_NEVER_POLICY,
  approvalPolicy: "on-request",
} as const;

export const CLAUDE_QUESTION_PARK_PROMPT = `Use the AskUserQuestion tool exactly once to ask which color the button should use, offering Red and Blue. Do not use any other tool and do not do anything else.`;

export function claudeQuestionParkInput(): OrchestratorFixtureInput {
  return {
    steps: [
      { type: "message", text: CLAUDE_QUESTION_PARK_PROMPT },
      { type: "park_next_runtime_request" },
    ],
  };
}
