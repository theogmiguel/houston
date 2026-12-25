import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@houston-app/contracts";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  buildCodexTurnStartParams,
  CodexProviderCapabilitiesV2,
} from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { type AgentResult, WorkflowAgents } from "../../workflows/WorkflowAgents.ts";
import { agent } from "../../workflows/workflowAgent.ts";
import { workflow } from "../../workflows/workflow.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { HoustonReadOnlyThreads } from "../sideThreads.ts";
import { layerReadOnlyThreads } from "../tasks/TaskRuns.ts";
import { markReadOnlyThread, WORKFLOW_THREAD_PREFIX } from "./readOnlyThreads.ts";
import { primitivesHarness } from "./primitives.testkit.ts";

const READ_ONLY = {
  interactionMode: "default",
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
} as const;

const projectId = ProjectId.make("project:workflow-read-only");
const codex = ProviderInstanceId.make("codex");

const threadOf = (id: string, now: DateTime.Utc) =>
  ({
    createdBy: "system",
    creationSource: "server",
    id: ThreadId.make(id),
    projectId,
    title: "Workflow agent",
    providerInstanceId: codex,
    modelSelection: { instanceId: codex, model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: "/work/tree",
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  }) as unknown as OrchestrationV2AppThread;

const adapter = {
  instanceId: codex,
  driver: codex,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
} as unknown as ProviderAdapter.ProviderAdapterV2["Service"];

// The production policy assembly, with the real read-only lookup over one in-memory database.
const layerPolicy = RuntimeLayer.layerRuntimePolicyProvided.pipe(
  Layer.provide(
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: (instanceId: ProviderInstanceId) =>
        Effect.succeed({
          instanceId,
          driverKind: instanceId,
          orchestrationAdapter: adapter,
          snapshot: { getSnapshot: Effect.succeed({} as ServerProvider) },
        } as unknown as ProviderInstance),
      listInstances: Effect.succeed([]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(layerReadOnlyThreads),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect(
  "a thread an agent step started read-only resolves to the read-only sandbox, and others do not",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const resolver = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      yield* markReadOnlyThread(sql, "thread:marked", "run-1");
      // Marking the same thread twice is not an error.
      yield* markReadOnlyThread(sql, "thread:marked", "run-1");

      const marked = threadOf("thread:marked", now);
      const policy = yield* resolver.resolve({
        thread: marked,
        modelSelection: marked.modelSelection,
      });
      // The thread is stored with full access; the marker forces the sandbox read-only anyway.
      assert.equal(marked.runtimeMode, "full-access");
      assert.deepInclude(policy, READ_ONLY);
      const start = yield* buildCodexTurnStartParams({
        nativeThreadId: "native:marked",
        codexInput: [],
        runtimePolicy: policy,
        modelSelection: marked.modelSelection,
      });
      assert.deepEqual(start.sandboxPolicy, { type: "readOnly", networkAccess: false } as never);
      assert.equal(start.approvalPolicy, "never");

      const plain = threadOf("thread:plain", now);
      const open = yield* resolver.resolve({ thread: plain, modelSelection: plain.modelSelection });
      assert.isUndefined(open.sandboxPolicy);
    }).pipe(Effect.provide(layerPolicy)),
);

/** Agents that finish at once and remember how each start was asked for. */
const reading = () => {
  const started: Array<{ readOnly: boolean | undefined; thread: string | undefined }> = [];
  return {
    started,
    service: WorkflowAgents.of({
      start: (input) =>
        Effect.sync(() => {
          started.push({ readOnly: input.readOnly, thread: input.thread });
          return { threadId: `thread-${started.length}`, turnId: `turn-${started.length}` };
        }),
      result: () =>
        Effect.succeed<AgentResult>({ ending: "completed", detail: "", reply: "looked" }),
      interrupt: () => Effect.succeed("ended" as const),
    }),
  };
};

const looking = (options: { readOnly?: boolean; continues?: boolean }) =>
  workflow(
    "looking",
    { version: 1, payload: Schema.Struct({}), returns: Schema.String },
    Effect.fn(function* () {
      const first = yield* agent("first", {
        brief: "look",
        project: "/home/me/app",
        ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
      });
      if (options.continues !== true) return first.value;
      const second = yield* agent("second", {
        brief: "look again",
        thread: first.thread,
        readOnly: true,
      });
      return second.value;
    }),
  );

const run = (definition: ReturnType<typeof looking>, agents: ReturnType<typeof reading>) =>
  Effect.gen(function* () {
    const { boot } = yield* primitivesHarness({
      definitions: [definition],
      agents: agents.service,
    });
    return yield* Effect.orDie(
      boot(
        Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start("looking", {}, { idempotencyKey: "k" });
          return yield* workflows.waitFor(
            runId,
            (one) => one.status === "completed" || one.status === "paused",
          );
        }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect("an agent step asks for a read-only thread, and a step without readOnly does not", () =>
  Effect.gen(function* () {
    const readOnly = reading();
    assert.equal((yield* run(looking({ readOnly: true }), readOnly)).status, "completed");
    assert.deepStrictEqual(readOnly.started, [{ readOnly: true, thread: undefined }]);
    const plain = reading();
    yield* run(looking({}), plain);
    assert.deepStrictEqual(plain.started, [{ readOnly: undefined, thread: undefined }]);
  }),
);

it.effect("a step that continues a thread cannot ask for it read-only, and is told why", () =>
  Effect.gen(function* () {
    const agents = reading();
    const paused = yield* run(looking({ continues: true }), agents);
    assert.equal(paused.status, "paused");
    assert.include(paused.detail ?? "", "continues `thread`, which keeps how it started");
    assert.include(paused.detail ?? "", "Drop `readOnly`");
  }),
);

it.effect(
  "an unreadable workflow record leaves a thread no workflow started with the access it had",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const readOnly = yield* HoustonReadOnlyThreads;
      yield* markReadOnlyThread(sql, `${WORKFLOW_THREAD_PREFIX}marked`, "run-1");
      assert.isTrue(yield* readOnly.isReadOnly(ThreadId.make(`${WORKFLOW_THREAD_PREFIX}marked`)));
      assert.isFalse(yield* readOnly.isReadOnly(ThreadId.make("thread:plain")));
      // The table cannot be read: a thread an agent step started is still held read-only, and no
      // other thread loses its write access to a table it is not in.
      yield* sql`ALTER TABLE workflow_read_only_threads RENAME TO workflow_read_only_threads_gone`;
      assert.isTrue(yield* readOnly.isReadOnly(ThreadId.make(`${WORKFLOW_THREAD_PREFIX}marked`)));
      assert.isTrue(yield* readOnly.isReadOnly(ThreadId.make(`${WORKFLOW_THREAD_PREFIX}other`)));
      assert.isFalse(yield* readOnly.isReadOnly(ThreadId.make("thread:plain")));
      assert.isFalse(yield* readOnly.isReadOnly(ThreadId.make("a-thread-of-the-user")));
    }).pipe(
      Effect.provide(layerReadOnlyThreads.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);
