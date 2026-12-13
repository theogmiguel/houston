import { assert } from "@effect/vitest";
import type { ProviderReplayTranscript } from "@houston-app/contracts";

import type { OrchestratorV2ScenarioResult } from "../../OrchestratorScenario.ts";
import {
  assertBaseProjection,
  assertSemanticProjectionIntegrity,
  projectionFor,
} from "../shared.ts";

/**
 * The park's end-to-end proof: the denial reaches the model, the model ends its turn, the run
 * completes as `completed`, and the question stays pending in message mode after the run. It
 * also checks the outbound permission response, which must carry no answer.
 */
export function assertClaudeQuestionParkOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertBaseProjection({
    result,
    transcript,
    runCount: 1,
    runStatuses: ["completed"],
  });

  const projection = projectionFor(result, transcript.scenario);
  assertSemanticProjectionIntegrity(projection);

  // The question survives the run: pending, answerable later as a message, never cancelled.
  const request = projection.runtimeRequests.find((row) => row.kind === "user_input");
  assert.isDefined(request, "expected the question's runtime request");
  assert.equal(request.status, "pending");
  assert.deepEqual(request.responseCapability, { type: "message" });
  assert.isUndefined(request.decision);
  assert.isUndefined(request.answers);
  const questionItem = projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === request.id,
  );
  assert.isDefined(questionItem, "expected the question's turn item");
  assert.equal(questionItem.status, "waiting");

  // The denial ended the tool call; the model then finished its turn with a message.
  const toolRows = projection.turnItems.filter((item) => item.type === "dynamic_tool");
  assert.lengthOf(toolRows, 1);
  assert.equal(toolRows[0]?.status, "failed");
  const assistantMessages = projection.turnItems.filter(
    (item) => item.type === "assistant_message",
  );
  assert.lengthOf(assistantMessages, 1);
  assert.isTrue(
    assistantMessages[0]?.type === "assistant_message" &&
      assistantMessages[0].text.trim().length > 0,
  );

  // The provider received a denial, not an answer.
  const permissionResponses = transcript.entries.flatMap((entry) =>
    entry.type === "expect_outbound" && entry.label?.startsWith("permission.response:")
      ? [(entry.frame as { readonly result?: Record<string, unknown> }).result ?? {}]
      : [],
  );
  assert.lengthOf(permissionResponses, 1);
  const response = permissionResponses[0]!;
  assert.equal(response.behavior, "deny");
  assert.notProperty(response, "updatedInput");
  assert.isUndefined(response.answers);
}
