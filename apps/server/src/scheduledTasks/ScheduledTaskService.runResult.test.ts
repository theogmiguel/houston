import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2RunStatus,
} from "@houston-app/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

interface FakeRun {
  readonly id: string;
  status: OrchestrationV2RunStatus;
  readonly restartContinuationOfRunId?: string;
  error?: string;
  stopped?: boolean;
}

const threadId = ThreadId.make("thread:run-result");
const input = {
  id: ScheduledTaskId.make("task:run-result"),
  title: "Nightly check",
  prompt: "Check progress",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: ProjectId.make("project:test"),
  threadId,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
} as const;

/** The real service over a memory database, with the thread's runs held in `runs`. */
const harness = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runs: Array<FakeRun> = [];
  const tick = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const layer = Layer.fresh(ScheduledTaskService.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          sendToThread: (send) =>
            Effect.gen(function* () {
              const id = `run:${runs.length + 1}`;
              runs.push({ id, status: "running" });
              yield* sql`
                INSERT INTO orchestration_v2_projection_messages (
                  message_id, thread_id, run_id, node_id, role, streaming,
                  created_at, updated_at, payload_json
                )
                VALUES (${send.messageId}, ${send.threadId}, ${id}, NULL, 'user', 0, '', '', '{}')
              `.pipe(Effect.orDie);
              return {} as never;
            }),
          getThreadShell: () => Effect.succeed({ deletedAt: null } as never),
          getThreadRecords: (() =>
            Effect.sync(() => ({
              runs,
              turnItems: runs.flatMap((run) => [
                ...(run.error === undefined
                  ? []
                  : [
                      {
                        id: `error:${run.id}`,
                        type: "error",
                        status: "failed",
                        runId: run.id,
                        nodeId: undefined,
                        ordinal: 1,
                        updatedAt: DateTime.makeUnsafe(0),
                        failure: { message: run.error },
                      },
                    ]),
                ...(run.stopped ? [{ type: "run_interrupt_request", runId: run.id }] : []),
              ]),
            }))) as never,
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        NodeCrypto.layer,
        Layer.succeed(Scheduler.Scheduler, {
          register: (name, work) =>
            Effect.context<never>().pipe(
              Effect.flatMap((context) =>
                name !== "scheduled-tasks"
                  ? Effect.void
                  : Ref.set(tick, work.pipe(Effect.provide(context), Effect.orDie) as never),
              ),
            ),
        }),
      ),
    ),
  );
  return { layer, runs, tick: Ref.get(tick).pipe(Effect.flatten) };
});

const stored = Effect.gen(function* () {
  const service = yield* ScheduledTaskService.ScheduledTaskService;
  const [task] = (yield* service.list()).tasks;
  assert.isDefined(task);
  return task;
});

it.effect.each([
  { end: "completed", status: "succeeded", error: null },
  { end: "failed", status: "failed", error: "The model is overloaded." },
  { end: "stopped", status: "failed", error: "The run was stopped before it finished." },
] as const)("a task reads running until its run ends ($end)", ({ end, status, error }) =>
  Effect.gen(function* () {
    const { layer, runs, tick } = yield* harness;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(input);
      yield* service.runNow({ id: input.id });
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "running");

      const run = runs[0]!;
      run.status = end === "stopped" ? "interrupted" : end;
      if (end === "failed") run.error = error;
      if (end === "stopped") run.stopped = true;
      yield* tick;

      const task = yield* stored;
      assert.equal(task.lastRunStatus, status);
      assert.equal(task.lastRunError, error);
      assert.equal(task.runCount, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a task follows its run into the continuation a restart starts", () =>
  Effect.gen(function* () {
    const { layer, runs, tick } = yield* harness;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(input);
      yield* service.runNow({ id: input.id });
    }).pipe(Effect.provide(layer));

    // The restart cuts the run short and queues its continuation.
    runs[0]!.status = "cancelled";
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      )
      VALUES ('effect:test', 'command:test', ${threadId}, 'provider-runtime.continue', '{}',
        'pending', 0, '', '', '')
    `;
    yield* Effect.gen(function* () {
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "running");

      runs.push({ id: "run:2", status: "running", restartContinuationOfRunId: "run:1" });
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "running");

      runs[1]!.status = "completed";
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "succeeded");
      assert.equal((yield* stored).runCount, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("an older run does not overwrite a newer one, and a due task is not held back", () =>
  Effect.gen(function* () {
    const { layer, runs, tick } = yield* harness;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(input);
      yield* service.runNow({ id: input.id });
      // The next interval comes due while the first run is still going.
      yield* TestClock.adjust("61 seconds");
      yield* tick;
      assert.lengthOf(runs, 2);

      runs[0]!.status = "completed";
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "running");

      runs[1]!.status = "failed";
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "failed");
      assert.equal((yield* stored).runCount, 2);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a restart keeps a delivered run running and counts it once", () =>
  Effect.gen(function* () {
    const { layer, runs, tick } = yield* harness;
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(input);
      yield* service.runNow({ id: input.id });
    }).pipe(Effect.provide(layer));

    const restart = Effect.gen(function* () {
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "running");
      assert.isNull((yield* stored).lastRunError);
      assert.equal((yield* stored).runCount, 1);
    }).pipe(Effect.provide(layer));
    yield* restart;

    // As left by a server that died before it could count the delivered run.
    yield* sql`UPDATE scheduled_tasks SET last_run_error = NULL, run_count = 0`;
    yield* restart;

    runs[0]!.status = "completed";
    yield* Effect.gen(function* () {
      yield* tick;
      assert.equal((yield* stored).lastRunStatus, "succeeded");
      assert.equal((yield* stored).runCount, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
