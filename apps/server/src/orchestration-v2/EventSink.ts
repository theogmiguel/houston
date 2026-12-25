import {
  CommandId,
  type OrchestrationV2Run,
  OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  OrchestrationV2StoredEvent,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  NodeId,
  type ProjectId,
  ThreadId,
  TurnItemId,
} from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import { replayAndBufferProjectedLiveEvents } from "./LiveStreamBudget.ts";
import type {
  AppendedAgentEvent,
  UnsequencedProjectEvent,
} from "../persistence/OrchestrationEventStore.ts";
import { projectDomainEventForWire } from "./WireProjection.ts";
import { makeRunOutcomeRecorder, type RunOutcome } from "./RunMetrics.ts";

import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

export class EventSinkWriteError extends Schema.TaggedError<EventSinkWriteError>()(
  "EventSinkWriteError",
  {
    eventCount: Schema.Number,
    commandId: Schema.optional(CommandId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to write ${this.eventCount} orchestration V2 event(s).`;
  }
}

export class EventSinkStreamError extends Schema.TaggedError<EventSinkStreamError>()(
  "EventSinkStreamError",
  {
    threadId: Schema.optional(ThreadId),
    afterSequence: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.threadId === undefined
      ? "Failed to stream orchestration V2 events."
      : `Failed to stream orchestration V2 events for thread ${this.threadId}.`;
  }
}

export const EventSinkV2Error = Schema.Union([EventSinkWriteError, EventSinkStreamError]);
export type EventSinkV2Error = typeof EventSinkV2Error.Type;

export interface EventSinkV2Shape {
  readonly write: (input: {
    /** Return no events if another thread owns this native session at commit time. */
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeWithEffects: (input: {
    /**
     * Rebuilds each run.updated from the stored row with only its delegatedCompletion replaced.
     * The batch must not also change that run's lifecycle.
     */
    readonly updateDelegatedCompletionOnly?: boolean;
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeIfRunCurrent: (input: {
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedStatus: OrchestrationV2Run["status"];
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects?: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the expected attempt and ordinal still own the provider thread, protecting newer attempts. */
  readonly writeIfProviderThreadOwner: (input: {
    readonly guardPendingUserInputCancellations?: boolean;
    readonly commandId?: CommandId;
    readonly providerThreadId: ProviderThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedLastRunOrdinal: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the full provider row equals expected; some writers do not advance updatedAt. */
  readonly writeIfProviderThreadUnchanged: (input: {
    readonly expected: OrchestrationV2ProviderThread;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only while the turn item is unfinished, so a late final update is kept. */
  readonly writeIfTurnItemUnfinished: (input: {
    readonly turnItemId: TurnItemId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<{ readonly committed: boolean }, EventSinkV2Error>;
  readonly commitCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
    readonly cancelUnsettledEffects?: {
      readonly effectTypes: ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2["type"]>;
      readonly reason: string;
    };
    /** Like writeWithEffects' updateDelegatedCompletionOnly, for this run's run.updated only. */
    readonly updateDelegatedCompletionOnlyRunId?: RunId;
  }) => Effect.Effect<
    {
      readonly receipt: CommandReceiptStore.CommandReceiptV2;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
      readonly committed: boolean;
      readonly cancelledEffectCount: number;
    },
    EventSinkV2Error
  >;
  readonly commitRejectedCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.CommandReceiptV2, EventSinkV2Error>;
  readonly commitProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly event: UnsequencedProjectEvent;
  }) => Effect.Effect<
    { readonly receipt: CommandReceiptStore.ProjectCommandReceiptV2; readonly committed: boolean },
    EventSinkV2Error
  >;
  readonly commitRejectedProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.ProjectCommandReceiptV2, EventSinkV2Error>;
  readonly stream: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    /** Bound RPC subscribers; internal workers must not drop their subscription under load. */
    readonly bounded?: boolean;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
  readonly latestSequence: (input?: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<number, EventSinkV2Error>;
  readonly readByCommandId: (input: {
    readonly commandId: CommandId;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
}

export class EventSinkV2 extends Context.Service<EventSinkV2, EventSinkV2Shape>()(
  "@houston-app/cli/orchestration-v2/EventSink/EventSinkV2",
) {}

// Houston: every follower of a thread shares one wire copy of a live event, so the budget sizes it once.
const wireCopies = new WeakMap<OrchestrationV2StoredEvent, OrchestrationV2StoredEvent>();
const projectStoredEventForWire = (stored: OrchestrationV2StoredEvent) => {
  let projected = wireCopies.get(stored);
  if (projected === undefined) {
    projected = { ...stored, event: projectDomainEventForWire(stored.event) };
    wireCopies.set(stored, projected);
  }
  return projected;
};

const layerBase: Layer.Layer<
  EventSinkV2,
  never,
  | CommandReceiptStore.CommandReceiptStoreV2
  | EffectOutbox.EffectOutboxV2
  | EventStore.EventStoreV2
  | ProjectionStore.ProjectionStoreV2
  | ProjectStore.ProjectStoreV2
  | SqlClient.SqlClient
  | TurnItemPositionStore.TurnItemPositionStoreV2
> = Layer.effect(
  EventSinkV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const commandReceipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const liveEvents = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
    const liveEventsByType = new Map<
      OrchestrationV2DomainEvent["type"],
      PubSub.PubSub<OrchestrationV2StoredEvent>
    >();
    // A thread's subscribers queue only its events; an entry lives while the thread has subscribers.
    const liveEventsByThread = new Map<
      ThreadId,
      { readonly pubsub: PubSub.PubSub<OrchestrationV2StoredEvent>; subscribers: number }
    >();
    const threadLiveEvents = (threadId: ThreadId) =>
      Effect.acquireRelease(
        PubSub.unbounded<OrchestrationV2StoredEvent>().pipe(
          Effect.map((created) => {
            const lane = liveEventsByThread.get(threadId) ?? { pubsub: created, subscribers: 0 };
            lane.subscribers += 1;
            liveEventsByThread.set(threadId, lane);
            return lane;
          }),
        ),
        (lane) =>
          Effect.sync(() => {
            lane.subscribers -= 1;
            if (lane.subscribers === 0) liveEventsByThread.delete(threadId);
          }),
      ).pipe(Effect.map((lane) => lane.pubsub));
    const publishLiveEvents =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2StoredEvent>) {
        yield* PubSub.publishAll(liveEvents, events);
        for (const [type, pubsub] of liveEventsByType) {
          yield* PubSub.publishAll(
            pubsub,
            events.filter((stored) => stored.event.type === type),
          );
        }
        if (liveEventsByThread.size === 0) return;
        for (const stored of events) {
          const lane = liveEventsByThread.get(stored.event.threadId);
          if (lane !== undefined) yield* PubSub.publish(lane.pubsub, stored);
        }
      });
    const runOutcomes = makeRunOutcomeRecorder((threadId) =>
      // One payload row; unlike the shell, it still resolves a deleted child thread.
      projectionStore
        .getThread(threadId)
        .pipe(Effect.map((thread) => thread.lineage.relationshipToParent === "subagent")),
    );
    // Recorded before publication, so an interrupted publish cannot lose a committed outcome.
    const publishStoredEvents = (
      events: ReadonlyArray<OrchestrationV2StoredEvent>,
      outcomes: ReadonlyArray<RunOutcome>,
    ) =>
      runOutcomes
        .record(outcomes)
        .pipe(
          Effect.andThen(eventStore.publishCommitted(events)),
          Effect.andThen(publishLiveEvents(events)),
        );

    // Serialize commit and publish; reordered publication makes clients drop earlier sequences.
    const publishLane = yield* Semaphore.make(1);
    // restoreTransaction re-applies an enclosing mask's restore to the transaction body:
    // commitThenPublish runs under its own mask, so the body's restore below would
    // otherwise restore to that mask's uninterruptible region and cancellation could
    // never interrupt a writer paused inside its transaction.
    type RestoreEffect = <B, E2, R2>(effect: Effect.Effect<B, E2, R2>) => Effect.Effect<B, E2, R2>;
    const identityRestore: RestoreEffect = (effect) => effect;
    const commitThenPublishDirect = <A, E, R>(
      transaction: Effect.Effect<A, E, R>,
      publish: (committed: A) => Effect.Effect<void>,
      restoreTransaction: RestoreEffect = identityRestore,
    ) =>
      Effect.uninterruptibleMask((restore) => {
        let holdsLane = false;
        const takeLane = publishLane.take(1).pipe(
          Effect.andThen(
            Effect.sync(() => {
              holdsLane = true;
            }),
          ),
          Effect.uninterruptible,
        );
        // Cancellation may roll back the transaction's work. Once it commits,
        // every subscriber must hear about it before this writer can exit.
        // Otherwise a failed child run can leave its parent's task running.
        return sql
          .withTransaction(Effect.tap(restore(restoreTransaction(transaction)), () => takeLane))
          .pipe(
            Effect.tap(publish),
            Effect.ensuring(
              Effect.suspend(() => (holdsLane ? publishLane.release(1) : Effect.void)),
            ),
            // A rolled-back transaction may have cached an ordinal for a position row that
            // never committed; drop the cache before any retry re-allocates.
            Effect.onError(() => turnItemPositions.invalidate()),
          );
      });

    // Group commit: writes arriving while a batch commits share its transaction; nothing
    // waits on a timer and fan-out follows commit, so a crash loses nothing fanned out.
    // A lone writer claims the slot and commits inline on its own fiber; writers arriving
    // while the slot is held queue, and the worker waits out an inline leader to batch them.
    interface QueuedCommit {
      // Bodies run with every service captured by closure; the context is supplied by the
      // worker (merged with the caller's), so no requirements are declared here.
      readonly transaction: Effect.Effect<unknown, unknown, never>;
      readonly publish: (committed: never) => Effect.Effect<void, unknown, never>;
      readonly deferred: Deferred.Deferred<unknown, unknown>;
      // The caller's fiber context (minus the transaction connection, its scope and the
      // parent span, which the worker's transaction supplies itself), so caller-provided
      // services still apply when the worker runs this write.
      readonly services: Context.Context<unknown>;
      readonly cancelledSignal: Deferred.Deferred<void>;
      cancelled: boolean;
    }
    const commitQueue = yield* Queue.unbounded<QueuedCommit>();
    // Writes offered but not yet completed. Registered before the offer so the worker's
    // exit path can fail every stranded deferred instead of leaving its caller hanging;
    // removed when the worker completes the write. Callers wrap this cause in
    // EventSinkWriteError, so a late write fails typed and names the shutdown.
    const pendingCommits = new Set<QueuedCommit>();
    const commitWorkerShutdownCause = new Error(
      "Event sink is shut down: the commit worker exited before this write committed.",
    );
    const completeCommit = (item: QueuedCommit, exit: Exit.Exit<unknown, unknown>) =>
      Effect.sync(() => {
        pendingCommits.delete(item);
      }).pipe(Effect.andThen(Deferred.done(item.deferred, exit)));

    // The commit slot serializes the inline leader against worker batches. It is only ever
    // read or written inside single synchronous steps, so claims need no lock: a claim is the
    // check and the assignment in one Effect.sync. "workerPending" means the slot is reserved
    // for queued writes (the worker claims it next); later writers queue behind them.
    type CommitSlot = "free" | "inline" | "workerPending" | "worker";
    let commitSlot: CommitSlot = "free";
    let commitSlotReleased: Deferred.Deferred<void> | undefined;
    let commitWorkerShutdown = false;
    // Offers not yet claimed by the worker, including the item it has taken but not yet
    // claimed the slot for: lets a release reserve the slot for those writes instead of
    // freeing it for a later inline writer to overtake the taken item.
    let queuedCommitCount = 0;
    const releaseCommitSlot = (released: Deferred.Deferred<void>) =>
      Effect.sync(() => {
        if (commitSlotReleased === released) {
          commitSlotReleased = undefined;
          commitSlot = queuedCommitCount > 0 ? "workerPending" : "free";
        }
        Deferred.doneUnsafe(released, Effect.void);
      });
    type InlineClaim =
      | { readonly kind: "claimed"; readonly released: Deferred.Deferred<void> }
      | { readonly kind: "busy" }
      | { readonly kind: "shutdown" };
    const tryClaimInlineCommitSlot = (): InlineClaim => {
      if (commitWorkerShutdown) return { kind: "shutdown" };
      if (commitSlot !== "free") return { kind: "busy" };
      const released = Deferred.makeUnsafe<void>();
      commitSlot = "inline";
      commitSlotReleased = released;
      return { kind: "claimed", released };
    };
    // The worker claims the slot for its batch, waiting out an inline leader first. The wait
    // is uninterruptible, like the batch that follows: on scope close the worker still drains
    // writes queued behind the leader before it exits and shuts the queue down.
    const claimWorkerCommitSlot: Effect.Effect<Deferred.Deferred<void>> = Effect.gen(function* () {
      for (;;) {
        const step = yield* Effect.sync(
          ():
            | { readonly claimed: Deferred.Deferred<void> }
            | { readonly waiting: Deferred.Deferred<void> | undefined } => {
            if (commitSlot === "inline") return { waiting: commitSlotReleased };
            const released = Deferred.makeUnsafe<void>();
            commitSlot = "worker";
            commitSlotReleased = released;
            return { claimed: released };
          },
        );
        if ("claimed" in step) return step.claimed;
        if (step.waiting === undefined) {
          yield* Effect.yieldNow;
        } else {
          yield* Effect.uninterruptible(Deferred.await(step.waiting));
        }
      }
    });

    // The caller's services win over the worker's current context, except the keys stripped
    // at capture (transaction connection, scope, parent span, reactivity deferral,
    // TurnItemPositionStore.InCommitWorker), which only the worker's context supplies.
    const withItemServices = <A, E, R>(item: QueuedCommit, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.updateContext(
          (ctx: Context.Context<R>) => Context.merge(ctx, item.services) as Context.Context<R>,
        ),
      );

    // Interrupting the caller interrupts its body (rolling the transaction back) even
    // though the worker fiber runs it.
    const runTransaction = (item: QueuedCommit) =>
      withItemServices(
        item,
        Effect.raceFirst(
          item.transaction,
          Deferred.await(item.cancelledSignal).pipe(Effect.andThen(Effect.interrupt)),
        ),
      );

    const publishAndComplete =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (item: QueuedCommit, committed: unknown) {
        const published = yield* Effect.exit(
          withItemServices(item, item.publish(committed as never)),
        );
        yield* completeCommit(
          item,
          Exit.isSuccess(published)
            ? Exit.succeed(committed)
            : (published as Exit.Exit<unknown, unknown>),
        );
      });

    const runIndividualCommit =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (item: QueuedCommit) {
        let holdsLane = false;
        const takeLane = publishLane.take(1).pipe(
          Effect.andThen(
            Effect.sync(() => {
              holdsLane = true;
            }),
          ),
          Effect.uninterruptible,
        );
        const committed = yield* Effect.exit(
          withItemServices(
            item,
            sql.withTransaction(Effect.tap(runTransaction(item), () => takeLane)),
          ),
        );
        if (Exit.isFailure(committed)) {
          yield* turnItemPositions.invalidate();
          if (holdsLane) yield* publishLane.release(1);
          yield* completeCommit(item, committed);
          return;
        }
        const published = yield* Effect.ensuring(
          Effect.exit(withItemServices(item, item.publish(committed.value as never))),
          Effect.suspend(() => (holdsLane ? publishLane.release(1) : Effect.void)),
        );
        yield* completeCommit(
          item,
          Exit.isSuccess(published)
            ? Exit.succeed(committed.value)
            : (published as Exit.Exit<unknown, unknown>),
        );
      });

    const runCommitBatch =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (batch: ReadonlyArray<QueuedCommit>) {
        const runnable = batch.filter((item) => !item.cancelled);
        for (const item of batch) {
          if (item.cancelled) yield* completeCommit(item, Exit.interrupt());
        }
        if (runnable.length === 0) return;
        let holdsLane = false;
        const takeLane = publishLane.take(1).pipe(
          Effect.andThen(
            Effect.sync(() => {
              holdsLane = true;
            }),
          ),
          Effect.uninterruptible,
        );
        const grouped = Effect.gen(function* () {
          const results: Array<unknown> = [];
          for (const item of runnable) results.push(yield* runTransaction(item));
          return results;
        });
        // The transaction's own spans (BEGIN/COMMIT) take the first writer's context;
        // each body still runs under its own caller's services.
        const committed = yield* Effect.exit(
          withItemServices(runnable[0]!, sql.withTransaction(Effect.tap(grouped, () => takeLane))),
        );
        if (Exit.isFailure(committed)) {
          // One bad write must not fail or lose the rest of its batch: roll the group back
          // and retry each write in its own transaction, preserving per-write outcomes.
          yield* turnItemPositions.invalidate();
          if (holdsLane) yield* publishLane.release(1);
          for (const item of runnable) {
            if (item.cancelled) {
              yield* completeCommit(item, Exit.interrupt());
            } else {
              yield* runIndividualCommit(item);
            }
          }
          return;
        }
        yield* Effect.ensuring(
          Effect.forEach(
            runnable,
            (item, index) => publishAndComplete(item, committed.value[index]!),
            {
              concurrency: 1,
              discard: true,
            },
          ),
          Effect.suspend(() => (holdsLane ? publishLane.release(1) : Effect.void)),
        );
      });

    // Shuts the queue down and fails every write still pending with the shutdown cause.
    const shutdownCommitQueue = Effect.gen(function* () {
      // Set synchronously first: a writer arriving after this point must not claim the inline
      // slot (the direct path would succeed on a sink whose worker is gone).
      commitWorkerShutdown = true;
      yield* Queue.shutdown(commitQueue);
      const stranded = [...pendingCommits];
      pendingCommits.clear();
      for (const item of stranded) {
        yield* completeCommit(item, Exit.fail(commitWorkerShutdownCause));
      }
    });

    const commitWorker = Effect.provideService(
      Effect.gen(function* () {
        for (;;) {
          const first = yield* Queue.take(commitQueue);
          // Claim the slot (waiting out an inline leader), then snapshot whatever else is
          // already queued; Queue.takeAll would wait for one more. The taken item stays
          // counted until the claim lands, so the leader's release reserves the slot for
          // this batch instead of freeing it to an inline writer arriving in between.
          const released = yield* claimWorkerCommitSlot;
          queuedCommitCount -= 1;
          const rest: Array<QueuedCommit> = [];
          let next = yield* Queue.poll(commitQueue);
          while (Option.isSome(next)) {
            rest.push(next.value);
            queuedCommitCount -= 1;
            next = yield* Queue.poll(commitQueue);
          }
          yield* Effect.uninterruptible(runCommitBatch([first, ...rest])).pipe(
            Effect.ensuring(releaseCommitSlot(released)),
          );
        }
      }),
      TurnItemPositionStore.InCommitWorker,
      true,
    ).pipe(
      // Any worker exit (scope close, interruption, defect) shuts the queue down: no later
      // offer is accepted, and pending writes fail with the shutdown cause instead of awaiting
      // a completion nobody will produce. Offers register in pendingCommits before enqueueing,
      // so no accepted write slips between shutdown and the pending snapshot.
      Effect.ensuring(shutdownCommitQueue),
    );
    const layerScope = yield* Effect.scope;
    // Registered before the worker's fork finalizer so it runs after it on scope close
    // (the worker drains its queue, exits, and shuts the queue down itself). It also
    // covers a scope that closes before the worker fiber ever starts, where the
    // worker's own ensuring never evaluates.
    yield* Scope.addFinalizer(layerScope, shutdownCommitQueue);
    yield* Effect.forkIn(commitWorker, layerScope);

    const commitThenPublish = <A, E, R>(
      transaction: Effect.Effect<A, E, R>,
      publish: (committed: A) => Effect.Effect<void>,
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // A caller already inside this client's transaction (e.g. the legacy importer
          // wrapping a write) must stay on its own fiber: the direct path joins that
          // transaction as a savepoint, while the worker would wait for the very lock
          // the caller's transaction holds.
          if (
            (yield* TurnItemPositionStore.InCommitWorker) ||
            Option.isSome(yield* Effect.serviceOption(sql.transactionService))
          ) {
            return yield* commitThenPublishDirect(transaction, publish, restore);
          }
          // No commit in flight: stay on this fiber instead of handing off to the worker.
          // Marked InCommitWorker because the sink owns this transaction (and invalidates the
          // position cache if it rolls back), exactly as on the worker fiber; a caller's own
          // transaction above stays unmarked, so its allocations bypass the cache.
          const inlineClaim = yield* Effect.sync(tryClaimInlineCommitSlot);
          if (inlineClaim.kind === "shutdown") {
            return yield* Effect.fail(commitWorkerShutdownCause);
          }
          if (inlineClaim.kind === "claimed") {
            return yield* Effect.provideService(
              commitThenPublishDirect(transaction, publish, restore),
              TurnItemPositionStore.InCommitWorker,
              true,
            ).pipe(Effect.ensuring(releaseCommitSlot(inlineClaim.released)));
          }
          const deferred = yield* Deferred.make<A, E>();
          const cancelledSignal = yield* Deferred.make<void>();
          const services = yield* Effect.withFiber((fiber) =>
            Effect.succeed(
              Context.omit(
                sql.transactionService,
                Scope.Scope,
                Tracer.ParentSpan,
                Reactivity.Reactivity,
                TurnItemPositionStore.InCommitWorker,
              )(fiber.context) as Context.Context<unknown>,
            ),
          );
          const item: QueuedCommit = {
            // @effect-diagnostics-next-line unsafeEffectTypeAssertion:off - bodies capture every service by closure; the worker supplies the context.
            transaction: transaction as QueuedCommit["transaction"],
            publish: publish as QueuedCommit["publish"],
            deferred: deferred as QueuedCommit["deferred"],
            services,
            cancelledSignal,
            cancelled: false,
          };
          yield* Effect.sync(() => {
            pendingCommits.add(item);
            queuedCommitCount += 1;
          });
          const offered = yield* Queue.offer(commitQueue, item);
          if (!offered) {
            // The queue is shut down because the commit worker exited; fail fast with
            // the shutdown cause rather than awaiting a deferred nobody completes.
            pendingCommits.delete(item);
            queuedCommitCount -= 1;
            return yield* Effect.fail(commitWorkerShutdownCause);
          }
          // onExit marks the item cancelled and fires its interrupt signal; onInterrupt
          // does not run for an interrupt delivered inside the restored await.
          return yield* restore(Deferred.await(deferred)).pipe(
            Effect.onExit(() =>
              Effect.gen(function* () {
                item.cancelled = true;
                yield* Deferred.succeed(cancelledSignal, undefined);
              }),
            ),
          );
        }),
      );

    // A user can answer after terminal normalization reads the pending request.
    // Recheck inside the write transaction so stale cleanup cannot erase answers.
    const guardUserInputCancellations =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2DomainEvent>) {
        const staleRequests = new Set<RuntimeRequestId>();
        const staleNodes = new Set<NodeId>();
        for (const event of events) {
          if (
            event.type !== "runtime-request.updated" ||
            event.payload.kind !== "user_input" ||
            event.payload.status !== "cancelled"
          )
            continue;
          const current = yield* projectionStore.getRuntimeRequest(
            event.threadId,
            event.payload.id,
          );
          if (
            current?.status !== "pending" ||
            current.kind !== "user_input" ||
            current.providerTurnId !== event.payload.providerTurnId ||
            current.responseCapability.type === "message"
          ) {
            staleRequests.add(event.payload.id);
            staleNodes.add(event.payload.nodeId);
          }
        }
        return events.filter((event) => {
          switch (event.type) {
            case "runtime-request.updated":
              return event.payload.status !== "cancelled" || !staleRequests.has(event.payload.id);
            case "node.updated":
              return event.payload.status !== "cancelled" || !staleNodes.has(event.payload.id);
            case "turn-item.updated":
              return (
                event.payload.type !== "user_input_request" ||
                event.payload.status !== "cancelled" ||
                !staleRequests.has(event.payload.requestId)
              );
            default:
              return true;
          }
        });
      });

    const normalizeEvents = (events: ReadonlyArray<OrchestrationV2DomainEvent>) => {
      const runOrdinals = new Map(
        events.flatMap((event) =>
          event.type === "run.created" || event.type === "run.updated"
            ? [[event.payload.id, event.payload.ordinal] as const]
            : [],
        ),
      );
      return Effect.forEach(
        events,
        (event): Effect.Effect<OrchestrationV2DomainEvent, unknown> =>
          event.type === "turn-item.updated"
            ? turnItemPositions
                .normalize(
                  event.payload,
                  event.payload.runId === null ? undefined : runOrdinals.get(event.payload.runId),
                )
                .pipe(Effect.map((payload) => ({ ...event, payload })))
            : Effect.succeed(event),
        { concurrency: 1 },
      );
    };

    const toStoredEvents = (appended: ReadonlyArray<AppendedAgentEvent>) =>
      appended.map((entry) => entry.stored);

    const applyStoredEvents =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (appended: ReadonlyArray<AppendedAgentEvent>) {
        const storedEvents = appended.map((entry) => entry.stored);
        yield* Effect.forEach(
          appended,
          (entry) => projectionStore.applyWithEncodedPayload(entry.stored.event, entry.payloadJson),
          {
            concurrency: 1,
          },
        );
        const sequence = storedEvents.at(-1)?.sequence;
        if (sequence !== undefined) {
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            INSERT INTO orchestration_v2_projection_metadata (
              projection_name,
              schema_version,
              last_sequence,
              updated_at
            )
            VALUES (
              'thread-projections',
              ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
              ${sequence},
              ${now}
            )
            ON CONFLICT(projection_name)
            DO UPDATE SET
              schema_version = excluded.schema_version,
              last_sequence = excluded.last_sequence,
              updated_at = excluded.updated_at
          `;
        }
        // Read lineage here, on the connection this transaction holds; see makeRunOutcomeRecorder.
        return yield* runOutcomes.prepare(storedEvents);
      });

    // The enclosing write or commit span already traces this per-event projection merge.
    const updateDelegatedCompletionOnly = Effect.fnUntraced(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
      includesRun: (runId: RunId) => boolean,
    ) {
      return yield* Effect.forEach(events, (event) =>
        Effect.gen(function* () {
          if (event.type !== "run.updated" || !includesRun(event.payload.id)) return event;
          const { runs } = yield* projectionStore.getThreadRecords(event.threadId, ["runs"], {
            runIds: [event.payload.id],
          });
          const current = runs[0];
          return current === undefined
            ? event
            : {
                ...event,
                payload: { ...current, delegatedCompletion: event.payload.delegatedCompletion },
              };
        }),
      );
    });

    const writeEffect = Effect.fn("orchestrationV2.EventSink.write")(function* (
      input: Parameters<EventSinkV2Shape["writeWithEffects"]>[0],
    ) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": input.commandId ?? null,
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.thread_id": input.events[0]?.threadId ?? null,
      });

      const { committed } = yield* commitThenPublish(
        Effect.gen(function* () {
          // Check ownership in the same transaction that claims the native session.
          const imported = input.unlessNativeThreadOwned;
          if (imported?.nativeThreadRef != null) {
            const owners = yield* sql`
              SELECT provider_thread_id
              FROM orchestration_v2_projection_provider_threads
              WHERE driver = ${imported.driver}
                AND provider_instance_id = ${imported.providerInstanceId}
                AND thread_id IS NOT ${imported.appThreadId}
                AND json_extract(payload_json, '$.nativeThreadRef.nativeId') = ${imported.nativeThreadRef.nativeId}
              LIMIT 1
            `;
            if (owners.length > 0) return { committed: [], outcomes: [] };
          }
          // Checkpoint capture can finish after a cohort writer reads its parent run.
          // Merge in this transaction so the event log and projection keep that completion.
          const events = input.updateDelegatedCompletionOnly
            ? yield* updateDelegatedCompletionOnly(input.events, () => true)
            : input.events;
          const normalized = yield* normalizeEvents(
            input.guardPendingUserInputCancellations === true
              ? yield* guardUserInputCancellations(events)
              : events,
          );
          const committed = yield* eventStore.append({
            ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
            events: normalized,
          });
          const outcomes = yield* applyStoredEvents(committed);
          yield* effectOutbox.enqueue(input.effects);
          return { committed, outcomes };
        }).pipe(Effect.withTracerEnabled(false)),
        ({ committed, outcomes }) =>
          Effect.gen(function* () {
            if (input.effects.length > 0) {
              yield* effectOutbox.notifyAvailable(input.effects.length);
            }
            yield* publishStoredEvents(toStoredEvents(committed), outcomes);
          }),
      );
      return toStoredEvents(committed);
    });

    const writeIfRunCurrentEffect = Effect.fn("orchestrationV2.EventSink.writeIfRunCurrent")(
      function* (input: Parameters<EventSinkV2Shape["writeIfRunCurrent"]>[0]) {
        yield* Effect.annotateCurrentSpan({
          "orchestration_v2.command_id": input.commandId ?? null,
          "orchestration_v2.event_count": input.events.length,
          "orchestration_v2.run_id": input.runId,
          "orchestration_v2.thread_id": input.threadId,
        });

        return yield* commitThenPublish(
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly status: string;
              readonly active_attempt_id: string | null;
            }>`
            SELECT
              status,
              json_extract(payload_json, '$.activeAttemptId') AS active_attempt_id
            FROM orchestration_v2_projection_runs
            WHERE run_id = ${input.runId}
              AND thread_id = ${input.threadId}
            LIMIT 1
          `;
            const current = rows[0];
            if (
              current === undefined ||
              current.status !== input.expectedStatus ||
              current.active_attempt_id !== input.activeAttemptId
            ) {
              return {
                committed: false as const,
                storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
              };
            }

            const normalized = yield* normalizeEvents(
              input.guardPendingUserInputCancellations === true
                ? yield* guardUserInputCancellations(input.events)
                : input.events,
            );
            const storedEvents = yield* eventStore.append({
              ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
              events: normalized,
            });
            const outcomes = yield* applyStoredEvents(storedEvents);
            yield* effectOutbox.enqueue(input.effects ?? []);
            return {
              committed: true as const,
              storedEvents: toStoredEvents(storedEvents),
              outcomes,
            };
          }),
          (result) =>
            Effect.gen(function* () {
              if (!result.committed) return;
              if (input.effects !== undefined && input.effects.length > 0) {
                yield* effectOutbox.notifyAvailable(input.effects.length);
              }
              yield* publishStoredEvents(result.storedEvents, result.outcomes);
            }),
        );
      },
    );

    const writeIfProviderThreadOwnerEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfProviderThreadOwner",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfProviderThreadOwner"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": input.commandId ?? null,
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.provider_thread_id": input.providerThreadId,
        "orchestration_v2.run_id": input.runId,
        "orchestration_v2.active_attempt_id": input.activeAttemptId,
        "orchestration_v2.expected_last_run_ordinal": input.expectedLastRunOrdinal,
      });

      return yield* commitThenPublish(
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly active_attempt_id: string | null;
            readonly last_run_ordinal: number | null;
          }>`
            SELECT
              json_extract(r.payload_json, '$.activeAttemptId') AS active_attempt_id,
              p.last_run_ordinal
            FROM orchestration_v2_projection_provider_threads p
            JOIN orchestration_v2_projection_runs r
              ON r.run_id = ${input.runId}
             AND r.thread_id = p.thread_id
            WHERE p.provider_thread_id = ${input.providerThreadId}
            LIMIT 1
          `;
          const current = rows[0];
          if (
            current === undefined ||
            current.active_attempt_id !== input.activeAttemptId ||
            current.last_run_ordinal !== input.expectedLastRunOrdinal
          ) {
            return {
              committed: false as const,
              storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
            };
          }

          const normalized = yield* normalizeEvents(
            input.guardPendingUserInputCancellations === true
              ? yield* guardUserInputCancellations(input.events)
              : input.events,
          );
          const storedEvents = yield* eventStore.append({
            ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
            events: normalized,
          });
          const outcomes = yield* applyStoredEvents(storedEvents);
          return { committed: true as const, storedEvents: toStoredEvents(storedEvents), outcomes };
        }),
        (result) =>
          result.committed
            ? publishStoredEvents(result.storedEvents, result.outcomes)
            : Effect.void,
      );
    });

    const writeIfProviderThreadUnchangedEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfProviderThreadUnchanged",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfProviderThreadUnchanged"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.provider_thread_id": input.expected.id,
      });
      const expectedJson = yield* ProjectionStore.encodeProviderThreadPayload(input.expected);

      return yield* commitThenPublish(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly payload_json: string }>`
            SELECT payload_json
            FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${input.expected.id}
            LIMIT 1
          `;
          if (rows[0]?.payload_json !== expectedJson) {
            return {
              committed: false as const,
              storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
            };
          }

          const normalized = yield* normalizeEvents(input.events);
          const storedEvents = yield* eventStore.append({ events: normalized });
          const outcomes = yield* applyStoredEvents(storedEvents);
          return { committed: true as const, storedEvents: toStoredEvents(storedEvents), outcomes };
        }),
        (result) =>
          result.committed
            ? publishStoredEvents(result.storedEvents, result.outcomes)
            : Effect.void,
      );
    });

    const writeIfTurnItemUnfinishedEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfTurnItemUnfinished",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfTurnItemUnfinished"]>[0]) {
      return yield* commitThenPublish(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly status: string }>`
            SELECT status
            FROM orchestration_v2_projection_turn_items
            WHERE turn_item_id = ${input.turnItemId}
            LIMIT 1
          `;
          const status = rows[0]?.status;
          if (status !== "pending" && status !== "running" && status !== "waiting") {
            return { committed: false as const };
          }
          const normalized = yield* normalizeEvents(input.events);
          const storedEvents = yield* eventStore.append({ events: normalized });
          const outcomes = yield* applyStoredEvents(storedEvents);
          return { committed: true as const, storedEvents: toStoredEvents(storedEvents), outcomes };
        }),
        (result) =>
          result.committed
            ? publishStoredEvents(result.storedEvents, result.outcomes)
            : Effect.void,
      );
    });

    const existingCommandResult =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (commandId: CommandId) {
        const existing = yield* commandReceipts.getByCommandId(commandId);
        if (Option.isNone(existing)) {
          return yield* Effect.die(
            new Error(`Command receipt ${commandId} disappeared during its transaction.`),
          );
        }
        const storedEvents = yield* eventStore.readByCommandId({ commandId }).pipe(
          Stream.runCollect,
          Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
        );
        return { receipt: existing.value, storedEvents };
      });

    const commitCommandEffect = Effect.fn("orchestrationV2.EventSink.commitCommand")(function* (
      input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
    ) {
      const result = yield* commitThenPublish(
        Effect.gen(function* () {
          const reserved = yield* commandReceipts.insertIfAbsent({
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.acceptedAt,
            resultSequence: 0,
            status: "accepted",
            error: null,
          });
          if (!reserved) {
            const existing = yield* existingCommandResult(input.commandId);
            return { ...existing, committed: false as const, cancelledEffectIds: [] };
          }

          const runId = input.updateDelegatedCompletionOnlyRunId;
          const normalized = yield* normalizeEvents(
            runId === undefined
              ? input.events
              : yield* updateDelegatedCompletionOnly(input.events, (id) => id === runId),
          );
          const storedEvents = yield* eventStore.append({
            commandId: input.commandId,
            events: normalized,
          });
          // A Stop that changes nothing can still queue the stop of its delegated tasks.
          const sequence =
            storedEvents.at(-1)?.stored.sequence ??
            (input.effects.length === 0
              ? undefined
              : yield* eventStore.latestSequence({ threadId: input.threadId }));
          if (sequence === undefined) {
            return yield* Effect.die(
              new Error(`Command ${input.commandId} produced no orchestration events.`),
            );
          }
          const outcomes = yield* applyStoredEvents(storedEvents);
          yield* effectOutbox.enqueue(input.effects);
          const receipt: CommandReceiptStore.CommandReceiptV2 = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.acceptedAt,
            resultSequence: sequence,
            status: "accepted",
            error: null,
          };
          yield* commandReceipts.upsert(receipt);
          const cancelledEffectIds =
            input.cancelUnsettledEffects === undefined
              ? []
              : yield* effectOutbox.cancelUnsettled({
                  threadId: input.threadId,
                  ...input.cancelUnsettledEffects,
                });
          return {
            receipt,
            storedEvents: toStoredEvents(storedEvents),
            outcomes,
            committed: true as const,
            cancelledEffectIds,
          };
        }),
        (result) =>
          Effect.gen(function* () {
            yield* effectOutbox.signalCancellations(result.cancelledEffectIds);
            if (result.committed && input.effects.length > 0) {
              yield* effectOutbox.notifyAvailable(input.effects.length);
            }
            if (result.committed) yield* publishStoredEvents(result.storedEvents, result.outcomes);
          }),
      );
      return {
        receipt: result.receipt,
        storedEvents: result.storedEvents,
        committed: result.committed,
        cancelledEffectCount: result.cancelledEffectIds.length,
      };
    });

    const commitRejectedCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const sequence = yield* eventStore.latestSequence({ threadId: input.threadId });
          const receipt: CommandReceiptStore.CommandReceiptV2 = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: sequence,
            status: "rejected",
            error: input.error,
          };
          const inserted = yield* commandReceipts.insertIfAbsent(receipt);
          if (inserted) {
            return receipt;
          }
          const existing = yield* commandReceipts.getByCommandId(input.commandId);
          return Option.getOrElse(existing, () => receipt);
        }),
      );
    });

    const existingProjectReceipt = (commandId: CommandId) =>
      commandReceipts.getProjectByCommandId(commandId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(`Command ${commandId} was already used by a thread command.` as const),
            onSome: Effect.succeed,
          }),
        ),
      );

    const commitProjectCommandEffect = Effect.fn("orchestrationV2.EventSink.commitProjectCommand")(
      function* (input: Parameters<EventSinkV2Shape["commitProjectCommand"]>[0]) {
        const result = yield* commitThenPublish(
          Effect.gen(function* () {
            const reserved: CommandReceiptStore.ProjectCommandReceiptV2 = {
              commandId: input.commandId,
              projectId: input.projectId,
              commandType: input.commandType,
              acceptedAt: input.acceptedAt,
              resultSequence: 0,
              status: "accepted",
              error: null,
            };
            if (!(yield* commandReceipts.insertIfAbsent(reserved))) {
              return { receipt: yield* existingProjectReceipt(input.commandId), event: undefined };
            }
            const event = yield* eventStore.appendProjectEvent(input.event);
            yield* projectStore.apply(event);
            const receipt = { ...reserved, resultSequence: event.sequence };
            yield* commandReceipts.upsert(receipt);
            return { receipt, event };
          }),
          (result) =>
            result.event === undefined ? Effect.void : eventStore.publishCommitted([result.event]),
        );
        return { receipt: result.receipt, committed: result.event !== undefined };
      },
    );

    const commitRejectedProjectCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedProjectCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedProjectCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const receipt: CommandReceiptStore.ProjectCommandReceiptV2 = {
            commandId: input.commandId,
            projectId: input.projectId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: yield* eventStore.latestApplicationSequence,
            status: "rejected",
            error: input.error,
          };
          return (yield* commandReceipts.insertIfAbsent(receipt))
            ? receipt
            : yield* existingProjectReceipt(input.commandId);
        }),
      );
    });

    const catchUp = (input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
      readonly threadId?: ThreadId;
      readonly eventType?: OrchestrationV2DomainEvent["type"];
    }): Stream.Stream<OrchestrationV2StoredEvent, unknown> => {
      const pageSize = 256;
      const loop = (afterSequence: number): Stream.Stream<OrchestrationV2StoredEvent, unknown> =>
        Stream.unwrap(
          eventStore
            .read({
              afterSequence,
              throughSequence: input.throughSequence,
              ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
              ...(input.eventType === undefined ? {} : { eventType: input.eventType }),
              limit: pageSize,
            })
            .pipe(
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
              Effect.map((events) => {
                if (events.length === 0) {
                  return Stream.empty;
                }
                const current = Stream.fromIterable(events);
                const last = events.at(-1)?.sequence ?? input.throughSequence;
                return events.length < pageSize || last >= input.throughSequence
                  ? current
                  : Stream.concat(current, loop(last));
              }),
            ),
        );
      return loop(input.afterSequence);
    };

    const stream = (input?: Parameters<EventSinkV2Shape["stream"]>[0]) => {
      const afterSequence = input?.afterSequence ?? 0;
      const matches = (stored: OrchestrationV2StoredEvent) =>
        (input?.threadId === undefined || stored.event.threadId === input.threadId) &&
        (input?.eventType === undefined || stored.event.type === input.eventType);
      const replay = (throughSequence: number) =>
        catchUp({
          afterSequence,
          throughSequence,
          ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
          ...(input?.eventType === undefined ? {} : { eventType: input.eventType }),
        }).pipe(Stream.filter(matches));
      return Stream.unwrap(
        Effect.gen(function* () {
          let pubsub = liveEvents;
          if (input?.threadId !== undefined) {
            pubsub = yield* threadLiveEvents(input.threadId);
          } else if (input?.eventType !== undefined) {
            const existing = liveEventsByType.get(input.eventType);
            if (existing !== undefined) {
              pubsub = existing;
            } else {
              const created = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
              pubsub = liveEventsByType.get(input.eventType) ?? created;
              liveEventsByType.set(input.eventType, pubsub);
            }
          }
          if (input?.bounded === true) {
            return replayAndBufferProjectedLiveEvents({
              subscribe: PubSub.subscribe(pubsub),
              latestSequence: eventStore.latestSequence(),
              afterSequence,
              filter: matches,
              replay,
              project: projectStoredEventForWire,
            });
          }
          const subscription = yield* PubSub.subscribe(pubsub);
          const highWater = yield* eventStore.latestSequence();
          const live = Stream.fromSubscription(subscription).pipe(
            Stream.filter((stored) => stored.sequence > Math.max(highWater, afterSequence)),
            Stream.filter(matches),
          );
          return Stream.concat(replay(highWater), live);
        }),
      );
    };

    return EventSinkV2.of({
      write: (input) =>
        writeEffect({ ...input, effects: [] }).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeWithEffects: (input) =>
        writeEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfRunCurrent: (input) =>
        writeIfRunCurrentEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfProviderThreadOwner: (input) =>
        writeIfProviderThreadOwnerEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfTurnItemUnfinished: (input) =>
        writeIfTurnItemUnfinishedEffect(input).pipe(
          Effect.mapError(
            (cause) => new EventSinkWriteError({ eventCount: input.events.length, cause }),
          ),
        ),
      writeIfProviderThreadUnchanged: (input) =>
        writeIfProviderThreadUnchangedEffect(input).pipe(
          Effect.mapError(
            (cause) => new EventSinkWriteError({ eventCount: input.events.length, cause }),
          ),
        ),
      commitCommand: (input) =>
        commitCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                commandId: input.commandId,
                eventCount: input.events.length,
                cause,
              }),
          ),
        ),
      commitRejectedCommand: (input) =>
        commitRejectedCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                commandId: input.commandId,
                eventCount: 0,
                cause,
              }),
          ),
        ),
      commitProjectCommand: (input) =>
        commitProjectCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({ commandId: input.commandId, eventCount: 1, cause }),
          ),
        ),
      commitRejectedProjectCommand: (input) =>
        commitRejectedProjectCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({ commandId: input.commandId, eventCount: 0, cause }),
          ),
        ),
      stream: (input) =>
        stream(input).pipe(
          Stream.mapError(
            (cause) =>
              new EventSinkStreamError({
                ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
                ...(input?.afterSequence === undefined
                  ? {}
                  : { afterSequence: input.afterSequence }),
                cause,
              }),
          ),
        ),
      latestSequence: (input) =>
        eventStore.latestSequence(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkStreamError({
                ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
                cause,
              }),
          ),
        ),
      readByCommandId: (input) =>
        eventStore.readByCommandId(input).pipe(
          Stream.mapError(
            (cause) =>
              new EventSinkStreamError({
                cause,
              }),
          ),
        ),
    } satisfies EventSinkV2Shape);
  }),
);

/** Share the worker's outbox instance: enqueue wakeups are in-memory. */
export const layerFromStores = layerBase;

export const layer: Layer.Layer<
  EventSinkV2,
  never,
  EventStore.EventStoreV2 | ProjectionStore.ProjectionStoreV2 | SqlClient.SqlClient
> = layerBase.pipe(
  Layer.provide(
    Layer.mergeAll(
      CommandReceiptStore.layer,
      EffectOutbox.layer,
      ProjectStore.layer,
      TurnItemPositionStore.layer,
    ),
  ),
);
