import { assert, it } from "@effect/vitest";
import {
  EventId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@houston-app/contracts";
import type { MessageDeliveryQueueHoldReasonKind } from "@houston-app/contracts/houston/messageDelivery";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  SqlitePersistence.layerMemory,
);
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = modelSelection.instanceId;

const seedThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  yield* store.apply({
    id: EventId.make(`event:${threadId}:thread-created`),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project:${threadId}`),
      title: `Waiting ${threadId}`,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  return now;
});

const seedQueuedRun = Effect.fnUntraced(function* (input: {
  readonly threadId: ThreadId;
  readonly now: DateTime.Utc;
  readonly ordinal: number;
  readonly hold: {
    readonly kind: MessageDeliveryQueueHoldReasonKind;
    readonly releaseAt?: string;
  } | null;
}) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const runId = RunId.make(`run:${input.threadId}:${input.ordinal}`);
  const run: OrchestrationV2Run = {
    id: runId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: `message:${input.threadId}:${input.ordinal}` as never,
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    ...(input.hold === null
      ? {}
      : {
          queueHeld: true,
          queueHeldReason: {
            kind: input.hold.kind,
            message: `Held for ${input.hold.kind}`,
            ...(input.hold.releaseAt === undefined ? {} : { releaseAt: input.hold.releaseAt }),
          },
        }),
    requestedAt: input.now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  yield* store.apply({
    id: EventId.make(`event:${input.threadId}:run-${input.ordinal}`),
    type: "run.created",
    threadId: input.threadId,
    runId,
    driver,
    providerInstanceId,
    occurredAt: input.now,
    payload: run,
  });
});

it.effect("the shell carries the first held queued run's hold, in both shell reads", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const cases: ReadonlyArray<{
      readonly kind: MessageDeliveryQueueHoldReasonKind;
      readonly releaseAt?: string;
    }> = [
      { kind: "load" },
      { kind: "context_compaction" },
      { kind: "workspace_preparation" },
      { kind: "disabled_instance" },
      { kind: "stopped_thread" },
      { kind: "usage_limit", releaseAt: "2026-07-28T16:10:00.000Z" },
    ];
    for (const [index, expected] of cases.entries()) {
      const threadId = ThreadId.make(`thread:waiting:${index}`);
      const now = yield* seedThread(threadId);
      // A queued run with no hold is not the start the shell names.
      yield* seedQueuedRun({ threadId, now, ordinal: 1, hold: null });
      yield* seedQueuedRun({ threadId, now, ordinal: 2, hold: expected });
      yield* seedQueuedRun({ threadId, now, ordinal: 3, hold: { kind: "load" } });

      const shell = yield* store.getThreadShell(threadId);
      const listed = (yield* store.getShellSnapshot()).threads.find((row) => row.id === threadId);
      for (const row of [shell, listed]) {
        assert.deepEqual(row?.pendingStartHold, {
          kind: expected.kind,
          message: `Held for ${expected.kind}`,
          ...(expected.releaseAt === undefined ? {} : { releaseAt: expected.releaseAt }),
        });
      }
    }
  }).pipe(Effect.provide(layerTest)),
);
