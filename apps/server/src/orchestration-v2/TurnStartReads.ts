import {
  isCompactionCommandMessage,
  parseGoalCommand,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type ProviderThreadId,
  type ThreadId,
} from "@houston-app/contracts";

/** Subagent statuses a turn can route; the SQL and `canRouteRelatedSubagent` share this list. */
export const ROUTABLE_SUBAGENT_STATUSES = ["completed"] as const satisfies ReadonlyArray<
  OrchestrationV2Subagent["status"]
>;

const routableSubagentStatuses: ReadonlySet<OrchestrationV2Subagent["status"]> = new Set(
  ROUTABLE_SUBAGENT_STATUSES,
);

export function isRoutableSubagent(subagent: Pick<OrchestrationV2Subagent, "status">): boolean {
  return routableSubagentStatuses.has(subagent.status);
}

/** Transfer types a turn start reads: fork (inheritance and native fork) and the legacy subagent-result marker. */
export const TURN_START_CONTEXT_TRANSFER_TYPES = [
  "fork",
  "subagent_result",
] as const satisfies ReadonlyArray<OrchestrationV2ContextTransfer["type"]>;

const turnStartContextTransferTypes: ReadonlySet<OrchestrationV2ContextTransfer["type"]> = new Set(
  TURN_START_CONTEXT_TRANSFER_TYPES,
);

export function isTurnStartContextTransfer(
  transfer: Pick<OrchestrationV2ContextTransfer, "targetThreadId" | "type">,
  threadId: ThreadId,
): boolean {
  return transfer.targetThreadId === threadId && turnStartContextTransferTypes.has(transfer.type);
}

/**
 * A fork inherits its source's history before it has messages of its own,
 * unless a portable handoff's budget left none of that history to deliver.
 * `contextTransfers` is read first-match, in rowid order.
 */
export const inheritsForkConversation = ({
  thread,
  contextTransfers,
  contextHandoffs,
}: Pick<OrchestrationV2ThreadProjection, "thread" | "contextTransfers" | "contextHandoffs">) => {
  if (thread.forkedFrom?.type !== "run") return false;
  const resolution = contextTransfers.find(
    (transfer) => transfer.type === "fork" && transfer.targetThreadId === thread.id,
  )?.resolution;
  return (
    resolution?.strategy !== "portable_context" ||
    contextHandoffs.some(
      (handoff) =>
        handoff.id === resolution.contextHandoffId && (handoff.history?.messages.length ?? 0) > 0,
    )
  );
};

/** Side chat context is prepended to the provider prompt, never replayed as budgeted history. */
export function isSideChatContextHandoff(handoff: OrchestrationV2ContextHandoff): boolean {
  return handoff.strategy === "manual_context" && handoff.transferId != null;
}

type HandoffThread = Pick<OrchestrationV2ThreadProjection["thread"], "lineage">;
type HandoffRun = Pick<OrchestrationV2Run, "id" | "providerThreadId">;

export function isSideChatHandoff({
  handoff,
  thread,
}: {
  handoff: OrchestrationV2ContextHandoff;
  thread: HandoffThread;
}): boolean {
  return thread.lineage.sideChat === true && isSideChatContextHandoff(handoff);
}

/** A ready handoff this run should deliver, directly or from a settled source run. */
export function isPendingForRun({
  handoff,
  run,
  runs,
  messages,
  anyProviderThread = false,
}: {
  handoff: OrchestrationV2ContextHandoff;
  run: HandoffRun;
  runs: ReadonlyArray<OrchestrationV2Run>;
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  anyProviderThread?: boolean;
}): boolean {
  return (
    handoff.status === "ready" &&
    (handoff.targetRunId === run.id ||
      ((anyProviderThread || handoff.toProviderThreadId === run.providerThreadId) &&
        runs.some(
          (source) =>
            source.id === handoff.targetRunId &&
            (source.status === "failed" ||
              source.status === "interrupted" ||
              source.status === "cancelled" ||
              (source.status === "completed" &&
                handoff.delivery === undefined &&
                // Compaction and /goal turns defer history to the next turn.
                messages.some(
                  (message) =>
                    message.id === source.userMessageId &&
                    (isCompactionCommandMessage(message) || parseGoalCommand(message) !== null),
                ))),
        )))
  );
}

export function subagentResultTransferIdsOf(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): ReadonlySet<OrchestrationV2ContextTransfer["id"]> {
  return new Set(
    transfers
      .filter((transfer) => transfer.type === "subagent_result")
      .map((transfer) => transfer.id),
  );
}

export function handoffsToDeliver({
  handoffs,
  subagentResultTransferIds,
  run,
  runs,
  messages,
  thread,
}: {
  handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  subagentResultTransferIds: ReadonlySet<OrchestrationV2ContextTransfer["id"]>;
  run: HandoffRun;
  runs: ReadonlyArray<OrchestrationV2Run>;
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  thread: HandoffThread;
}): ReadonlyArray<OrchestrationV2ContextHandoff> {
  return handoffs.filter(
    (handoff) =>
      !isSideChatHandoff({ handoff, thread }) &&
      (handoff.transferId == null || !subagentResultTransferIds.has(handoff.transferId)) &&
      isPendingForRun({ handoff, run, runs, messages }),
  );
}

/** The side chat handoff carried forward until a provider turn accepts it. */
export function sideChatHandoffFor({
  handoffs,
  run,
  runs,
  messages,
  thread,
}: {
  handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  run: HandoffRun;
  runs: ReadonlyArray<OrchestrationV2Run>;
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  thread: HandoffThread;
}): OrchestrationV2ContextHandoff | undefined {
  return handoffs.find(
    (handoff) =>
      isSideChatHandoff({ handoff, thread }) &&
      handoff.delivery === undefined &&
      isPendingForRun({ handoff, run, runs, messages, anyProviderThread: true }),
  );
}

/** The pending native fork of this run, if the thread was forked from it. */
export function nativeForkTransferFor({
  transfers,
  threadId,
  runId,
}: {
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>;
  threadId: ThreadId;
  runId: OrchestrationV2Run["id"];
}): OrchestrationV2ContextTransfer | undefined {
  return transfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === threadId &&
      transfer.targetRunId === runId &&
      transfer.status === "pending" &&
      transfer.resolution === null,
  );
}

/** Handoffs this provider thread already delivered, so their items are not re-injected. */
export function settledHandoffsFor({
  handoffs,
  providerThreadId,
  nativeThreadId,
}: {
  handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  providerThreadId: ProviderThreadId;
  nativeThreadId: string | null | undefined;
}): ReadonlyArray<OrchestrationV2ContextHandoff> {
  return handoffs.filter(
    (handoff) =>
      handoff.toProviderThreadId === providerThreadId &&
      handoff.delivery?.nativeThreadId === nativeThreadId &&
      handoff.delivery?.status !== "pending",
  );
}

export function deliveredItemIdsOf(
  settledHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>,
): ReadonlySet<string> {
  return new Set(settledHandoffs.flatMap((handoff) => handoff.delivery?.itemIds ?? []));
}

export function coveredItemIdsOf(
  settledHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>,
): ReadonlySet<string> {
  return new Set([
    ...deliveredItemIdsOf(settledHandoffs),
    ...settledHandoffs.flatMap((handoff) => handoff.delivery?.omittedItemIds ?? []),
  ]);
}

/** A delivery of unknown outcome on this native thread: a resume would duplicate history. */
export function uncertainDeliveryFor({
  handoffs,
  providerThreadId,
  nativeThreadId,
}: {
  handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  providerThreadId: ProviderThreadId;
  nativeThreadId: string | null | undefined;
}): boolean {
  return handoffs.some(
    (handoff) =>
      handoff.toProviderThreadId === providerThreadId &&
      handoff.delivery?.nativeThreadId === nativeThreadId &&
      handoff.delivery?.status === "pending",
  );
}

export function relatedThreadIdsOf(
  routableSubagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<ThreadId> {
  return routableSubagents.flatMap((subagent) =>
    subagent.childThreadId === null ? [] : [subagent.childThreadId],
  );
}

export function relatedProviderThreadIdsOf(
  routableSubagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<ProviderThreadId> {
  return routableSubagents.flatMap((subagent) =>
    subagent.providerThreadId === null ? [] : [subagent.providerThreadId],
  );
}

/** Root provider threads with a native conversation; account commands target the last one used. */
export function nativeRootThreadsOf(
  providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>,
): ReadonlyMap<ProviderThreadId, OrchestrationV2ProviderThread> {
  return new Map(
    providerThreads
      .filter((thread) => thread.ownerNodeId === null && thread.nativeThreadRef !== null)
      .map((thread) => [thread.id, thread]),
  );
}

/** The latest earlier run on one of the native threads. */
export function previousNativeRunFor({
  runs,
  run,
  nativeThreads,
}: {
  runs: ReadonlyArray<OrchestrationV2Run>;
  run: Pick<OrchestrationV2Run, "ordinal">;
  nativeThreads: ReadonlyMap<ProviderThreadId, unknown>;
}): OrchestrationV2Run | undefined {
  return runs.reduce<OrchestrationV2Run | undefined>(
    (previous, candidate) =>
      candidate.ordinal < run.ordinal &&
      candidate.providerThreadId !== null &&
      nativeThreads.has(candidate.providerThreadId) &&
      (previous === undefined || candidate.ordinal > previous.ordinal)
        ? candidate
        : previous,
    undefined,
  );
}

export function hasEarlierRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: Pick<OrchestrationV2Run, "ordinal">,
): boolean {
  return runs.some((previous) => previous.ordinal < run.ordinal);
}

/** The latest earlier run that started on this provider thread. */
export function previousStartedRunOn({
  runs,
  run,
  providerThreadId,
}: {
  runs: ReadonlyArray<OrchestrationV2Run>;
  run: Pick<OrchestrationV2Run, "ordinal">;
  providerThreadId: ProviderThreadId;
}): OrchestrationV2Run | undefined {
  return runs.findLast(
    (source) =>
      source.ordinal < run.ordinal &&
      source.startedAt !== null &&
      source.providerThreadId === providerThreadId,
  );
}

/** Earlier failed or interrupted runs on this provider thread that never reached the provider. */
export function missedRunsFor({
  runs,
  run,
  providerThreadId,
  providerTurns,
}: {
  runs: ReadonlyArray<OrchestrationV2Run>;
  run: Pick<OrchestrationV2Run, "ordinal">;
  providerThreadId: ProviderThreadId;
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>;
}): ReadonlyArray<OrchestrationV2Run> {
  const deliveredAttemptIds = new Set(providerTurns.map((turn) => turn.runAttemptId));
  return runs.filter(
    (source) =>
      source.ordinal < run.ordinal &&
      source.providerThreadId === providerThreadId &&
      (source.status === "failed" || source.status === "interrupted") &&
      !deliveredAttemptIds.has(source.activeAttemptId),
  );
}

/** Attempts on this provider thread the provider accepted, split by the native thread they reached. */
export function acceptedInputFor({
  attempts,
  providerTurns,
  providerThreadId,
  nativeThreadId,
}: {
  attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId">>;
  providerThreadId: ProviderThreadId;
  nativeThreadId: string | null | undefined;
}) {
  const deliveredAttemptIds = new Set(providerTurns.map((turn) => turn.runAttemptId));
  const accepted = attempts.filter(
    (source) => source.providerThreadId === providerThreadId && deliveredAttemptIds.has(source.id),
  );
  return {
    nativeInputRunIds: new Set(
      accepted
        .filter(
          (source) =>
            source.nativeThreadId !== undefined && source.nativeThreadId === nativeThreadId,
        )
        .map((source) => source.runId),
    ),
    legacyInputRunIds: new Set(
      accepted
        .filter((source) => source.nativeThreadId === undefined)
        .map((source) => source.runId),
    ),
    recordsNativeThreads: accepted.some((source) => source.nativeThreadId !== undefined),
  };
}

export function lastTurnOrdinalOn(
  providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  providerThreadId: ProviderThreadId,
): number {
  return Math.max(
    0,
    ...providerTurns
      .filter((turn) => turn.providerThreadId === providerThreadId)
      .map((turn) => turn.ordinal),
  );
}

/** Turns stored as running on a provider thread whose run ended without completing. */
export function selectAbandonedTurns(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">;
  readonly providerThreadId: ProviderThreadId;
  readonly beforeRunOrdinal: number;
}) {
  const { runs, attempts, providerTurns } = input.projection;
  const endedRuns = new Map(
    runs
      .filter(
        (run) =>
          run.ordinal < input.beforeRunOrdinal &&
          (run.status === "failed" ||
            run.status === "interrupted" ||
            run.status === "cancelled" ||
            run.status === "rolled_back"),
      )
      .map((run) => [run.id, run] as const),
  );
  return providerTurns.flatMap((turn) => {
    if (turn.providerThreadId !== input.providerThreadId || turn.status !== "running") return [];
    const attempt = attempts.find((candidate) => candidate.id === turn.runAttemptId);
    const run = attempt === undefined ? undefined : endedRuns.get(attempt.runId);
    if (attempt === undefined || run === undefined || turn.nodeId !== attempt.rootNodeId) return [];
    return [{ turn, run }];
  });
}
