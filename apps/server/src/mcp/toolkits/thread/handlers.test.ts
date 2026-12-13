import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { HoustonReadOnlyThreads } from "../../../houston/sideThreads.ts";
import { RUN_OUTPUT_MAX_REJECTIONS } from "../../../houston/runOutput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ThreadHandlers from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:submit-output");
const threadId = ThreadId.make("thread:submit-output");
const runId = RunId.make("run:submit-output");

const callSubmit = (
  submitRunOutput: ThreadManagement.ThreadManagementServiceShape["submitRunOutput"],
  json: string,
) => {
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "provider:submit-output",
      thread: {
        threadId,
        providerSessionId: "provider:submit-output",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed<OrchestrationV2ThreadShell>(liveThreadShell(threadId)),
      submitRunOutput,
    }),
    Layer.mock(ThreadSearch.ThreadSearch)({}),
    Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
    Layer.succeed(HoustonReadOnlyThreads, {
      isReadOnly: () => Effect.succeed(false),
      // @effect-diagnostics-next-line effectSucceedWithVoid:off - the shape returns undefined, not void.
      submitToolOf: () => Effect.succeed(undefined),
    }),
  );
  return Effect.gen(function* () {
    const toolkit = yield* ThreadToolkit;
    const result = yield* toolkit
      .handle("houston_submit_output", { json })
      .pipe(Stream.unwrap, Stream.runCollect);
    return result.at(-1)?.result;
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ThreadHandlers.layer).pipe(
        Layer.provideMerge(dependencies),
      ),
    ),
  );
};

it.effect("houston_submit_output returns the run the result was stored on", () =>
  Effect.gen(function* () {
    const submitted: Array<string> = [];
    const result = yield* callSubmit(
      (input) => Effect.sync(() => (submitted.push(input.json), { runId })),
      '{"verdict":"merge"}',
    );
    expect(result).toEqual({ runId });
    expect(submitted).toEqual(['{"verdict":"merge"}']);
  }),
);

it.effect("houston_submit_output tells the agent what did not fit, so it can submit again", () =>
  Effect.gen(function* () {
    const result = yield* callSubmit(
      () =>
        Effect.fail(
          new ThreadManagement.ThreadManagementRunOutputRejectedError({
            threadId,
            problem: `The result does not match the schema. This was rejection 1 of ${RUN_OUTPUT_MAX_REJECTIONS} allowed.`,
            cause: new Error("Expected string at verdict, got 7"),
          }),
        ),
      '{"verdict":7}',
    );
    expect(result).toMatchObject({ code: "invalid_request" });
    const message = (result as { readonly message: string }).message;
    expect(message).toContain("rejection 1 of");
    expect(message).toContain("Expected string at verdict, got 7");
  }),
);
