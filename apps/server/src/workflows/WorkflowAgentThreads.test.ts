import { assert, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
} from "@houston-app/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { withoutReadOnlyRun } from "../houston/sideThreads.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkflowAgentThreads from "./WorkflowAgentThreads.ts";
import { providerProblem } from "./WorkflowAgentThreads.ts";
import { runtimeModeProblem, WorkflowAgents } from "./WorkflowAgents.ts";
import { WorkflowForge } from "./WorkflowForge.ts";

const provider = (overrides: Partial<ServerProvider>) =>
  ({
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    installed: true,
    models: [],
    ...overrides,
  }) as unknown as ServerProvider;

it("an agent step on a provider that cannot run it is refused with the provider and what it lacks", () => {
  assert.isUndefined(providerProblem("claudeAgent", "m", [provider({})]));

  const missing = providerProblem("codex", "gpt-x", [provider({})]);
  assert.include(missing ?? "", "Provider codex is not configured");
  assert.include(missing ?? "", "configured: claudeAgent");
  assert.include(missing ?? "", "gpt-x");

  const disabled = providerProblem("claudeAgent", "m", [provider({ enabled: false })]);
  assert.include(disabled ?? "", "claudeAgent");
  assert.include(disabled ?? "", "disabled in Settings");

  const notInstalled = providerProblem("claudeAgent", "m", [provider({ installed: false })]);
  assert.include(notInstalled ?? "", "is not installed");

  const unavailable = providerProblem("claudeAgent", "m", [
    provider({ availability: "unavailable", unavailableReason: "no network" }),
  ]);
  assert.include(unavailable ?? "", "is unavailable: no network");
});

it("a step gets the project's mode, and may ask for more only up to the setting", () => {
  const ask = (
    requested: Parameters<typeof runtimeModeProblem>[0]["requested"],
    ceiling: Parameters<typeof runtimeModeProblem>[0]["ceiling"],
    options: {
      readonly projectDefault: Parameters<typeof runtimeModeProblem>[0]["projectDefault"];
    } = {
      projectDefault: "auto-accept-edits",
    },
  ) => runtimeModeProblem({ requested, ...options, ceiling, where: "project p1" });
  assert.isUndefined(ask(undefined, null));
  assert.isUndefined(ask("approval-required", null));
  assert.isUndefined(ask("auto-accept-edits", null));
  const refused = ask("full-access", null) ?? "";
  assert.include(refused, '"full-access"');
  assert.include(refused, 'at most "auto-accept-edits"');
  assert.include(refused, "workflowMaxRuntimeMode");
  assert.isUndefined(ask("auto", "auto"));
  assert.include(ask("full-access", "auto") ?? "", 'at most "auto"');
  // A setting below the project's default does not take the default away.
  assert.isUndefined(ask("auto-accept-edits", "approval-required"));
  // Elsewhere the project's default is unknown: only the setting allows more than the lowest.
  assert.include(ask("auto", null, { projectDefault: undefined }) ?? "", "not known here");
  assert.isUndefined(ask("auto", "full-access", { projectDefault: undefined }));
});

const PROJECT = ProjectId.make("p1");
const THREAD = ThreadId.make("thread-1");
const TURN = RunId.make("turn-1");
const NOTHING_SUBMITTED =
  "The run ended 2 times without calling houston_submit_output, which reaches the limit of 2 turns without a submission, so it records no result.";

const runOf = (overrides: Partial<OrchestrationV2Run>) =>
  ({
    id: TURN,
    ordinal: 1,
    status: "completed",
    activeAttemptId: null,
    outputSchema: { type: "object" },
    ...overrides,
  }) as unknown as OrchestrationV2Run;

/**
 * The server's threads, played by the test: each wait answers from its list, in order, and a
 * wait past the list is a failure, so a step that spins instead of settling ends the test.
 */
const server = (input: {
  readonly waits?: ReadonlyArray<
    Partial<ThreadManagement.ThreadManagementWaitResult> & {
      readonly run: OrchestrationV2Run | null;
    }
  >;
  readonly shell?: Record<string, unknown> | null;
  /** The provider turns the thread's records hold. */
  readonly providerTurns?: ReadonlyArray<unknown>;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly launch?: Effect.Effect<never, ThreadLaunch.ThreadLaunchError>;
  readonly sql?: SqlClient.SqlClient;
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]>;
}) => {
  const waited: Array<ThreadManagement.ThreadManagementWaitInput> = [];
  const sent: Array<unknown> = [];
  const left = [...(input.waits ?? [])];
  const shell =
    input.shell === undefined
      ? {
          projectId: PROJECT,
          deletedAt: null,
          modelSelection: { instanceId: "claudeAgent", model: "m" },
        }
      : input.shell;
  const layer = WorkflowAgentThreads.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(shell as never),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [],
              turnItems: [],
              providerTurns: input.providerTurns ?? [],
            } as never),
          sendToThread: (message: unknown) =>
            Effect.sync(() => {
              sent.push(message);
              return { run: { id: TURN } } as never;
            }),
          waitForThread: (wait: ThreadManagement.ThreadManagementWaitInput) =>
            Effect.suspend(() => {
              waited.push(wait);
              const next = left.shift();
              return next === undefined
                ? Effect.die(new Error(`unexpected wait #${waited.length}: the step is spinning`))
                : Effect.succeed({
                    threadId: THREAD,
                    timedOut: false,
                    ...next,
                  } as ThreadManagement.ThreadManagementWaitResult);
            }),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({
          launch: () => input.launch ?? Effect.die(new Error("launch was not expected")),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({} as never),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(input.providers ?? []),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("env-a")),
        }),
        Layer.mock(PeerMcpClient.PeerMcpClient)({}),
        Layer.mock(PeerLinks.PeerLinks)({}),
        Layer.mock(WorkflowForge)({ issues: {} as never, pullRequests: {} as never }),
        Layer.mock(ThreadIssueService.ThreadIssueService)({}),
        input.sql === undefined
          ? Layer.succeed(SqlClient.SqlClient, {} as SqlClient.SqlClient)
          : Layer.succeed(SqlClient.SqlClient, input.sql),
        input.adapters === undefined
          ? Layer.empty
          : ProviderAdapterRegistry.layerFromAdapters(input.adapters),
      ),
    ),
    Layer.provide(Digest.layerWebCrypto),
  );
  return { layer, waited, sent };
};

const withAgents = <A, E>(
  there: ReturnType<typeof server>,
  use: (agents: WorkflowAgents["Service"]) => Effect.Effect<A, E>,
) => Effect.flatMap(WorkflowAgents, use).pipe(Effect.provide(there.layer));

const turn = { threadId: THREAD, turnId: TURN, startedAt: 0 };

it.effect(
  "a turn the server gave up on returns its error, with or without quiet, and never spins",
  () =>
    Effect.gen(function* () {
      for (const quiet of [undefined, Duration.minutes(5)]) {
        // The first turn ended without a result and the server re-prompted: the newest turn is the
        // re-prompt, and the first turn holds the error once that one ended without it as well.
        const reprompt = runOf({ id: RunId.make("turn-2"), ordinal: 2, outputOfRunId: TURN });
        const there = server({
          waits: [
            { run: runOf({}) },
            {
              run: reprompt,
              outputRun: runOf({ outputError: { message: NOTHING_SUBMITTED, failedAt: "t" } }),
            },
          ],
        });
        const result = yield* withAgents(there, (agents) =>
          agents.result(turn, { quiet, owesOutput: true }),
        ).pipe(Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
        assert.strictEqual(result.ending, "completed");
        assert.strictEqual(result.outputError, NOTHING_SUBMITTED);
        assert.isUndefined(result.output);
        assert.lengthOf(there.waited, 2);
        assert.isTrue(there.waited[1]?.untilOutput === true);
      }
    }),
);

it.effect("a turn that failed or was stopped still reports the tokens its attempt spent", () =>
  Effect.gen(function* () {
    for (const status of ["failed", "interrupted"] as const) {
      const there = server({
        waits: [{ run: runOf({ status, activeAttemptId: "attempt-1" as never }) }],
        providerTurns: [
          {
            runAttemptId: "attempt-1",
            turnTokenUsage: { usageStatus: "complete", inputTokens: 24_000, outputTokens: 1_000 },
          },
          {
            runAttemptId: "attempt-0",
            turnTokenUsage: { usageStatus: "complete", inputTokens: 5 },
          },
        ],
      });
      const result = yield* withAgents(there, (agents) => agents.result(turn));
      assert.strictEqual(result.ending, status === "failed" ? "failed" : "stopped");
      assert.strictEqual(result.usage?.totalTokens, 25_000);
    }
  }),
);

it.effect("a result submitted by a re-prompt is read from the run that holds it", () =>
  Effect.gen(function* () {
    const there = server({
      waits: [
        { run: runOf({}) },
        {
          run: runOf({ id: RunId.make("turn-2"), ordinal: 2, outputOfRunId: TURN }),
          outputRun: runOf({ output: { value: { branch: "fix/1" }, submittedAt: "t" } as never }),
        },
      ],
    });
    const result = yield* withAgents(there, (agents) => agents.result(turn, { owesOutput: true }));
    assert.deepStrictEqual(result.output, { branch: "fix/1" });
    assert.isUndefined(result.outputError);
  }),
);

it.effect("without quiet a result still owed is waited for until the server settles it", () =>
  Effect.gen(function* () {
    const there = server({
      waits: [
        { run: runOf({}) },
        // The server holds back while delegated work runs; nothing is owed back yet.
        { run: runOf({}), timedOut: true },
        { run: runOf({}), timedOut: true },
        {
          run: runOf({}),
          outputRun: runOf({ output: { value: { head: "abc" }, submittedAt: "t" } as never }),
        },
      ],
    });
    const result = yield* withAgents(there, (agents) => agents.result(turn, { owesOutput: true }));
    assert.deepStrictEqual(result.output, { head: "abc" });
    assert.lengthOf(there.waited, 4);
  }),
);

it.effect("a turn not asked for a result is not waited on for one", () =>
  Effect.gen(function* () {
    const there = server({ waits: [{ run: runOf({ outputSchema: undefined }) }] });
    const result = yield* withAgents(there, (agents) => agents.result(turn));
    assert.deepStrictEqual(
      [result.ending, result.output, result.outputError],
      ["completed", undefined, undefined],
    );
    assert.lengthOf(there.waited, 1);
  }),
);

it.effect("a deleted thread is gone for result(), not read for a reply", () =>
  Effect.gen(function* () {
    const there = server({ shell: { projectId: PROJECT, deletedAt: "2026-01-01T00:00:00.000Z" } });
    const error = yield* withAgents(there, (agents) => agents.result(turn)).pipe(Effect.flip);
    assert.include(error.reason, "Thread thread-1 no longer exists");
    assert.lengthOf(there.waited, 0);
  }),
);

const start = (extra: Record<string, unknown>) => ({
  key: "run-1/write/0",
  origin: { runId: "run-1", workflow: "fix", step: "write" },
  title: "fix: write",
  prompt: "Write the fix.",
  outputSchema: { type: "object" },
  model: undefined,
  project: "p1",
  environment: undefined,
  thread: undefined,
  ...extra,
});

it.effect(
  "a step on a provider that is missing or disabled stops with the provider's name, and nothing starts",
  () =>
    Effect.gen(function* () {
      for (const [providers, includes] of [
        [[], "Provider codex is not configured"],
        [
          [provider({ instanceId: ProviderInstanceId.make("codex"), enabled: false })],
          "(codex) is disabled in Settings",
        ],
      ] as const) {
        const there = server({ providers });
        const error = yield* withAgents(there, (agents) =>
          agents.start(start({ model: { instanceId: "codex", model: "gpt-x" } })),
        ).pipe(Effect.flip);
        assert.include(error.reason, includes);
        assert.include(error.reason, "gpt-x");
        // A paused run can be resumed once the provider is back: this is not a final refusal.
        assert.notStrictEqual(error.final, true);
      }
    }),
);

it.effect("continuing a thread whose provider is gone names the provider, not a failed send", () =>
  Effect.gen(function* () {
    const there = server({
      providers: [
        provider({ instanceId: ProviderInstanceId.make("claudeAgent"), installed: false }),
      ],
    });
    const error = yield* withAgents(there, (agents) =>
      agents.start(start({ thread: "thread-1", project: undefined })),
    ).pipe(Effect.flip);
    assert.include(error.reason, "claudeAgent");
    assert.include(error.reason, "is not installed");
    assert.notInclude(error.reason, "Could not send");
    assert.lengthOf(there.sent, 0);

    // With the provider there, the message goes out, carrying the schema.
    const fine = server({ providers: [provider({})] });
    const turned = yield* withAgents(fine, (agents) =>
      agents.start(start({ thread: "thread-1", project: undefined })),
    );
    assert.strictEqual(turned.threadId, THREAD);
    assert.lengthOf(fine.sent, 1);
  }),
);

it.effect(
  "a provider that cannot return a result is refused with its name and the missing capability",
  () =>
    Effect.gen(function* () {
      const refusal =
        "Provider cursor cannot return a result as data: it lacks the capability to call MCP tools (tools.supportsMcpTools is false)";
      const there = server({
        providers: [
          provider({ instanceId: ProviderInstanceId.make("cursor"), driver: "cursor" as never }),
        ],
        launch: Effect.fail(
          new ThreadLaunch.ThreadLaunchError({
            operation: "check-output-request",
            commandId: CommandId.make("c1"),
            projectId: PROJECT,
            cause: new OrchestratorCommandRejectedError({
              commandId: CommandId.make("c1"),
              commandType: "thread.launch",
              cause: refusal,
            }),
          }),
        ),
      });
      const error = yield* withAgents(there, (agents) =>
        agents.start(start({ model: { instanceId: "cursor", model: "auto" } })),
      ).pipe(Effect.flip);
      assert.include(error.reason, "Could not start the thread");
      assert.include(error.reason, "Provider cursor");
      assert.include(error.reason, "tools.supportsMcpTools");
    }),
);

const readOnlyStart = (extra: Record<string, unknown> = {}) =>
  start({ readOnly: true, model: { instanceId: "codex", model: "gpt-x" }, ...extra });

const adapterOf = (instanceId: string, capabilities: unknown) =>
  ({
    instanceId,
    driver: instanceId,
    getCapabilities: () => Effect.succeed(capabilities),
  }) as unknown as ProviderAdapter.ProviderAdapterV2["Service"];

const codexProvider = provider({
  instanceId: ProviderInstanceId.make("codex"),
  driver: "codex" as never,
});

it.effect(
  "a read-only step marks its thread before the launch, so the first turn is read-only",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let markedAtLaunch: ReadonlyArray<unknown> | undefined;
      const there = server({
        sql,
        providers: [codexProvider],
        launch: Effect.gen(function* () {
          markedAtLaunch = yield* Effect.orDie(
            sql`SELECT thread_id, run_id FROM workflow_read_only_threads`,
          );
          return yield* new ThreadLaunch.ThreadLaunchError({
            operation: "create-thread",
            commandId: CommandId.make("c1"),
            projectId: PROJECT,
            cause: "stop here",
          });
        }),
      });
      yield* withAgents(there, (agents) => agents.start(readOnlyStart())).pipe(Effect.flip);
      assert.lengthOf(markedAtLaunch ?? [], 1);
      assert.equal((markedAtLaunch?.[0] as { run_id: string } | undefined)?.run_id, "run-1");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a step without readOnly leaves no marker", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const there = server({
      sql,
      providers: [codexProvider],
      launch: Effect.fail(
        new ThreadLaunch.ThreadLaunchError({
          operation: "create-thread",
          commandId: CommandId.make("c1"),
          projectId: PROJECT,
          cause: "stop here",
        }),
      ),
    });
    yield* withAgents(there, (agents) =>
      agents.start(start({ model: { instanceId: "codex", model: "gpt-x" } })),
    ).pipe(Effect.flip);
    assert.lengthOf(yield* sql`SELECT thread_id FROM workflow_read_only_threads`, 0);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "a provider with no read-only run is refused by name and nothing is marked or started",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const there = server({
        sql,
        providers: [codexProvider],
        adapters: [adapterOf("codex", withoutReadOnlyRun(CodexProviderCapabilitiesV2))],
      });
      const error = yield* withAgents(there, (agents) => agents.start(readOnlyStart())).pipe(
        Effect.flip,
      );
      assert.include(error.reason, "Provider codex has no read-only run");
      assert.include(error.reason, 'agent step "write"');
      assert.isTrue(error.final);
      assert.lengthOf(yield* sql`SELECT thread_id FROM workflow_read_only_threads`, 0);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a read-only step in a linked environment is refused, naming it", () =>
  Effect.gen(function* () {
    const there = server({ providers: [codexProvider] });
    const error = yield* withAgents(there, (agents) =>
      agents.start(readOnlyStart({ environment: "env-b" })),
    ).pipe(Effect.flip);
    assert.include(error.reason, "linked environment env-b");
    assert.include(error.reason, "read-only");
  }),
);
