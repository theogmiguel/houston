import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ThreadProjection,
} from "@houston-app/contracts";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@houston-app/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import { RUN_OUTPUT_MAX_REJECTIONS } from "./runOutput.ts";

/** What a refused dispatch tells its caller: the cause, not the generic wrapper. */
const messageOf = (error: unknown) => userFacingDispatchErrorMessage(error) ?? String(error);

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
type Turn = ProviderAdapter.ProviderAdapterV2TurnInput;
type DispatchMode = Extract<
  Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  { readonly type: "message.dispatch" }
>["dispatchMode"];

const schema = {
  type: "object",
  properties: { verdict: { type: "string" } },
  required: ["verdict"],
  additionalProperties: false,
} as const;

/** A provider that accepts turns and records the prompts it was sent. */
const makeProvider = (cwd: string, supportsMcpTools: boolean) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const now = yield* DateTime.now;
    const capabilities: OrchestrationV2ProviderCapabilities = {
      ...CodexProviderCapabilitiesV2,
      tools: { ...CodexProviderCapabilitiesV2.tools, supportsMcpTools },
    };
    const provider = { accepted: [] as Array<string> };
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(capabilities),
      planSelectionTransition: () => Effect.succeed({ type: "restart_session" }),
      openSession: (session) =>
        Effect.succeed({
          instanceId,
          driver,
          providerSessionId: session.providerSessionId,
          providerSession: {
            id: session.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready" as const,
            cwd,
            model: modelSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: session.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn: Turn) =>
            Effect.gen(function* () {
              provider.accepted.push(turn.message.text);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn: () => Effect.die("unused"),
          interruptTurn: () => Effect.die("unused"),
          respondToRuntimeRequest: () => Effect.die("unused"),
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        }),
    };
    return { provider, registry: ProviderAdapterRegistry.layerSingle(adapter) };
  });
type Provider = Effect.Success<ReturnType<typeof makeProvider>>["provider"];

const driveThread = (name: string, cwd: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    const projection = orchestrator.getThreadProjection(threadId);
    const create = orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: name,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const send = (
      text: string,
      options: {
        readonly dispatchMode?: DispatchMode;
        readonly outputSchema?: Readonly<Record<string, unknown>>;
      } = {},
    ) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send:${name}:${text}`),
        threadId,
        messageId: MessageId.make(`message:${name}:${text}`),
        text,
        attachments: [],
        modelSelection,
        dispatchMode: options.dispatchMode ?? { type: "start_immediately" },
        ...(options.outputSchema === undefined
          ? {}
          : { outputSchema: options.outputSchema as typeof schema }),
        createdBy: "user",
        creationSource: "web",
      });
    const submit = (runId: RunId, value: unknown, label: string) =>
      orchestrator.dispatch({
        type: "run.output.submit",
        commandId: CommandId.make(`submit:${name}:${label}`),
        threadId,
        runId,
        value: value as never,
      });
    const reject = (runId: RunId, label: string) =>
      orchestrator.dispatch({
        type: "run.output.reject",
        commandId: CommandId.make(`reject:${name}:${label}`),
        threadId,
        runId,
        problem: `The result does not match the schema (${label}).`,
      });
    const until = (predicate: (current: OrchestrationV2ThreadProjection) => boolean) =>
      Effect.gen(function* () {
        // Read before the projection, so no event between the two is missed.
        const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
        const reached = yield* orchestrator
          .streamStoredEventsFrom({ threadId, afterSequence })
          .pipe(
            Stream.mapEffect(() => projection),
            Stream.filter(predicate),
            Stream.runHead,
            Effect.forkScoped({ startImmediately: true }),
          );
        const current = yield* projection;
        return predicate(current) ? current : Option.getOrThrow(yield* Fiber.join(reached));
      });
    const startRunning = (text: string, outputSchema?: Readonly<Record<string, unknown>>) =>
      send(text, outputSchema === undefined ? {} : { outputSchema }).pipe(
        Effect.andThen(worker.drain()),
        Effect.andThen(
          until((current) => current.providerTurns.some((turn) => turn.status === "running")),
        ),
      );
    return { create, send, submit, reject, projection, until, startRunning, worker };
  });
type Thread = Effect.Success<ReturnType<typeof driveThread>>;

const run = <A, E, R>(
  name: string,
  body: (thread: Thread, provider: Provider) => Effect.Effect<A, E, R>,
  options: { readonly supportsMcpTools?: boolean } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "houston-run-output-" });
    const database = SqlitePersistence.layerFromPath(path.join(directory, "state.sqlite")).pipe(
      Layer.provide(services),
    );
    const cwd = yield* checkpointWorkspace(name);
    const { provider, registry } = yield* makeProvider(cwd, options.supportsMcpTools ?? true);
    return yield* Effect.gen(function* () {
      const thread = yield* driveThread(name, cwd);
      yield* thread.create;
      return yield* body(thread, provider);
    }).pipe(
      Effect.provide(
        Layer.merge(
          ProviderReplayHarness.layerWithRegistry({ name }, registry, {
            databaseLayer: database,
            runEffectWorker: false,
          }),
          database,
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(services));

it.effect("a run asked for a result keeps its schema and tells the agent how to return it", () =>
  run("run-output-prompt", (thread, provider) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review the change", schema);

      assert.deepEqual(running.runs[0]?.outputSchema, schema);
      assert.equal(provider.accepted.length, 1);
      const prompt = provider.accepted[0]!;
      assert.isTrue(prompt.startsWith("Review the change"));
      assert.include(prompt, "houston_submit_output");
      assert.include(prompt, JSON.stringify(schema));
    }),
  ),
);

it.effect("a run that was not asked for a result gets no instructions", () =>
  run("run-output-plain", (thread, provider) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review the change");

      assert.isUndefined(running.runs[0]?.outputSchema);
      assert.deepEqual(provider.accepted, ["Review the change"]);
    }),
  ),
);

it.effect("a provider that cannot call MCP tools is refused by name, and no run is created", () =>
  run(
    "run-output-refused",
    (thread, provider) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(thread.send("Review", { outputSchema: schema }));
        const text = messageOf(error);
        assert.include(text, "Provider codex");
        assert.include(text, "supportsMcpTools");
        assert.deepEqual((yield* thread.projection).runs, []);
        assert.deepEqual(provider.accepted, []);
      }),
    { supportsMcpTools: false },
  ),
);

it.effect("a provider command cannot be asked for a result", () =>
  run("run-output-command", (thread) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(thread.send("/compact", { outputSchema: schema }));
      assert.include(messageOf(error), "/compact");
      assert.deepEqual((yield* thread.projection).runs, []);
    }),
  ),
);

it.effect("a schema that cannot be used is refused with the reason", () =>
  run("run-output-bad-schema", (thread) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        thread.send("Review", { outputSchema: { $ref: "#/$defs/Missing" } }),
      );
      assert.include(messageOf(error), "not a usable JSON Schema");
      assert.deepEqual((yield* thread.projection).runs, []);
    }),
  ),
);

it.effect("a message asking for a result queues behind a running turn instead of steering it", () =>
  run("run-output-queue", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("first");
      yield* thread.send("second", {
        outputSchema: schema,
        dispatchMode: { type: "steer_active", targetRunId: running.runs[0]!.id },
      });

      const projection = yield* thread.projection;
      const second = projection.runs.find((candidate) => candidate.ordinal === 2);
      assert.equal(second?.status, "queued");
      assert.deepEqual(second?.outputSchema, schema);
    }),
  ),
);

it.effect("a submission is stored on the run, once", () =>
  run("run-output-submit", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review", schema);
      const runId = running.runs[0]!.id;

      yield* thread.submit(runId, { verdict: "merge" }, "first");
      const stored = (yield* thread.projection).runs[0]!;
      assert.deepEqual(stored.output?.value, { verdict: "merge" });

      const again = yield* Effect.flip(thread.submit(runId, { verdict: "fix" }, "second"));
      assert.include(messageOf(again), "already has its result");
      assert.deepEqual((yield* thread.projection).runs[0]!.output?.value, { verdict: "merge" });
    }),
  ),
);

it.effect("a run that was not asked for a result takes no submission", () =>
  run("run-output-unasked", (thread) =>
    Effect.gen(function* () {
      const running = yield* thread.startRunning("Review");
      const error = yield* Effect.flip(
        thread.submit(running.runs[0]!.id, { verdict: "merge" }, "unasked"),
      );
      assert.include(messageOf(error), "was not asked for a result");
      assert.isUndefined((yield* thread.projection).runs[0]!.output);
    }),
  ),
);

it.effect(
  "rejected submissions are counted, and the run records an error that names the limit once they are used up",
  () =>
    run("run-output-limit", (thread) =>
      Effect.gen(function* () {
        const running = yield* thread.startRunning("Review", schema);
        const runId = running.runs[0]!.id;

        for (let attempt = 1; attempt < RUN_OUTPUT_MAX_REJECTIONS; attempt += 1) {
          yield* thread.reject(runId, `attempt-${attempt}`);
          const counted = (yield* thread.projection).runs[0]!;
          assert.equal(counted.outputRejections, attempt);
          assert.isUndefined(counted.outputError);
        }

        yield* thread.reject(runId, "last");
        const exhausted = (yield* thread.projection).runs[0]!;
        assert.equal(exhausted.outputRejections, RUN_OUTPUT_MAX_REJECTIONS);
        assert.equal(exhausted.outputError?.limit, RUN_OUTPUT_MAX_REJECTIONS);
        assert.equal(exhausted.outputError?.rejections, RUN_OUTPUT_MAX_REJECTIONS);
        assert.include(
          exhausted.outputError?.message ?? "",
          `limit of ${RUN_OUTPUT_MAX_REJECTIONS}`,
        );
        assert.include(exhausted.outputError?.message ?? "", "(last)");

        const after = yield* Effect.flip(thread.submit(runId, { verdict: "merge" }, "late"));
        assert.include(messageOf(after), "takes no more submissions");
        assert.isUndefined((yield* thread.projection).runs[0]!.output);
      }),
    ),
);
