import type { OrchestratorFixtureInput } from "../shared.ts";
import { GROK_BACKGROUND_BASH_PROMPT } from "../grok_background_bash/input.ts";

export function grokBackgroundBashFastWakeInput(): OrchestratorFixtureInput {
  return {
    steps: [
      { type: "message", text: GROK_BACKGROUND_BASH_PROMPT },
      // A background command does not hold the turn, and its fast wake starts the next run
      // before the thread goes idle.
      { type: "finish_held_run", targetRunIndex: 2, status: "completed" },
    ],
  };
}
