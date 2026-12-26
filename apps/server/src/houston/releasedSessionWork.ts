import {
  type OrchestrationV2RestartCancelledBackgroundWork,
  type ProviderThreadId,
  type ThreadId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import type * as EventSink from "../orchestration-v2/EventSink.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  cancelledBackgroundItemWork,
  cancelledItem,
  isAppOwnedDelegationItem,
  isBackgroundCapableTurnItemType,
  isNonterminalTurnItemStatus,
} from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import { writeLostBackgroundWork } from "./lostBackgroundWork.ts";

/**
 * Ends the commands, tools and native subagents a released session left unfinished: no event for
 * them can arrive once its process is gone. Runs still live settle their own items, a restart
 * reconciles a shutdown, and agents that report a task list are recorded from that list instead.
 */
export const settleReleasedSessionItems = Effect.fn("houston.settleReleasedSessionItems")(
  function* (
    deps: {
      readonly projectionStore: ProjectionStore.ProjectionStoreV2Shape;
      readonly eventSink: EventSink.EventSinkV2Shape;
      readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    },
    input: {
      readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      readonly reason:
        | "idle_timeout"
        | "tools_changed"
        | "runtime_error"
        | "manual_shutdown"
        | "server_shutdown";
      readonly releasedAt: DateTime.Utc;
      readonly threadIds: ReadonlyArray<ThreadId>;
    },
  ) {
    const { runtime } = input;
    if (
      input.reason === "server_shutdown" ||
      runtime.backgroundTasksEndWithProcess === true ||
      runtime.backgroundWorkOutlivesSession === true
    ) {
      return;
    }
    const providerSessionId = runtime.providerSessionId;
    const unfinished = yield* deps.projectionStore.getThreadIdsWithUnfinishedWork([
      ...new Set(input.threadIds),
    ]);
    for (const threadId of unfinished) {
      const projection = yield* deps.projectionStore.getThreadRecords(
        threadId,
        ["runs", "providerThreads", "turnItems"],
        {
          turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
          turnItemStatuses: ["pending", "running", "waiting"],
        },
      );
      const ownThreads = new Set(
        projection.providerThreads
          .filter((providerThread) => providerThread.providerSessionId === providerSessionId)
          .map((providerThread) => providerThread.id),
      );
      const liveRuns = new Set(
        projection.runs
          .filter(
            (run) =>
              run.status === "preparing" || run.status === "starting" || run.status === "running",
          )
          .map((run) => run.id),
      );
      const items = projection.turnItems.filter(
        (item) =>
          isBackgroundCapableTurnItemType(item.type) &&
          isNonterminalTurnItemStatus(item.status) &&
          !isAppOwnedDelegationItem(item) &&
          item.providerThreadId != null &&
          ownThreads.has(item.providerThreadId) &&
          (item.runId === null || !liveRuns.has(item.runId)) &&
          // A newer process under the same session id started its work after the release.
          DateTime.isLessThanOrEqualTo(item.startedAt ?? item.updatedAt, input.releasedAt),
      );
      if (items.length === 0) continue;

      // Record first: a crash between the writes must not leave ended work with no record.
      if (input.reason === "idle_timeout") {
        const lost = new Map<ProviderThreadId, OrchestrationV2RestartCancelledBackgroundWork[]>();
        for (const item of items) {
          const entry = cancelledBackgroundItemWork(item, projection);
          if (entry === undefined || entry.providerThreadId == null) continue;
          lost.set(entry.providerThreadId, [
            ...(lost.get(entry.providerThreadId) ?? []),
            entry.work,
          ]);
        }
        for (const [providerThreadId, work] of lost) {
          yield* writeLostBackgroundWork(
            {
              readRuns: (id) =>
                deps.projectionStore
                  .getThreadRecords(id, ["runs"])
                  .pipe(Effect.map(({ runs }) => runs)),
              eventSink: deps.eventSink,
              allocateEventId: deps.idAllocator.allocate.event({ threadId, providerSessionId }),
            },
            {
              threadId,
              providerThreadId,
              tasks: [],
              work,
              cause: "idle_release",
              notAfter: input.releasedAt,
            },
          );
        }
      }

      const now = yield* DateTime.now;
      const { nodes } = yield* deps.projectionStore.getThreadRecords(threadId, ["nodes"], {
        nodeIds: items.flatMap((item) => (item.nodeId === null ? [] : [item.nodeId])),
      });
      for (const item of items) {
        const node = nodes.find(
          (candidate) =>
            candidate.id === item.nodeId && isNonterminalTurnItemStatus(candidate.status),
        );
        const base = {
          threadId,
          driver: runtime.driver,
          occurredAt: now,
          ...(item.runId === null ? {} : { runId: item.runId }),
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        };
        yield* deps.eventSink.writeIfTurnItemUnfinished({
          turnItemId: item.id,
          events: [
            {
              ...base,
              id: yield* deps.idAllocator.allocate.event({ threadId, providerSessionId }),
              type: "turn-item.updated",
              payload: cancelledItem(item, now),
            },
            ...(node === undefined
              ? []
              : [
                  {
                    ...base,
                    id: yield* deps.idAllocator.allocate.event({ threadId, providerSessionId }),
                    type: "node.updated" as const,
                    nodeId: node.id,
                    payload: { ...node, status: "cancelled" as const, completedAt: now },
                  },
                ]),
          ],
        });
      }
    }
  },
);
