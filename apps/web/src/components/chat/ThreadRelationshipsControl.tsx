import { useAtomValue } from "@effect/atom-react";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadHoverCardPopup } from "../ThreadHoverCard";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useT } from "~/i18n/useT";
import { SectionHeaderStatus } from "../ui/collapsible-section-header";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
} from "@houston-app/client-runtime/state/subagentRuntime";
import { formatSubagentDisplayTitle } from "@houston-app/client-runtime/state/subagent-display";
import { deriveProviderSubagentStatus } from "@houston-app/client-runtime/state/thread-execution";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isParentThreadRelationship,
  threadRelationshipRowStatus,
  orderWebThreadLineageRows,
  resolveMergeBackTargetThreadId,
  type ThreadRelationshipEdge,
  type ThreadRelationshipWalkRow,
} from "@houston-app/client-runtime/state/thread-relationships";
import {
  canDetachThreadProviderSession,
  resolveLatestMergeBackRun,
} from "@houston-app/client-runtime/state/thread-workflows";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  NodeId,
  type EnvironmentId,
  type OrchestrationV2DelegatedFrom,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ProviderDriverKind,
  type ServerProvider,
  type ThreadId,
} from "@houston-app/contracts";
import { deriveSubagentElapsedMs } from "@houston-app/shared/orchestrationTiming";
import { groupBy } from "effect/Array";
import * as DateTime from "effect/DateTime";
import {
  ArrowLeftRightIcon,
  BotIcon,
  ChevronDownIcon,
  CornerUpLeftIcon,
  GitForkIcon,
  HistoryIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SquareIcon,
  UnplugIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { useThreadOpen } from "../../threads/threadOpenContext";
import {
  useProjects,
  useQuietThreadShell,
  useThreadProjection,
  useThreadRelationshipShells,
} from "../../state/entities";
import { useEnvironment, useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { threadEnvironment } from "../../state/threads";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";
import { AgentElapsed } from "./AgentElapsed";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { ThreadLineageWorkflowRow } from "./ThreadLineageWorkflowRow";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { openSideChatTab } from "../../lib/sideChatPane";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { cn } from "~/lib/utils";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";

const THREAD_LINEAGE_INITIAL_COUNT = 6;
const THREAD_LINEAGE_PAGE_COUNT = 12;

function resolveThreadLineageWindow<Row>(
  rows: ReadonlyArray<Row>,
  visibleCount: number,
): { readonly visibleRows: ReadonlyArray<Row>; readonly hiddenCount: number } {
  const visibleRows = rows.slice(0, visibleCount);
  return { visibleRows, hiddenCount: rows.length - visibleRows.length };
}

function ThreadLineageRowList(props: {
  readonly hiddenCount: number;
  readonly onShowMore: () => void;
  readonly children: ReactNode;
}) {
  const t = useT();
  return (
    <>
      {/* ScrollArea's max-height viewport measures badly inside this scrolling panel. */}
      <ul
        aria-label={t("Related threads")}
        className="m-0 max-h-[13.5rem] list-none overflow-y-auto overscroll-contain p-0 has-data-workflow-expanded:max-h-[min(28rem,55dvh)]"
      >
        {props.children}
      </ul>
      {props.hiddenCount > 0 ? (
        <button
          type="button"
          onClick={props.onShowMore}
          className={`flex min-h-7 w-full cursor-pointer items-center rounded-lg ${THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS} text-sm font-medium text-muted-foreground/70 hover:bg-[var(--hover)] hover:text-foreground/80`}
        >
          <PlusIcon aria-hidden className="size-4 shrink-0" />
          {t("Show {count} more", {
            count: Math.min(props.hiddenCount, THREAD_LINEAGE_PAGE_COUNT),
          })}
        </button>
      ) : null}
    </>
  );
}

type RemoteSubagent = OrchestrationV2Subagent & {
  readonly remoteChild: OrchestrationV2RemoteTaskChild;
};

/** A task delegated to a linked environment has no thread here, so it gets its own row kind. */
type LineageRow = ThreadRelationshipWalkRow | { readonly remote: RemoteSubagent };

const lineageRowStatus = (row: LineageRow) =>
  "remote" in row ? row.remote.status : row.edge.status;

const isFinishedAgentStatus = (status: string | null | undefined) =>
  ["completed", "failed", "error", "cancelled", "interrupted", "idle"].includes(status ?? "");

function remoteSubagentRank(status: string): number {
  if (isFinishedAgentStatus(status)) return 0;
  return status === "running" ? 2 : 1;
}

/** Each follow-up sent to a linked thread is its own task, but the thread gets one row. */
function latestRemoteSubagentPerThread(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): ReadonlyArray<RemoteSubagent> {
  const byThread = new Map<string, RemoteSubagent>();
  for (const agent of subagents) {
    if (agent.remoteChild === undefined) continue;
    const remote = agent as RemoteSubagent;
    const key = scopedThreadKey(
      scopeThreadRef(remote.remoteChild.environmentId, remote.remoteChild.threadId),
    );
    const current = byThread.get(key);
    if (current === undefined || isPreferredRemoteSubagent(remote, current)) {
      byThread.set(key, remote);
    }
  }
  return [...byThread.values()];
}

/** A live task beats a finished one; among equals the later start shows the thread's state. */
function isPreferredRemoteSubagent(candidate: RemoteSubagent, current: RemoteSubagent): boolean {
  const rankDiff = remoteSubagentRank(candidate.status) - remoteSubagentRank(current.status);
  return rankDiff !== 0 ? rankDiff > 0 : remoteStartedAtMs(candidate) >= remoteStartedAtMs(current);
}

function remoteStartedAtMs(agent: RemoteSubagent): number {
  return agent.startedAt === null ? 0 : DateTime.toEpochMillis(agent.startedAt);
}

function ThreadLineageGroup<Row extends LineageRow>(props: {
  readonly label: string | null;
  readonly rows: ReadonlyArray<Row>;
  readonly expanded: boolean;
  readonly children: (rows: ReadonlyArray<Row>) => ReactNode;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(props.expanded);
  const [visibleCount, setVisibleCount] = useState(THREAD_LINEAGE_INITIAL_COUNT);
  const { visibleRows, hiddenCount } = resolveThreadLineageWindow(props.rows, visibleCount);
  const failedCount = props.rows.filter((row) => {
    const status = lineageRowStatus(row);
    return status === "failed" || status === "error";
  }).length;
  if (props.rows.length === 0) return null;
  return (
    <div>
      {props.label ? (
        <ThreadDetailsControl aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <HistoryIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
            {t(props.label)}
          </span>
          {failedCount > 0 ? (
            <SectionHeaderStatus>{t("{count} failed", { count: failedCount })}</SectionHeaderStatus>
          ) : null}
          {expanded ? null : (
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
              {props.rows.length}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              THREAD_DETAILS_PANEL_CHEVRON_CLASS,
              "transition-transform",
              !expanded && "-rotate-90",
            )}
          />
        </ThreadDetailsControl>
      ) : null}
      {expanded ? (
        <ThreadLineageRowList
          hiddenCount={hiddenCount}
          onShowMore={() => setVisibleCount((count) => count + THREAD_LINEAGE_PAGE_COUNT)}
        >
          {props.children(visibleRows)}
        </ThreadLineageRowList>
      ) : null}
    </div>
  );
}

const RELATIONSHIP_ICONS: Record<string, LucideIcon> = {
  Subagent: BotIcon,
  "Parent agent": CornerUpLeftIcon,
  Fork: GitForkIcon,
  "Parent thread": CornerUpLeftIcon,
  "Context transfer": ArrowLeftRightIcon,
  "Side chat": MessageSquareIcon,
  "Delegated from": CornerUpLeftIcon,
};

/** The provider that runs a lineage row's agent, shown in place of the generic glyph. */
type RelationshipProvider = {
  readonly driver: ProviderDriverKind;
  readonly provider: ServerProvider | undefined;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
};

/**
 * The leading glyph of a lineage row, matching the other rows of the details card. A subagent
 * shows its provider's logo when the provider is known, and the generic glyph otherwise.
 */
function RelationshipGlyph(props: {
  readonly relationship: string;
  readonly provider?: RelationshipProvider | undefined;
}) {
  if (props.relationship === "Subagent" && props.provider !== undefined) {
    const { driver, provider, entries } = props.provider;
    const entry = entries.find((candidate) => candidate.instanceId === provider?.instanceId);
    return (
      <ProviderInstanceIcon
        driverKind={driver}
        displayName={entry?.displayName ?? provider?.displayName ?? driver}
        accentColor={entry?.accentColor}
        acpRegistryAgentId={entry?.acpRegistryAgentId}
        acpRegistryIconUrl={entry?.acpRegistryIconUrl ?? provider?.iconUrl}
        showBadge={entry !== undefined && shouldShowInstanceBadge(entry, entries)}
        size="compact"
        iconClassName={THREAD_DETAILS_PANEL_ICON_CLASS}
        className="z-auto"
      />
    );
  }
  const Icon = RELATIONSHIP_ICONS[props.relationship] ?? BotIcon;
  return <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />;
}

function relationshipLabel(edge: ThreadRelationshipEdge, currentThreadId: ThreadId) {
  if (edge.kind === "transfer") return "Context transfer";
  if (edge.kind === "subagent") {
    return edge.sourceThreadId === currentThreadId ? "Subagent" : "Parent agent";
  }
  return edge.sourceThreadId === currentThreadId ? "Fork" : "Parent thread";
}

function relationshipThreadTitle(input: {
  readonly title: string;
  readonly isSubagent: boolean;
}): string {
  if (!input.isSubagent) return input.title;
  return formatSubagentDisplayTitle(input.title);
}

/** The full title, since the row truncates it, with what a click does. */
function LineageTooltipContent(props: { readonly title: string; readonly hint: string }) {
  return (
    <>
      <span className="block font-medium">{props.title}</span>
      <span className="block text-muted-foreground">{props.hint}</span>
    </>
  );
}

function currentSubagent<Agent extends RuntimeSubagent>(
  agent: Agent | undefined,
  childThread: OrchestrationV2ThreadShell | null | undefined,
): Agent | undefined {
  if (!agent || !childThread || isOrchestrationV2WorkActive(agent.status)) return agent;
  const liveStatus =
    childThread.activityRunStatus ?? (childThread.status === "queued" ? "queued" : null);
  const newerRun =
    childThread.latestRunRequestedAt &&
    DateTime.toEpochMillis(childThread.latestRunRequestedAt) >
      Date.parse(agent.completedAt ?? agent.startedAt ?? agent.updatedAt);
  if (!liveStatus && !newerRun) return agent;
  const status = liveStatus ?? childThread.status;
  const startedAt = liveStatus ? childThread.activityRunStartedAt : childThread.latestRunStartedAt;
  const completedAt = liveStatus ? null : childThread.latestRunCompletedAt;
  return {
    ...agent,
    status:
      status === "preparing" || status === "starting" || status === "queued"
        ? "pending"
        : status === "rolled_back"
          ? "interrupted"
          : status,
    startedAt: startedAt ? DateTime.formatIso(startedAt) : null,
    completedAt: completedAt ? DateTime.formatIso(completedAt) : null,
    progress: null,
    result: null,
    error: null,
  };
}

/**
 * A task delegated to a linked environment. It has no thread here, so it opens
 * the thread there, when this client is connected to that environment.
 */
function RemoteSubagentRow(props: {
  readonly agent: RemoteSubagent;
  readonly provider: ServerProvider | undefined;
}) {
  const t = useT();
  const openThread = useThreadOpen();
  const environment = useEnvironment(props.agent.remoteChild.environmentId);
  const { remoteChild } = props.agent;
  const status = props.agent.status;
  const failed = status === "failed";
  const title = relationshipThreadTitle({
    title: props.agent.title ?? "Subagent",
    isSubagent: true,
  });
  return (
    <li className="group relative flex min-h-7 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              aria-disabled={environment === null || undefined}
              onClick={() => {
                if (environment === null) return;
                openThread(scopeThreadRef(remoteChild.environmentId, remoteChild.threadId));
              }}
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <RelationshipGlyph
              relationship="Subagent"
              provider={
                (props.agent.driver ?? props.provider?.driver) === undefined
                  ? undefined
                  : {
                      driver: (props.agent.driver ?? props.provider?.driver) as ProviderDriverKind,
                      provider: props.provider,
                      entries: [],
                    }
              }
            />
            <span className="shrink-0 truncate">Subagent</span>
            <span className="min-w-0 truncate text-muted-foreground">{title}</span>
          </span>
          <span
            className={`shrink-0 text-2xs ${failed ? "text-destructive" : "text-muted-foreground"}`}
          >
            on {remoteChild.label} · {threadRelationshipStatusLabel(status)}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          <LineageTooltipContent
            title={title}
            hint={
              environment === null
                ? t("Runs on {environment}. Connect to it to open the thread there.", {
                    environment: remoteChild.label,
                  })
                : t("Open on {environment}", { environment: remoteChild.label })
            }
          />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/**
 * The thread on a linked environment whose agent delegated this one. It opens
 * there when this client is connected to that environment.
 */
function DelegatedFromRow(props: {
  readonly delegatedFrom: OrchestrationV2DelegatedFrom;
  readonly fallbackLabel: string | undefined;
}) {
  const t = useT();
  const openThread = useThreadOpen();
  const { delegatedFrom } = props;
  const environment = useEnvironment(delegatedFrom.environmentId);
  const parentRef = scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const parent = useQuietThreadShell(parentRef);
  const label = environment?.label ?? props.fallbackLabel;
  const title = parent?.title ?? delegatedFrom.title;
  return (
    <li className="group relative flex min-h-7 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              aria-disabled={environment === null || undefined}
              onClick={() => {
                if (environment === null) return;
                openThread(parentRef);
              }}
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <RelationshipGlyph relationship="Delegated from" />
            <span className="shrink-0 truncate">{t("Delegated from")}</span>
            <span className="min-w-0 truncate text-muted-foreground">{title}</span>
          </span>
          {label ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {t("on {environment}", { environment: label })}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="left">
          <LineageTooltipContent
            title={title}
            hint={
              environment === null
                ? t("Delegated from {environment}. Connect to it to open the parent thread.", {
                    environment: label ?? t("a linked environment"),
                  })
                : t("Open parent agent")
            }
          />
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

export function ThreadRelationshipsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly showLineage: boolean;
  readonly showSideChats: boolean;
}) {
  const t = useT();
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const projection = useThreadProjection(ref)?.projection ?? null;
  const providersByEnvironment = useEnvironmentProviders();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const relationshipShells = useThreadRelationshipShells(ref);
  const allProjects = useProjects();
  const archived = useArchivedThreadSnapshots([props.environmentId]);
  const archivedShells = archived.snapshots.find(
    (entry) => entry.environmentId === props.environmentId,
  )?.snapshot.threads;
  const currentThread =
    projection?.thread ??
    relationshipShells.find((thread) => thread.id === props.threadId) ??
    archivedShells?.find((thread) => thread.id === props.threadId);
  const parentThreadId =
    currentThread?.forkedFrom?.type === "run"
      ? currentThread.forkedFrom.threadId
      : currentThread?.lineage.parentThreadId;
  const parentShell = parentThreadId
    ? (relationshipShells.find((thread) => thread.id === parentThreadId) ??
      archivedShells?.find((thread) => thread.id === parentThreadId))
    : undefined;
  const parentRef =
    parentShell && isProviderNativeSubagentThread(parentShell)
      ? scopeThreadRef(props.environmentId, parentShell.id)
      : null;
  const parentProjection = useThreadProjection(parentRef)?.projection;
  const openScopedThread = useThreadOpen();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack);
  const stopSession = useAtomCommand(threadEnvironment.stopSession);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );
  const [busyAction, setBusyAction] = useState<"merge" | "detach" | null>(null);
  const mergeErrorToastId = useRef<string | null>(null);
  const detachErrorToastId = useRef<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  // Derive graphs after hooks to preserve their compiler cache.
  const providers = providersByEnvironment.get(props.environmentId);
  const derivedProviderEntries = deriveProviderInstanceEntries(providers ?? []);
  const providerEntries = settings
    ? applyProviderInstanceSettings(
        derivedProviderEntries,
        settings,
        currentThread?.projectId ?? null,
      )
    : derivedProviderEntries;
  const projects = allProjects.filter((project) => project.environmentId === props.environmentId);
  const parentNativeStatus = parentProjection
    ? deriveProviderSubagentStatus(parentProjection)?.status
    : undefined;
  const projected = projection?.subagents ?? [];
  const runtimeSubagents = projectedSubagentsToRuntime(projected);
  const byId = new Map(runtimeSubagents.map((agent) => [agent.id, agent]));
  const subagentsByThreadId = new Map(
    projected
      .filter((subagent) => subagent.childThreadId !== null)
      .map((subagent) => [
        subagent.childThreadId,
        {
          ...byId.get(subagent.id)!,
          id: subagent.id,
          threadId: subagent.threadId,
          runId: subagent.runId,
          nativeTaskRef: subagent.nativeTaskRef,
          nativeStatus: subagent.status,
          driver: subagent.driver,
          providerInstanceId: subagent.providerInstanceId,
          origin: subagent.origin,
          modelSelection: subagent.modelSelection,
        },
      ]),
  );
  const workflowGroupsById = new Map(
    deriveWorkflowGroups(runtimeSubagents).map((group) => [group.workflow.id, group]),
  );
  const shells: ReadonlyArray<OrchestrationV2ThreadShell> = [
    ...relationshipShells,
    ...(archivedShells ?? []),
  ];
  const graph = deriveThreadRelationshipGraph({ threads: shells, projection });
  const currentProject = projects.find((project) => project.id === currentThread?.projectId);
  const latestMergeBackRun = projection === null ? null : resolveLatestMergeBackRun(projection);
  const mergeTargetThreadId = resolveMergeBackTargetThreadId(projection);
  const relationshipRows = orderWebThreadLineageRows({
    graph,
    rows: immediateThreadRelationships(graph, props.threadId),
    currentThreadId: props.threadId,
    mergeTargetThreadId,
  }).map((row) => {
    const agent =
      row.edge.kind === "subagent" && !isParentThreadRelationship(row.edge, props.threadId)
        ? subagentsByThreadId.get(row.threadId)
        : undefined;
    const workflowGroup = agent === undefined ? undefined : workflowGroupsById.get(agent.id);
    return workflowGroup === undefined
      ? row
      : { ...row, edge: { ...row.edge, status: workflowGroup.workflow.status } };
  });
  const canMerge = mergeTargetThreadId !== null && latestMergeBackRun !== null;
  const unlistedThreadIds = relationshipRows
    .filter(
      ({ threadId, edge }) =>
        !relationshipShells.some((thread) => thread.id === threadId) &&
        (edge.kind !== "subagent" || !subagentsByThreadId.get(threadId)?.title),
    )
    .map(({ threadId }) => threadId);
  const threadTitles = useEnvironmentQuery(
    unlistedThreadIds.length === 0
      ? null
      : orchestrationEnvironment.threadTitles({
          environmentId: props.environmentId,
          input: { threadIds: unlistedThreadIds },
        }),
  );
  const resolvedThreadTitles = threadTitles.data ?? {};
  // Omitted and archived threads remain reachable; only a settled lookup proves one is gone.
  const visibleRelationships = relationshipRows.filter(
    ({ threadId, edge }) =>
      edge.kind === "subagent" ||
      !unlistedThreadIds.includes(threadId) ||
      !threadTitles.isSuccess ||
      threadTitles.isPending ||
      Object.hasOwn(resolvedThreadTitles, threadId),
  );
  const canDetach = projection ? canDetachThreadProviderSession(projection) : false;

  const {
    related = [],
    active = [],
    previous = [],
    sideChats = [],
  } = groupBy(visibleRelationships, ({ threadId, edge }) => {
    const isParent = isParentThreadRelationship(edge, props.threadId);
    if (!isParent && graph.nodes.get(threadId)?.thread?.lineage.sideChat === true)
      return "sideChats";
    if (edge.kind !== "subagent" || isParent) return "related";
    return isFinishedAgentStatus(edge.status) ? "previous" : "active";
  });
  const { remoteActive = [], remotePrevious = [] } = groupBy(
    latestRemoteSubagentPerThread(projection?.subagents ?? []).map((remote) => ({ remote })),
    ({ remote }) => (isFinishedAgentStatus(remote.status) ? "remotePrevious" : "remoteActive"),
  );
  const groups: ReadonlyArray<{
    id: string;
    label: string | null;
    rows: ReadonlyArray<LineageRow>;
    expanded: boolean;
  }> = [
    { id: "related", label: null, rows: related, expanded: true },
    { id: "active", label: null, rows: [...active, ...remoteActive], expanded: true },
    {
      id: "previous",
      label: "Previous agents",
      rows: [...previous, ...remotePrevious],
      expanded: false,
    },
  ];
  const runningCount =
    (projection?.subagents.filter(
      (agent) =>
        agent.childThreadId === null &&
        agent.remoteChild === undefined &&
        agent.status === "running",
    ).length ?? 0) +
    active.filter(({ edge }) => edge.status === "running").length +
    remoteActive.filter(({ remote }) => remote.status === "running").length;

  // A linked environment's agent may have delegated this thread from there.
  const delegatedFrom = currentThread?.delegatedFrom;

  const lineageVisible =
    props.showLineage &&
    (related.length > 0 ||
      active.length > 0 ||
      previous.length > 0 ||
      runningCount > 0 ||
      remoteActive.length > 0 ||
      remotePrevious.length > 0 ||
      delegatedFrom !== undefined ||
      // Disconnect lives in this heading, so a thread with only side chats still shows it.
      (canDetach && sideChats.length > 0));
  const sideChatsVisible = props.showSideChats && sideChats.length > 0;
  const runningSideChats = sideChats.filter(({ edge }) => edge.status === "running").length;

  if (!lineageVisible && !sideChatsVisible) {
    return null;
  }

  // Idle children can be omitted from the shell; opening one loads its own detail.
  const openThread = (threadId: ThreadId) => {
    if (openSideChatTab(ref, graph.nodes.get(threadId)?.thread ?? null)) return;
    openScopedThread(scopeThreadRef(props.environmentId, threadId));
  };

  const merge = async () => {
    if (!latestMergeBackRun || mergeTargetThreadId === null || busyAction !== null) return;
    if (mergeErrorToastId.current !== null) {
      toastManager.close(mergeErrorToastId.current);
      mergeErrorToastId.current = null;
    }
    setBusyAction("merge");
    const result = await mergeBack({
      environmentId: props.environmentId,
      input: {
        sourceThreadId: props.threadId,
        targetThreadId: mergeTargetThreadId,
        runId: latestMergeBackRun.id,
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      mergeErrorToastId.current = toastManager.add({
        type: "error",
        title: "Could not merge back",
      });
      return;
    }
    openThread(mergeTargetThreadId);
  };

  const detach = async () => {
    if (!canDetach || busyAction !== null) return;
    if (detachErrorToastId.current !== null) {
      toastManager.close(detachErrorToastId.current);
      detachErrorToastId.current = null;
    }
    setBusyAction("detach");
    const result = await stopSession({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      detachErrorToastId.current = toastManager.add({
        type: "error",
        title: "Could not disconnect agent session",
      });
    }
  };

  const stopSubagent = async (
    childThreadId: ThreadId,
    agent: Pick<OrchestrationV2Subagent, "id" | "threadId">,
  ) => {
    if (stoppingId !== null) return;
    setStoppingId(childThreadId);
    const result = await interruptTurn({
      environmentId: props.environmentId,
      input: { threadId: agent.threadId, subagentId: agent.id },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: "Could not stop subagent" });
    }
  };

  const stopWorkflow = async (subagentId: string) => {
    if (stoppingId !== null) return;
    setStoppingId(subagentId);
    const result = await stopWorkflowCommand({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, subagentId: NodeId.make(subagentId) },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: "Could not stop workflow" });
    }
  };

  const parentTitle =
    mergeTargetThreadId === null
      ? null
      : (graph.nodes.get(mergeTargetThreadId)?.thread?.title ?? null);

  const renderRelationshipRow = ({ threadId, edge }: ThreadRelationshipWalkRow) => {
    const node = graph.nodes.get(threadId);
    const isSubagent = edge.kind === "subagent";
    const isMergeTarget = threadId === mergeTargetThreadId;
    const isParent = isParentThreadRelationship(edge, props.threadId);
    const rowStatus =
      (isParent && threadId === parentRef?.threadId
        ? (node?.thread?.activityRunStatus ?? parentNativeStatus)
        : undefined) ?? threadRelationshipRowStatus(graph, { threadId, edge });
    const relationship =
      node?.thread?.lineage.sideChat === true && !isParent
        ? "Side chat"
        : relationshipLabel(edge, props.threadId);
    const projectedAgent = isSubagent && !isParent ? subagentsByThreadId.get(threadId) : undefined;
    const workflowGroup =
      projectedAgent === undefined ? undefined : workflowGroupsById.get(projectedAgent.id);
    const agent = workflowGroup ? projectedAgent : currentSubagent(projectedAgent, node?.thread);
    const failed = rowStatus === "failed" || rowStatus === "error";
    const canStop =
      agent &&
      (agent.origin === "app_owned" ||
        (agent.origin === "provider_native" &&
          agent.driver === "claudeAgent" &&
          agent.runId != null &&
          agent.nativeTaskRef?.strength === "strong" &&
          agent.nativeTaskRef.nativeId !== null &&
          ["pending", "running", "waiting"].includes(agent.nativeStatus))) &&
      agent.startedAt &&
      ["pending", "running", "waiting"].includes(agent.status);
    const threadTitle = relationshipThreadTitle({
      title:
        workflowGroup?.workflow.workflowName ??
        // Fresher than an archived snapshot's copy.
        (Object.hasOwn(resolvedThreadTitles, threadId)
          ? resolvedThreadTitles[threadId]
          : undefined) ??
        node?.thread?.title ??
        agent?.title ??
        threadId,
      isSubagent,
    });
    const provider = providers?.find(
      (entry) =>
        entry.instanceId === (agent?.providerInstanceId ?? node?.thread?.providerInstanceId),
    );
    const providerDriver = agent?.driver ?? provider?.driver;
    const canStopWorkflow =
      canOperateWorkflow &&
      workflowGroup?.workflow.status === "running" &&
      agent?.origin === "provider_native" &&
      providerDriver === "claudeAgent";
    const trailingVisibilityClass = (workflowGroup ? canStopWorkflow : canStop)
      ? "group-hover:opacity-0 group-focus-within:opacity-0 pointer-coarse:opacity-0 [@media(hover:none)]:opacity-0"
      : "";
    const project = projects.find((project) => project.id === node?.thread?.projectId);
    const relationshipHint = t("Open {relationship} in this chat", {
      relationship: t(relationship).toLowerCase(),
    });
    const RelationshipPopup = agent ? ThreadHoverCardPopup : TooltipPopup;
    const relationshipTooltip = agent ? (
      <SubagentTooltipContent
        title={threadTitle}
        model={agent.model}
        providerInstanceId={agent.providerInstanceId}
        origin={agent.origin}
        modelSelection={agent.modelSelection}
        provider={provider}
        providers={providers}
        driver={providerDriver}
        elapsed={<AgentElapsed agent={agent} />}
        status={agent.status}
        result={agent.result}
        progress={agent.progress}
        parentThread={currentThread ?? undefined}
        childThread={node?.thread ?? undefined}
        parentProject={currentProject}
        childProject={project}
      />
    ) : (
      <LineageTooltipContent title={threadTitle} hint={relationshipHint} />
    );
    const relationshipContent = (
      <>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <RelationshipGlyph
            relationship={relationship}
            provider={
              providerDriver === undefined
                ? undefined
                : { driver: providerDriver, provider, entries: providerEntries }
            }
          />
          <span className="shrink-0 truncate">{t(relationship)}</span>
          <span className="min-w-0 truncate text-muted-foreground">{threadTitle}</span>
        </span>
        {agent && !failed && (deriveSubagentElapsedMs(agent, 0) !== null || canStopWorkflow) ? (
          <span
            className={`shrink-0 text-2xs font-normal tabular-nums text-muted-foreground ${canStopWorkflow ? "min-w-6 text-end" : ""} ${trailingVisibilityClass}`}
          >
            <AgentElapsed agent={agent} compact />
          </span>
        ) : !isMergeTarget ? (
          <span
            className={
              workflowGroup
                ? "sr-only"
                : `shrink-0 text-2xs ${failed ? "text-destructive" : "text-muted-foreground"} ${trailingVisibilityClass}`
            }
          >
            {t(threadRelationshipStatusLabel(rowStatus))}
          </span>
        ) : null}
      </>
    );
    const relationshipLink = (
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part={workflowGroup ? "primary" : "row"}
              onClick={() => openThread(threadId)}
            />
          }
        >
          {relationshipContent}
        </TooltipTrigger>
        <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
      </Tooltip>
    );
    if (workflowGroup && agent) {
      return (
        <ThreadLineageWorkflowRow
          key={threadId}
          group={workflowGroup}
          providerInstanceId={agent.providerInstanceId}
          provider={provider}
          providers={providers}
          providerEntries={providerEntries}
          driver={providerDriver}
          onOpenThread={(memberThreadId) => openThread(memberThreadId as ThreadId)}
          onStop={canStopWorkflow ? () => void stopWorkflow(agent.id) : undefined}
          stopping={stoppingId === agent.id}
          stopDisabled={stoppingId !== null}
          header={relationshipLink}
        />
      );
    }
    return (
      <li key={threadId} className="group relative flex min-h-7 items-center rounded-lg">
        {isMergeTarget ? (
          <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
            <Tooltip>
              <TooltipTrigger
                delay={200}
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="primary"
                    aria-label={`${threadTitle} ${threadRelationshipStatusLabel(rowStatus)}`}
                    onClick={() => openThread(threadId)}
                  />
                }
              >
                {relationshipContent}
              </TooltipTrigger>
              <RelationshipPopup side="left">{relationshipTooltip}</RelationshipPopup>
            </Tooltip>
            <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="secondary"
                    aria-label={
                      parentTitle
                        ? t("Merge back to {title}", { title: parentTitle })
                        : t("Merge back to source conversation")
                    }
                    disabled={!canMerge || busyAction !== null}
                    onClick={() => void merge()}
                  >
                    {busyAction === "merge" ? (
                      <Spinner size="xs" />
                    ) : (
                      <PullRequestGlyph.merged className="size-3" />
                    )}
                  </ThreadDetailsControl>
                }
              />
              <TooltipPopup side="left">
                {latestMergeBackRun === null
                  ? "Complete a run in this fork before merging it back"
                  : parentTitle
                    ? `Merge this conversation back into ${parentTitle}`
                    : "Merge this conversation back into its source"}
              </TooltipPopup>
            </Tooltip>
            <span className="shrink-0 border border-transparent ps-1 pe-2.5 text-2xs font-medium text-muted-foreground">
              {t(threadRelationshipStatusLabel(rowStatus))}
            </span>
          </div>
        ) : (
          relationshipLink
        )}
        {canStop && agent ? (
          <div className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    tone="destructive"
                    aria-label={`Stop subagent ${threadTitle}`}
                    disabled={stoppingId !== null}
                    onClick={() => void stopSubagent(threadId, agent)}
                  />
                }
              >
                {stoppingId === threadId ? (
                  <Spinner aria-hidden size="xs" />
                ) : (
                  <SquareIcon aria-hidden className="size-3 fill-current" />
                )}
              </TooltipTrigger>
              <TooltipPopup side="left">{t("Stop subagent")}</TooltipPopup>
            </Tooltip>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <>
      {lineageVisible ? (
        <ThreadDetailsSection
          headingId="thread-details-lineage-heading"
          title={
            runningCount > 0
              ? t("Lineage · {count} running", { count: runningCount })
              : t("Lineage")
          }
          // A lone "Previous agents" row names itself; the heading returns for status or actions.
          showHeading={
            runningCount > 0 ||
            canDetach ||
            related.length > 0 ||
            active.length > 0 ||
            remoteActive.length > 0 ||
            delegatedFrom !== undefined
          }
          data-thread-relationships-panel
          actions={
            canDetach ? (
              <Menu>
                <MenuTrigger
                  render={
                    <ThreadDetailsControl
                      size="icon-xs"
                      variant="ghost"
                      part="icon"
                      aria-label={t("More thread actions")}
                      disabled={busyAction !== null}
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end" className="min-w-60 max-w-(--available-width)">
                  <MenuItem onClick={() => void detach()}>
                    <UnplugIcon className="size-3.5" />
                    {t("Disconnect agent session")}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null
          }
        >
          {delegatedFrom === undefined ? null : (
            <ThreadLineageRowList hiddenCount={0} onShowMore={() => {}}>
              <DelegatedFromRow
                delegatedFrom={delegatedFrom}
                fallbackLabel={currentThread?.linkOrigin?.label}
              />
            </ThreadLineageRowList>
          )}
          {groups.map((group) => (
            <ThreadLineageGroup key={`${scopedThreadKey(ref)}:${group.id}`} {...group}>
              {(visibleRows) =>
                visibleRows.map((row) =>
                  "remote" in row ? (
                    <RemoteSubagentRow
                      key={row.remote.id}
                      agent={row.remote}
                      // Its provider instance belongs to the environment it runs in.
                      provider={providersByEnvironment
                        .get(row.remote.remoteChild.environmentId)
                        ?.find((entry) => entry.instanceId === row.remote.providerInstanceId)}
                    />
                  ) : (
                    renderRelationshipRow(row)
                  ),
                )
              }
            </ThreadLineageGroup>
          ))}
        </ThreadDetailsSection>
      ) : null}
      {sideChatsVisible ? (
        <ThreadDetailsSection
          headingId="thread-details-side-chats-heading"
          title={
            runningSideChats > 0
              ? t("Side chats · {count} running", { count: runningSideChats })
              : t("Side chats")
          }
          data-thread-side-chats-panel
        >
          <ThreadLineageGroup
            key={`${scopedThreadKey(ref)}:side-chats`}
            label={null}
            rows={sideChats}
            expanded
          >
            {(visibleRows) => visibleRows.map(renderRelationshipRow)}
          </ThreadLineageGroup>
        </ThreadDetailsSection>
      ) : null}
    </>
  );
}
