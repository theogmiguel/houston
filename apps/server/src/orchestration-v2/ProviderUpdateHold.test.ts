import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as DateTime from "effect/DateTime";
import { LimitWindowRegistry } from "../houston/runStart/LimitWindowRegistry.ts";
import { ProviderUpdateGate } from "../houston/runStart/ProviderUpdateGate.ts";
import * as ProviderUpdateHoldWorker from "../houston/runStart/ProviderUpdateHoldWorker.ts";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const projectId = ProjectId.make("project:provider-update");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "provider-update-hold" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        {
          databaseLayer: layerDatabase,
          runEffectWorker: false,
          settings: { snoozeLimitedThreads: true, holdUnlimitedThreads: true },
        },
      ),
    ),
  ),
  Layer.provideMerge(
    ServerSettings.layerTest({ snoozeLimitedThreads: true, holdUnlimitedThreads: true }),
  ),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

const createThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/srv/provider-update",
      createdBy: "user",
      creationSource: "web",
    });
  });

const send = (threadId: ThreadId, origin: "user" | "automatic") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}`),
      text: "hello",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: origin === "user" ? "user" : "agent",
      creationSource: origin === "user" ? "web" : "server",
      startOrigin: origin,
    });
    return (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
  });

it.layer(layerTest)("provider update hold", (it) => {
  it.effect.each(["user", "automatic"] as const)(
    "holds a run start with origin %s during an install and starts it afterwards",
    (origin) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const gate = yield* ProviderUpdateGate;
        const sweep = yield* ProviderUpdateHoldWorker.makeWorker;
        const threadId = ThreadId.make(`thread:update-${origin}`);
        yield* createThread(threadId);

        const held = yield* gate.whileUpdating([instanceId], send(threadId, origin));
        assert.equal(held?.status, "queued");
        assert.isTrue(held?.queueHeld === true);
        assert.equal(held?.queueHeldReason?.kind, "provider_update");
        assert.equal(held?.queueHeldReason?.providerInstanceId, instanceId);
        assert.include(held?.queueHeldReason?.message ?? "", instanceId);

        // The install is still running: a sweep must leave the run waiting.
        yield* gate.whileUpdating([instanceId], sweep());
        const stillHeld = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
        assert.equal(stillHeld?.status, "queued");

        yield* sweep();
        const started = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
        assert.equal(started?.id, held?.id);
        assert.equal(started?.status, "starting");
        assert.isFalse(started?.queueHeld === true);
      }),
  );

  it.effect("keeps a usage-limit hold on a released run instead of bypassing admission", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const gate = yield* ProviderUpdateGate;
      const registry = yield* LimitWindowRegistry;
      const sweep = yield* ProviderUpdateHoldWorker.makeWorker;
      const threadId = ThreadId.make("thread:update-limited");
      yield* createThread(threadId);
      const held = yield* gate.whileUpdating([instanceId], send(threadId, "automatic"));
      assert.equal(held?.queueHeldReason?.kind, "provider_update");

      // The account hits its limit while the install runs.
      const now = yield* DateTime.now;
      yield* registry.recordFailure({
        providerInstanceId: instanceId,
        model: null,
        resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
        now,
      });
      yield* sweep();

      const after = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
      assert.equal(after?.id, held?.id);
      assert.equal(after?.status, "queued");
      assert.isTrue(after?.queueHeld === true);
      assert.equal(after?.queueHeldReason?.kind, "usage_limit");
    }),
  );

  it.effect("starts a run at once when no install is running", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:update-idle");
      yield* createThread(threadId);
      assert.equal((yield* send(threadId, "user"))?.status, "starting");
    }),
  );

  it.effect("Send now starts a held run even while the install is still running", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const gate = yield* ProviderUpdateGate;
      const threadId = ThreadId.make("thread:update-send-now");
      yield* createThread(threadId);
      const held = yield* gate.whileUpdating([instanceId], send(threadId, "user"));
      assert.equal(held?.queueHeldReason?.kind, "provider_update");

      yield* gate.whileUpdating(
        [instanceId],
        orchestrator.dispatch({
          type: "queued-run.start",
          commandId: CommandId.make(`send-now:${threadId}`),
          threadId,
          runId: held!.id,
        }),
      );
      const started = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
      assert.equal(started?.status, "starting");
    }),
  );
});
