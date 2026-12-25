import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTaskError,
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
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

interface FakeRun {
  readonly id: string;
  readonly ordinal: number;
  status: OrchestrationV2RunStatus;
  readonly restartContinuationOfRunId?: string;
  readonly usageLimitContinuationOfRunId?: string;
  readonly providerInstanceId?: string;
  readonly completedAt?: DateTime.Utc;
  error?: string;
  limited?: boolean;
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
const harnessWith = Effect.fnUntraced(function* (settings: {
  readonly autoResumeLimitedThreads?: boolean;
}) {
  const sql = yield* SqlClient.SqlClient;
  const runs: Array<FakeRun> = [];
  const shell = {
    id: threadId,
    deletedAt: null,
    archivedAt: null as DateTime.Utc | null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    updatedAt: DateTime.makeUnsafe(0),
    providerInstanceId: "codex",
    lastErrorClass: null as string | null,
    usageLimitResetAt: null as string | null,
    limitRecovery: null as null | { runId: string; resetAt: string; autoResume: boolean },
    snoozedUntil: null,
  };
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
              runs.push({ id, ordinal: runs.length + 1, status: "running" });
              yield* sql`
                INSERT INTO orchestration_v2_projection_messages (
                  message_id, thread_id, run_id, node_id, role, streaming,
                  created_at, updated_at, payload_json
                )
                VALUES (${send.messageId}, ${send.threadId}, ${id}, NULL, 'user', 0, '', '', '{}')
              `.pipe(Effect.orDie);
              return {} as never;
            }),
          getThreadShell: () => Effect.succeed(shell as never),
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
                        failure: {
                          class: run.limited ? "usage_limit" : "provider_error",
                          message: run.error,
                        },
                      },
                    ]),
                ...(run.stopped ? [{ type: "run_interrupt_request", runId: run.id }] : []),
              ]),
            }))) as never,
        }),
        ServerSettings.layerTest(settings),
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
  return { layer, runs, shell, tick: Ref.get(tick).pipe(Effect.flatten) };
});

const harness = harnessWith({});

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

      runs.push({
        id: "run:2",
        ordinal: 2,
        status: "running",
        restartContinuationOfRunId: "run:1",
      });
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

const resetAt = "1970-01-01T05:00:00.000Z";
const nextResetAt = "1970-01-01T10:00:00.000Z";
const limitMessage = "Usage limit reached";

type Harness = Effect.Success<typeof harness>;

/** Ends the run on a usage limit, with the thread reading as Houston leaves it then. */
const hitLimit = (
  { runs, shell }: Harness,
  index: number,
  reset: string | null = resetAt,
) => {
  const run = runs[index]!;
  Object.assign(run, {
    status: "failed",
    providerInstanceId: "codex",
    completedAt: DateTime.makeUnsafe(0),
    error: limitMessage,
    limited: true,
  });
  shell.lastErrorClass = "usage_limit";
  shell.usageLimitResetAt = reset;
};

/** Sends the task, then ends its run on a usage limit. */
const limitedTask = (options: {
  readonly autoResume: boolean;
  readonly body: (
    harness: Harness,
  ) => Effect.Effect<void, ScheduledTaskError, ScheduledTaskService.ScheduledTaskService>;
  readonly reset?: string | null;
}) =>
  Effect.gen(function* () {
    const harness = yield* harnessWith({ autoResumeLimitedThreads: options.autoResume });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(input);
      yield* service.runNow({ id: input.id });
      hitLimit(harness, 0, options.reset === undefined ? resetAt : options.reset);
      yield* options.body(harness);
    }).pipe(Effect.provide(harness.layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory));

const badge = Effect.map(stored, (task) => [task.lastRunStatus, task.lastRunError]);

const resumeAfterReset = ({ runs, shell }: Harness, key: "usageLimit" | "restart" = "usageLimit") => {
  const source = runs.at(-1)!.id;
  runs.push({
    id: `run:${runs.length + 1}`,
    ordinal: runs.length + 1,
    status: "running",
    ...(key === "usageLimit"
      ? { usageLimitContinuationOfRunId: source }
      : { restartContinuationOfRunId: source }),
  });
  shell.lastErrorClass = null;
  shell.usageLimitResetAt = null;
};

it.effect.each([
  { end: "succeeds", result: ["succeeded", null] },
  { end: "fails", result: ["failed", "The model is overloaded."] },
  { end: "hits the limit again", result: ["running", null] },
] as const)("a limited run reads running until the resumed run $end", ({ end, result }) =>
  limitedTask({
    autoResume: true,
    body: (harness) =>
      Effect.gen(function* () {
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["running", null]);
        resumeAfterReset(harness);
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["running", null]);
        const resumed = harness.runs[1]!;
        if (end === "succeeds") resumed.status = "completed";
        if (end === "fails") Object.assign(resumed, { status: "failed", error: result[1] });
        if (end === "hits the limit again") hitLimit(harness, 1, nextResetAt);
        yield* harness.tick;
        assert.deepEqual(yield* badge, [...result]);
      }),
  }),
);

it.effect.each([
  { name: "resume is off", autoResume: false, change: () => {} },
  {
    name: "limits are only held",
    autoResume: false,
    change: ({ shell }: Harness) => {
      shell.limitRecovery = { runId: "run:1", resetAt, autoResume: false };
    },
  },
  {
    name: "resume is cancelled for the thread, as Stop does",
    autoResume: true,
    change: ({ shell }: Harness) => {
      shell.limitRecovery = { runId: "run:1", resetAt, autoResume: false };
    },
  },
  {
    name: "the provider was switched",
    autoResume: true,
    change: ({ shell }: Harness) => {
      shell.providerInstanceId = "claudeAgent";
    },
  },
  {
    name: "the thread was archived",
    autoResume: true,
    change: ({ shell }: Harness) => {
      shell.archivedAt = DateTime.makeUnsafe(0);
    },
  },
])("a limited run reads failed when $name", ({ autoResume, change }) =>
  limitedTask({
    autoResume,
    body: (harness) =>
      Effect.gen(function* () {
        change(harness);
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["failed", limitMessage]);
      }),
  }),
);

it.effect("a limit with no reported reset reads failed", () =>
  limitedTask({
    autoResume: true,
    reset: null,
    body: (harness) =>
      Effect.gen(function* () {
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["failed", limitMessage]);
      }),
  }),
);

it.effect("a limit wait and the restart of its resumed run keep the task running", () =>
  Effect.gen(function* () {
    const harness = yield* harnessWith({ autoResumeLimitedThreads: true });
    const restarted = <A, E, R>(body: Effect.Effect<A, E, R>) =>
      body.pipe(Effect.provide(Layer.fresh(harness.layer)));
    yield* restarted(
      Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        yield* service.upsert(input);
        yield* service.runNow({ id: input.id });
        hitLimit(harness, 0);
        yield* harness.tick;
      }),
    );
    // A server started during the wait.
    yield* restarted(
      Effect.gen(function* () {
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["running", null]);
      }),
    );
    // A server killed during the resumed run continues that run.
    resumeAfterReset(harness);
    harness.runs[1]!.status = "cancelled";
    resumeAfterReset(harness, "restart");
    yield* restarted(
      Effect.gen(function* () {
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["running", null]);
        harness.runs[2]!.status = "completed";
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["succeeded", null]);
        assert.equal((yield* stored).runCount, 1);
      }),
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a task that fires again during a limit wait shows the newer run", () =>
  limitedTask({
    autoResume: true,
    body: (harness) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("61 seconds");
        yield* harness.tick;
        assert.lengthOf(harness.runs, 2);
        harness.runs[1]!.status = "completed";
        yield* harness.tick;
        assert.deepEqual(yield* badge, ["succeeded", null]);
      }),
  }),
);
