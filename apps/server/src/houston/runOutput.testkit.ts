import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  NodeId,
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
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RunOutputReactor from "./runOutputReactor.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";

/** What a refused dispatch tells its caller: the cause, not the generic wrapper. */
export const messageOf = (error: unknown) => userFacingDispatchErrorMessage(error) ?? String(error);

export const driver = ProviderDriverKind.make("codex");
export const instanceId = ProviderInstanceId.make("codex");
export const modelSelection = { instanceId, model: "test-model" };
const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
type Turn = ProviderAdapter.ProviderAdapterV2TurnInput;
type DispatchMode = Extract<
  Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0],
  { readonly type: "message.dispatch" }
>["dispatchMode"];

export const schema = {
  type: "object",
  properties: { verdict: { type: "string" } },
  required: ["verdict"],
  additionalProperties: false,
} as const;

/** A provider that accepts turns and records the prompts it was sent. */
export const makeProvider = (cwd: string, supportsMcpTools: boolean) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const now = yield* DateTime.now;
    const capabilities: OrchestrationV2ProviderCapabilities = {
      ...CodexProviderCapabilitiesV2,
      tools: { ...CodexProviderCapabilitiesV2.tools, supportsMcpTools },
    };
    const turns: Array<Turn> = [];
    const provider = {
      accepted: [] as Array<string>,
      turns,
      /** Reports a provider-native subagent of the newest turn in the given status. */
      subagent: (status: "running" | "completed" | "cancelled") =>
        Effect.gen(function* () {
          const turn = turns.at(-1)!;
          const at = yield* DateTime.now;
          yield* Queue.offer(events, {
            type: "subagent.updated",
            driver,
            subagent: {
              id: NodeId.make("subagent:helper"),
              threadId: turn.threadId,
              runId: turn.runId,
              parentNodeId: turn.rootNodeId,
              origin: "provider_native",
              createdBy: "agent",
              driver,
              providerInstanceId: instanceId,
              providerThreadId: turn.providerThread.id,
              childThreadId: null,
              nativeTaskRef: null,
              prompt: "Look something up",
              title: null,
              model: null,
              status,
              result: null,
              startedAt: now,
              completedAt: status === "running" ? null : at,
              updatedAt: at,
            },
          });
        }),
      /** Ends the newest turn the provider accepted, the way a provider reports its end. */
      finish: (
        status: "completed" | "failed" | "interrupted" | "cancelled",
        failureClass: "provider_error" | "usage_limit" = "provider_error",
      ) =>
        Effect.gen(function* () {
          const turn = turns.at(-1)!;
          const providerTurn = {
            id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
            providerThreadId: turn.providerThread.id,
            nodeId: turn.rootNodeId,
            runAttemptId: turn.attemptId,
            nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" },
            ordinal: turn.providerTurnOrdinal,
            startedAt: now,
          } as const;
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...providerTurn, status, completedAt: yield* DateTime.now },
          });
          yield* Queue.offer(
            events,
            status === "failed"
              ? {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: providerTurn.id,
                  runOrdinal: turn.runOrdinal,
                  failureItemOrdinal: 1,
                  status,
                  failure: {
                    class: failureClass,
                    message: "The provider failed.",
                    code: null,
                    retryable: null,
                  },
                  threadDisposition: "reusable",
                }
              : {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId: providerTurn.id,
                  runOrdinal: turn.runOrdinal,
                  status,
                  failure: null,
                  threadDisposition: "reusable",
                },
          );
        }),
    };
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
              turns.push(turn);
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
export type Provider = Effect.Success<ReturnType<typeof makeProvider>>["provider"];

export const driveThread = (name: string, cwd: string, provider: Provider) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    const projectId = ProjectId.make(`project:${name}`);
    const projection = orchestrator.getThreadProjection(threadId);
    const create = orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId,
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
    /**
     * Ends the run that is running the way its provider reports it, and lets the server finish
     * its end of it: the checkpoint that completes a run.
     */
    const endRun = (
      status: "completed" | "failed" | "interrupted" | "cancelled",
      failureClass?: "provider_error" | "usage_limit",
    ) =>
      Effect.gen(function* () {
        const ending = (yield* projection).runs.findLast((candidate) =>
          ["starting", "running", "waiting"].includes(candidate.status),
        )!;
        const statusOf = (current: OrchestrationV2ThreadProjection) =>
          current.runs.find((candidate) => candidate.id === ending.id)?.status ?? "";
        const ended = ["completed", "failed", "interrupted", "cancelled"];
        yield* provider.finish(status, failureClass);
        // A completed turn waits for its checkpoint, which the effect worker takes.
        yield* until((current) => ["waiting", ...ended].includes(statusOf(current)));
        yield* worker.drain();
        return yield* until((current) => ended.includes(statusOf(current)));
      });
    return {
      create,
      send,
      submit,
      reject,
      projection,
      until,
      startRunning,
      worker,
      endRun,
      projectId,
      threadId,
    };
  });
export type Thread = Effect.Success<ReturnType<typeof driveThread>>;

export const run = <A, E, R>(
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
    const harness = ProviderReplayHarness.layerWithRegistry({ name }, registry, {
      databaseLayer: database,
      runEffectWorker: false,
    });
    return yield* Effect.gen(function* () {
      const thread = yield* driveThread(name, cwd, provider);
      yield* thread.create;
      return yield* body(thread, provider);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          harness,
          database,
          ThreadManagementService.layer.pipe(
            Layer.provide(harness),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
          ),
          RunOutputReactor.layer.pipe(Layer.provide(harness)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(services));
