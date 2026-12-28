import type { ThreadWorkflowItem } from "@houston-app/client-runtime/workflow-thread";
import { worktreeSetupAgentStarted } from "@houston-app/client-runtime/worktree-setup";
import { resolveUserMessagePresentation } from "@houston-app/client-runtime/user-message";
import {
  countLiveSubagentTurnItems,
  createSubagentWakeMatcher,
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from "@houston-app/client-runtime/state/subagentRuntime";
import {
  selectRetainedTurnFoldAssistantIds,
  turnItemFoldReplyEntry,
  type TurnFoldReplyEntry,
} from "@houston-app/shared/turnFoldReplies";
import { formatWholeSecondsDuration } from "@houston-app/shared/orchestrationTiming";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import { collectAssistantCitations } from "@houston-app/shared/assistantCitations";
import { shallow } from "zustand/vanilla/shallow";
import { claudeResumeCompactionAge } from "@houston-app/shared/claudeCompaction";
import {
  compactionReasonTitle,
  IDLE_COMPACTING_LABELS,
  IDLE_COMPACTION_TITLES,
} from "@houston-app/client-runtime/user-message";
import type { HandoffTimelineRun } from "@houston-app/client-runtime/handoff";
import { renderCodexDirectivesForCopy } from "@houston-app/shared/codexMarkdownDirectives";
import {
  commandDisplayText,
  commandProgramName,
} from "@houston-app/client-runtime/work-log/command-label";
import {
  liveActivityToolStatus,
  normalizeCompactToolLabel,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  contextCompactionTokenCounts,
  isCommandCompletion,
  latestRunningWork,
  workEntriesViewedImagePaths,
  workEntryCommandDescription,
  workEntryFileAction,
  workEntryFileLabel,
  liveThoughtLine,
  workEntryHiddenByToolCallVisibility,
  workEntryIsFoldableTrailingActivity,
  type ToolGroupSummaryKind,
} from "@houston-app/client-runtime/work-log/presentation";
import {
  deriveRevertTurnCountByUserMessageId,
  isStreamingMessageTextUpdate,
  isStreamingTurnItemTextUpdate,
  timelineEntryIsPersistentResourceCard,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  workEntryIndicatesToolNeutralStatus,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import {
  type ChatMessage,
  type ProposedPlan,
  type ThreadShell,
  type TurnDiffSummary,
} from "../../types";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  type MessageId,
  type OrchestrationV2CompactionReason,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2TurnItem,
  type WorktreeSetupSnapshot,
  type OrchestrationV2ProjectedTurnItem,
  type RunAttemptId,
  type RuntimeRequestId,
  RunId,
  type ThreadId,
  type TurnItemId,
} from "@houston-app/contracts";
import type { ThreadRunSummary } from "@houston-app/client-runtime/state/shell";
import type { ToolCallVisibility } from "@houston-app/contracts/settings";
import { resolveHoustonMcpToolDefinition } from "@houston-app/shared/houstonMcpToolPresentation";
import { compactDynamicToolOutput } from "@houston-app/shared/toolOutput";
import {
  htmlRenderReferencesEqual,
  type HtmlRenderReference,
} from "@houston-app/shared/htmlRender";
import { mcpAppReferencesEqual, type McpAppReference } from "@houston-app/shared/mcpApp";
import { dynamicToolTitle } from "@houston-app/shared/toolActivity";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import {
  collectToolFilePaths,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@houston-app/shared/toolActivity";
import { isWindowsAbsolutePath } from "@houston-app/shared/path";
import { formatTokens } from "@houston-app/shared/usageFormat";
import { formatProviderDriverKindLabel } from "../../providerModels";

const WHITESPACE_RUN = /\s+/g;
const LINE_BREAK_CHAR = /[\r\n]/;
const TRAILING_SLASHES = /\/+$/;
const DOT_SLASH_PREFIX = /^\.\//;
const LEADING_SLASHES = /^\/+/;

/** A request or run is the same row until the server says something new about it. */
function workflowItemsEqual(left: ThreadWorkflowItem, right: ThreadWorkflowItem): boolean {
  if (left.kind === "run" && right.kind === "run") {
    return left.run.runId === right.run.runId && left.run.updatedAt === right.run.updatedAt;
  }
  if (left.kind === "approval" && right.kind === "approval") {
    // Everything the card draws from the request: a request that went stale, or a newer one
    // with another code, must replace the row.
    return (
      left.id === right.id &&
      left.request.code === right.request.code &&
      left.request.hash === right.request.hash &&
      left.request.stale === right.request.stale &&
      left.request.requestedAt === right.request.requestedAt &&
      left.request.expiresAt === right.request.expiresAt &&
      left.approval.state === right.approval.state
    );
  }
  return false;
}

function timelineEntryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") {
    return entry.message.role === "assistant" ? (entry.message.runId ?? null) : null;
  }
  if (entry.kind === "proposed-plan") {
    return entry.proposedPlan.runId;
  }
  if (entry.kind === "html-render" || entry.kind === "mcp-app") return entry.runId;
  return entry.kind === "work" ? (entry.entry.runId ?? null) : null;
}

function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {
  return (
    entry.toolLifecycleStatus === "inProgress" ||
    (entry.toolLifecycleStatus === undefined &&
      (entry.sourceActivityKind === "task.progress" || workLogEntryIsToolLike(entry)))
  );
}

// Undefined leaves the label to the row, which knows the workspace root to shorten paths with.
function singleToolCallLabel(entry: WorkLogEntry): string | undefined {
  if (entry.itemType === "reasoning")
    return entry.detail?.trim().replace(WHITESPACE_RUN, " ") || "Thought";
  const toolPresentation = resolveWorkEntryToolPresentation(entry, "completed");
  if (toolPresentation) return toolPresentation.displayName;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool" ? dynamicToolTitle(item.toolName, item.input, item.title) : null;
  if (title) return title;
  if (entry.itemType === "web_search") return entry.toolTitle ?? "Web search";
  return undefined;
}

function workEntryToolDataRecord(entry: WorkLogEntry): Record<string, unknown> | undefined {
  return entry.toolData !== null &&
    typeof entry.toolData === "object" &&
    !Array.isArray(entry.toolData)
    ? (entry.toolData as Record<string, unknown>)
    : undefined;
}

function workEntryReadRawPaths(entry: WorkLogEntry): readonly string[] {
  const fromChanged = entry.changedFiles ?? [];
  if (fromChanged.length > 0) return fromChanged;
  const structured = entry.structuredPayload;
  if (structured?.type === "dynamic_tool") {
    const structuredPaths = collectToolFilePaths({ input: structured.input });
    if (structuredPaths.length > 0) return structuredPaths;
  }
  return collectToolFilePaths(workEntryToolDataRecord(entry));
}

function workEntryReadPaths(entry: WorkLogEntry, workspaceRoot: string | undefined): string[] {
  return workEntryReadRawPaths(entry).map((filePath) =>
    formatWorkspaceRelativePath(filePath, workspaceRoot),
  );
}

export function workEntryDisplayLabel(entry: WorkLogEntry, workspaceRoot: string | undefined) {
  if (entry.itemType === "system_notice") return entry.label;
  if (entry.itemType === "reasoning" || entry.tone === "thinking") {
    const thought = entry.detail?.trim().replace(WHITESPACE_RUN, " ");
    return thought || entry.label;
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry);
  if (toolPresentation) return toolPresentation.displayName;
  const description = workEntryCommandDescription(entry);
  if (description) return description;
  if (entry.command?.trim()) return commandDisplayText(entry.command);
  const action = toolGroupAction(entry);
  const isSearch = action === "file-search" || action === "code-search" || action === "search";
  if (isSearch) {
    const searchLabel =
      entry.itemType === "file_search"
        ? entry.label
        : formatSearchToolLabel(workEntryToolDataRecord(entry));
    if (searchLabel) return searchLabel;
  }
  const readPaths = action === "read" ? workEntryReadPaths(entry, workspaceRoot) : [];
  if (action === "read" && readPaths[0]) {
    return formatReadToolLabel(readPaths[0], readPaths.length - 1);
  }
  const providerRetry =
    entry.projectedItem?.item.type === "error" && entry.projectedItem.item.retry !== undefined;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool" ? dynamicToolTitle(item.toolName, item.input, item.title) : null;
  if (title) return title;
  const compactDetail = entry.detail?.trim();
  const detailIsSearchOutput = isSearch && LINE_BREAK_CHAR.test(compactDetail ?? "");
  if (compactDetail && !providerRetry && action !== "read" && !detailIsSearchOutput) {
    return compactDetail;
  }
  const [firstPath] = entry.changedFiles ?? [];
  if (firstPath) {
    const path = formatWorkspaceRelativePath(firstPath, workspaceRoot);
    return entry.changedFiles!.length === 1
      ? (workEntryFileLabel(entry, path) ?? path)
      : `${path} +${entry.changedFiles!.length - 1} more`;
  }
  if (action === "read" && !entry.viewedImagePath) {
    return "Read file";
  }
  const heading = normalizeCompactToolLabel(entry.toolTitle || entry.label);
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`;
}

export function threadReadTargetId(entry: Pick<WorkLogEntry, "structuredPayload">) {
  const item = entry.structuredPayload;
  if (item?.type !== "dynamic_tool") return null;
  if (resolveHoustonMcpToolDefinition(item.toolName)?.summaryAction !== "thread-read") return null;
  const input = item.input;
  const threadId =
    input !== null && typeof input === "object" && "threadId" in input ? input.threadId : null;
  return typeof threadId === "string" && threadId.trim().length > 0 ? threadId.trim() : null;
}

const THREAD_READ_OBJECT = " a Houston thread";

export function threadReadTargetTitle(
  shell: Pick<ThreadShell, "title" | "archivedAt" | "deletedAt"> | null,
) {
  if (!shell || shell.archivedAt !== null || shell.deletedAt !== null) return null;
  return shell.title.trim() || null;
}

export function threadReadLabelPrefix(label: string) {
  return label.endsWith(THREAD_READ_OBJECT)
    ? `${label.slice(0, -THREAD_READ_OBJECT.length)} thread`
    : null;
}

export function workEntryReadOutput(
  entry: Pick<
    WorkLogEntry,
    "changedFiles" | "detail" | "viewedImagePath" | "structuredPayload" | "toolData"
  >,
  workspaceRoot: string | undefined,
): string | null {
  const paths = [
    ...new Set(
      workEntryReadRawPaths(entry as WorkLogEntry)
        .map((path) => {
          const trimmed = path.trim().replaceAll("\\", "/");
          if (!workspaceRoot || trimmed.startsWith("/") || isWindowsAbsolutePath(trimmed)) {
            return trimmed;
          }
          const root = workspaceRoot.replaceAll("\\", "/").replace(TRAILING_SLASHES, "");
          const relative = trimmed.replace(DOT_SLASH_PREFIX, "").replace(LEADING_SLASHES, "");
          return `${root}/${relative}`;
        })
        .filter((path) => path.length > 0),
    ),
  ];
  if (paths.length > 0) {
    return paths.join("\n");
  }
  return null;
}

const PLACEHOLDER_COMMANDS: ReadonlySet<string> = new Set(["command", "ran command", "monitor"]);

/**
 * Providers that report a command call without its command line fill the command with the call's
 * title. That text is a description, so its first word must not be shown as the program name.
 */
function commandIsPlaceholder(entry: WorkLogEntry, command: string): boolean {
  const text = command.trim().toLowerCase();
  if (PLACEHOLDER_COMMANDS.has(text)) return true;
  return [entry.toolTitle, entry.label, entry.projectedItem?.item.title].some(
    (title) => title?.trim().toLowerCase() === text,
  );
}

export function liveWorkEntryLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  active: boolean,
) {
  const status = liveActivityToolStatus(entry.toolLifecycleStatus, active);
  if (entry.itemType === "reasoning") {
    return (
      entry.detail?.trim().replace(WHITESPACE_RUN, " ") ||
      (status === "inProgress" ? "Thinking" : "Thought")
    );
  }
  const toolPresentation = resolveWorkEntryToolPresentation({
    ...entry,
    toolLifecycleStatus: status,
  });
  if (toolPresentation) return toolPresentation.displayName;
  const description = workEntryCommandDescription(entry);
  if (description) return description;
  const command = entry.command?.trim();
  if (command) {
    const verb =
      status === "inProgress"
        ? "Running"
        : status === "failed"
          ? "Failed"
          : status === "declined"
            ? "Declined"
            : status === "stopped"
              ? "Stopped"
              : "Ran";
    return `${verb} ${(commandIsPlaceholder(entry, command) ? null : commandProgramName(command)) ?? "command"}`;
  }
  return workEntryDisplayLabel(entry, workspaceRoot);
}

export function workEntryIsVisibleInGroup(
  entry: WorkLogEntry,
  expandedToolGroupEntry = false,
): boolean {
  if (entry.itemType === "reasoning") return Boolean(entry.detail?.trim());
  return (
    (expandedToolGroupEntry &&
      (entry.toolLifecycleStatus === "inProgress" ||
        entry.sourceActivityKind === "task.progress")) ||
    entry.toolLifecycleStatus === "stopped" ||
    !workEntryIndicatesToolNeutralStatus(entry)
  );
}
const TIMELINE_MINIMAP_ITEM_SPACING = 8;
/** Below this many turns the scroll bar already orients the reader; ticks only add clutter. */
export const TIMELINE_MINIMAP_MIN_ITEMS = 8;
/**
 * Under this scroller width the conversation fills the pane, so the rail would float over text
 * or the sidebar edge instead of sitting in a gutter.
 */
export const TIMELINE_MINIMAP_MIN_VIEWPORT_WIDTH = 1000;

export function resolveTimelineMinimapAvailable(itemCount: number, viewportWidth: number): boolean {
  return (
    itemCount >= TIMELINE_MINIMAP_MIN_ITEMS && viewportWidth >= TIMELINE_MINIMAP_MIN_VIEWPORT_WIDTH
  );
}
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "calc(100vh - 18rem)";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

export interface WorkGroupScrollAnchor {
  readonly entryId: string;
  readonly offset: number;
}

export function resolveWorkGroupScrollIndex(
  entries: ReadonlyArray<{ readonly id: string }>,
  anchor: WorkGroupScrollAnchor | undefined,
): { index: number; viewOffset: number } | undefined {
  if (!anchor) return undefined;
  const index = entries.findIndex((entry) => entry.id === anchor.entryId);
  return index < 0 ? undefined : { index, viewOffset: -anchor.offset };
}

export function shouldFollowWorkGroupAppend(
  previous: ReadonlyArray<{ readonly id: string }>,
  entries: ReadonlyArray<{ readonly id: string }>,
  distanceFromEnd: number,
): boolean {
  return (
    previous.length > 0 &&
    entries.length > previous.length &&
    distanceFromEnd <= 1 &&
    previous.every((entry, index) => entry.id === entries[index]?.id)
  );
}

interface TimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
  readonly contentLength?: number;
  readonly scroll?: number;
  readonly scrollLength?: number;
}

// Streaming can briefly unset isAtEnd; re-arm near the content bottom.
const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  if (!state) {
    return undefined;
  }
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined) {
    return state.isAtEnd;
  }
  // LegendList double-subtracts the composer inset, so its isAtEnd is only a fallback.
  return contentLength - scroll - scrollLength <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/** Recheck the rendered buffer: LegendList's unbuffered range can lag during scrolling. */
export function resolveTimelineMinimapVisibleRange(state: {
  readonly startBuffered: number | null | undefined;
  readonly endBuffered: number | null | undefined;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}) {
  let start: number | null = null;
  let end: number | null = null;
  if (state.startBuffered == null || state.endBuffered == null || state.startBuffered < 0) {
    return { start, end };
  }
  const bottom = state.scroll + state.scrollLength;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const top = state.positionAtIndex(index);
    const height = state.sizeAtIndex(index);
    if (
      top != null &&
      Number.isFinite(top) &&
      top < bottom &&
      top + Math.max(1, height != null && Number.isFinite(height) ? height : 1) > state.scroll
    ) {
      start ??= index;
      end = index;
    }
  }
  return { start, end };
}

export function isTimelineMinimapRowVisible(
  rowIndex: number,
  visibleStart: number | null | undefined,
  visibleEnd: number | null | undefined,
): boolean {
  return (
    visibleStart != null && visibleEnd != null && rowIndex >= visibleStart && rowIndex <= visibleEnd
  );
}

export function resolveTimelineMinimapCurrentIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  if (input.visibleStart == null || input.visibleEnd == null) {
    return null;
  }
  let precedingIndex: number | null = null;
  for (const [index, rowIndex] of input.rowIndices.entries()) {
    if (rowIndex >= input.visibleStart) {
      // Prefer the first visible user message, otherwise the turn being read.
      return rowIndex <= input.visibleEnd ? index : precedingIndex;
    }
    precedingIndex = index;
  }
  return precedingIndex;
}

function resolveTimelineSideGutter(viewportWidth: number, contentWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0 || !Number.isFinite(contentWidth)) {
    return 0;
  }
  return Math.max(0, (viewportWidth - Math.min(viewportWidth, contentWidth)) / 2);
}

export function resolveTimelineMinimapHasPersistentGutter(
  viewportWidth: number,
  contentWidth: number,
): boolean {
  return (
    resolveTimelineSideGutter(viewportWidth, contentWidth) >= TIMELINE_MINIMAP_PERSISTENT_GUTTER
  );
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 12;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
const TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH = "22rem";

export function resolveTimelineMinimapHitStripWidth(
  viewportWidth: number,
  contentWidth: number,
): number {
  const sideGutter = resolveTimelineSideGutter(viewportWidth, contentWidth);
  return Math.max(
    0,
    Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      Math.floor(sideGutter) - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  );
}

const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

export function resolveTimelineMinimapInteractiveWidth(
  collapsedWidth: number,
  expanded: boolean,
): number | string {
  return expanded ? TIMELINE_MINIMAP_EXPANDED_HIT_STRIP_WIDTH : collapsedWidth;
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs)) return b;
  if (!Number.isFinite(bMs)) return a;
  return bMs > aMs ? b : a;
}

export type TimelineLatestRun = Pick<
  ThreadRunSummary,
  "runId" | "status" | "startedAt" | "completedAt" | "turnEnded"
>;

/** Subagent lines a turn shows before the rest sit behind "Show more". */
const INLINE_AGENT_LIMIT = 3;

type TurnAgents = {
  readonly running: number;
};

type AgentDisclosure = {
  readonly groupId: string;
  readonly count: number;
  readonly expanded: boolean;
};

const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

export type MessagesTimelineRow = MessagesTimelineRowContent & {
  readonly continuesWorkLog?: boolean;
};

type MessagesTimelineRowContent =
  | {
      kind: "worktree-setup";
      id: string;
      createdAt: string | null;
      snapshot: WorktreeSetupSnapshot;
      embedded: boolean;
    }
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      isExpandedToolGroup: boolean;
      displayLabel?: string;
    }
  | {
      kind: "work-live";
      id: string;
      createdAt: string;
      entry: WorkLogEntry;
      groupedEntries: WorkLogEntry[];
      groupId: string;
      expanded: boolean;
      active: boolean;
      thought?: WorkLogEntry;
    }
  | {
      kind: "working";
      agents?: TurnAgents & { groupId: string; expanded: boolean };
      id: string;
      createdAt: string | null;
      /** A running compaction owns the working row, so its divider appears only once it ends. */
      compacting?: true;
      /**
       * The restart notice that opened the running turn: a short label, the full text and every
       * restart the thread has resumed from. Only the latest restart's turn carries it.
       */
      notice?: TimelineRestartNote & { readonly text: string };
    }
  | {
      kind: "thinking";
      id: string;
      createdAt: string | null;
      /** Replaces "Thinking" while the run has done nothing since launching children that still run. */
      label?: string;
      groupId?: string;
      expanded?: boolean;
    }
  | {
      kind: "work-toggle";
      id: string;
      createdAt: string;
      runId?: RunId | null;
      groupId: string;
      hiddenCount: number;
      expanded: boolean;
      summary: string;
      summaryKind: ToolGroupSummaryKind;
      toolSurface?: WorkLogEntry["toolSurface"];
      toolIcon?: WorkLogEntry["toolIcon"];
      hasFailure: boolean;
    }
  | {
      /** Images the agent opened in the tool group above, kept visible while the group is collapsed. */
      kind: "viewed-images";
      id: string;
      createdAt: string;
      paths: ReadonlyArray<string>;
    }
  | {
      kind: "turn-fold";
      agents?: TurnAgents | undefined;
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      label: string;
      /** Set on the one turn that resumed after the thread's latest restart. */
      restart?: TimelineRestartNote;
      expanded: boolean;
    }
  | {
      kind: "attempt-fold";
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      attemptId: RunAttemptId;
      label: string;
      expanded: boolean;
    }
  | {
      kind: "context-compaction";
      id: string;
      createdAt: string;
      label: string;
      tokenCounts: ReturnType<typeof contextCompactionTokenCounts>;
      active: boolean;
      /** Replaces "Context compacted" when Houston compacted without being asked. */
      title?: string;
      failed?: true;
      /** The provider's reason, when a failed compaction gave one. */
      failure?: string;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      showAssistantMeta: boolean;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
      assistantTurnDiffSummary?: TurnDiffSummary | undefined;
      revertTurnCount?: number | undefined;
      /** Another of your messages follows directly, so the two sit closer together. */
      groupedWithNext?: boolean;
      /** Another of your messages sits directly above, so the joined corners tighten. */
      groupedWithPrevious?: boolean;
      /** Set when the message above is a steer too, so the label shows once. */
      continuesSteer?: boolean;
      /** The run behind the answer above, so a model line shows only when the model changed. */
      previousAnswerRunId?: RunId | null;
    }
  | {
      kind: "assistant-meta";
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      id: string;
      createdAt: string;
      message: ChatMessage;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
    }
  | {
      kind: "event";
      id: string;
      createdAt: string;
      projectedItem: OrchestrationV2ProjectedTurnItem;
      subagents?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
      agentDisclosure?: AgentDisclosure | undefined;
      resourceSummary?: boolean;
    }
  | {
      kind: "workflow";
      id: string;
      createdAt: string;
      item: ThreadWorkflowItem;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      kind: "html-render";
      id: string;
      createdAt: string;
      htmlRender: HtmlRenderReference;
    }
  | {
      kind: "mcp-app";
      id: string;
      createdAt: string;
      sourceThreadId: ThreadId;
      itemId: TurnItemId;
      revision: string;
      mcpApp: McpAppReference;
    };

export interface StableMessagesTimelineRowsState {
  /** The rows `result` was made from; one that is still in place needs no comparison. */
  source?: ReadonlyArray<MessagesTimelineRow>;
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

function workGroupId(timelineEntryId: string): string {
  return `work-group:${timelineEntryId}`;
}

function expandedWorkGroupRow(
  groupId: string,
  createdAt: string,
  groupedEntries: WorkLogEntry[],
): Extract<MessagesTimelineRow, { kind: "work" }> {
  return {
    kind: "work",
    id: `${groupId}:details`,
    createdAt,
    groupedEntries,
    isExpandedToolGroup: true,
  };
}

function viewedImagesRows(
  groupId: string,
  createdAt: string,
  groupedEntries: ReadonlyArray<WorkLogEntry>,
): Array<Extract<MessagesTimelineRow, { kind: "viewed-images" }>> {
  const paths = workEntriesViewedImagePaths(groupedEntries);
  return paths.length === 0
    ? []
    : [{ kind: "viewed-images", id: `${groupId}:viewed-images`, createdAt, paths }];
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const hasText = text !== null && text.trim().length > 0;
  const visible = showCopyButton && hasText && !streaming;
  return {
    text: hasText ? (visible ? renderCodexDirectivesForCopy(text) : text) : null,
    visible,
  };
}

function deriveTerminalAssistantMessageIds(timelineEntries: ReadonlyArray<TimelineEntry>) {
  const lastAssistantMessageIdByResponseKey = new Map<string, string>();
  let nullTurnResponseIndex = 0;

  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind !== "message") {
      continue;
    }
    const { message } = timelineEntry;
    if (message.role === "user") {
      nullTurnResponseIndex += 1;
      continue;
    }
    if (message.role !== "assistant") {
      continue;
    }

    const responseKey = message.runId
      ? `turn:${message.runId}`
      : `unkeyed:${nullTurnResponseIndex}`;
    lastAssistantMessageIdByResponseKey.set(responseKey, message.id);
  }

  return new Set(lastAssistantMessageIdByResponseKey.values());
}

/** The restart a turn resumed from, with every restart the thread went through, oldest first. */
export interface TimelineRestartNote {
  readonly label: string;
  readonly restarts: ReadonlyArray<{ readonly at: string; readonly text: string }>;
}

interface TurnFold {
  runId: RunId;
  anchorEntryId: string;
  createdAt: string;
  hiddenEntryIds: ReadonlySet<string>;
  /** Every entry in the segment, including the cards a fold never hides. */
  entryIds: ReadonlySet<string>;
  label: string;
  restart: TimelineRestartNote | null;
}

interface SupersededAttemptFold {
  readonly deferredWorkItemIds: ReadonlyArray<string>;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly anchorEntryId: string;
  readonly createdAt: string;
  readonly hiddenEntryIds: ReadonlySet<string>;
}

// Interrupted streams can be `completed`; only the attempt's last output proves completion.
function completeSupersededReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const lastOutputByAttemptId = new Map<RunAttemptId, TimelineEntry>();
  for (const entry of timelineEntries) {
    if (
      entry.attempt?.status !== "superseded" ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "work" &&
        (entry.entry.itemType === "system_notice" || entry.entry.itemType === "notification")) ||
      (entry.kind !== "message" && entry.kind !== "work")
    ) {
      continue;
    }
    const previous = lastOutputByAttemptId.get(entry.attempt.id);
    const deferredEnd =
      previous?.kind === "work"
        ? previous.entry.projectedItem?.item.deferredWork?.lastOrdinal
        : undefined;
    const ordinal =
      entry.kind === "work"
        ? entry.entry.projectedItem?.item.ordinal
        : entry.kind === "message"
          ? entry.projectedItem?.item.ordinal
          : undefined;
    if (deferredEnd !== undefined && ordinal !== undefined && deferredEnd > ordinal) continue;
    lastOutputByAttemptId.set(entry.attempt.id, entry);
  }
  const replyEntryIds = new Set<string>();
  for (const entry of lastOutputByAttemptId.values()) {
    const supersededAt = entry.attempt?.completedAt ?? null;
    const item = entry.kind === "message" ? entry.projectedItem?.item : undefined;
    if (
      entry.kind === "message" &&
      !entry.message.streaming &&
      item?.type === "assistant_message" &&
      item.status === "completed" &&
      item.completedAt !== null &&
      supersededAt !== null &&
      DateTime.isLessThan(item.completedAt, supersededAt)
    ) {
      replyEntryIds.add(entry.id);
    }
  }
  return replyEntryIds;
}

function deriveSupersededAttemptFolds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  unfoldedRunIds: ReadonlySet<RunId>,
  liveSubagentEntryIds: ReadonlySet<string>,
  completeReplyEntryIds: ReadonlySet<string>,
): ReadonlyMap<string, SupersededAttemptFold> {
  const completeAttemptIds = new Set(
    timelineEntries.flatMap((entry) =>
      entry.attempt !== undefined && completeReplyEntryIds.has(entry.id) ? [entry.attempt.id] : [],
    ),
  );
  const entriesByAttemptId = new Map<RunAttemptId, TimelineEntry[]>();
  for (const entry of timelineEntries) {
    if (
      entry.attempt?.status !== "superseded" ||
      completeAttemptIds.has(entry.attempt.id) ||
      unfoldedRunIds.has(entry.attempt.runId) ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "event" && entry.projectedItem.item.type === "handoff") ||
      entry.kind === "html-render" ||
      entry.kind === "mcp-app" ||
      timelineEntryIsPersistentResourceCard(entry) ||
      liveSubagentEntryIds.has(entry.id) ||
      (entry.kind === "work" && entry.entry.itemType === "system_notice")
    ) {
      continue;
    }
    const entries = entriesByAttemptId.get(entry.attempt.id) ?? [];
    entries.push(entry);
    entriesByAttemptId.set(entry.attempt.id, entries);
  }

  const foldsByAnchorEntryId = new Map<string, SupersededAttemptFold>();
  for (const entries of entriesByAttemptId.values()) {
    const firstEntry = entries[0];
    const attempt = firstEntry?.attempt;
    if (firstEntry === undefined || attempt === undefined) continue;
    foldsByAnchorEntryId.set(firstEntry.id, {
      deferredWorkItemIds: entries.flatMap((entry) =>
        entry.kind === "work" && entry.entry.projectedItem?.item.deferredWork
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [],
      ),
      runId: attempt.runId,
      attemptId: attempt.id,
      anchorEntryId: firstEntry.id,
      createdAt: firstEntry.createdAt,
      hiddenEntryIds: new Set(entries.map((entry) => entry.id)),
    });
  }
  return foldsByAnchorEntryId;
}

// After send, the previous turn stays active until the server creates its replacement.
function deriveUnsettledRunId(
  latestRun: TimelineLatestRun | null,
  runningRunId: RunId | null = null,
): RunId | null {
  if (runningRunId !== null) return runningRunId;
  if (!latestRun) {
    return null;
  }
  const isSettled =
    latestRun.completedAt !== null &&
    latestRun.status !== "running" &&
    latestRun.status !== "starting" &&
    latestRun.status !== "waiting";
  return isSettled ? null : latestRun.runId;
}

// Children can outlive their launching turn; keep cards visible while the footer counts them.
function liveSubagentCardEntryIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const visible = new Set<string>();
  let batch: Array<Extract<TimelineEntry, { kind: "event" }>> = [];
  const flush = () => {
    if (batch.length === 0) return;
    if (batch.some((entry) => isLiveSubagentTurnItem(entry.projectedItem.item))) {
      for (const entry of batch) visible.add(entry.id);
    }
    batch = [];
  };
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") {
      flush();
      continue;
    }
    const item = entry.projectedItem.item;
    const previous = batch.at(-1)?.projectedItem.item;
    if (
      previous !== undefined &&
      (previous.runId !== item.runId || previous.providerTurnId !== item.providerTurnId)
    ) {
      flush();
    }
    batch.push(entry);
  }
  flush();
  return visible;
}

function timelineEntryFoldRunId(entry: TimelineEntry, runlessKey: RunId | null): RunId | null {
  if (entry.kind === "work" && entry.entry.itemType === "system_notice") return null;
  if (entry.kind === "message" && entry.message.role === "assistant") {
    return entry.message.runId ?? runlessKey;
  }
  if (entry.kind === "work") {
    return entry.entry.runId ?? runlessKey;
  }
  if (
    entry.kind === "event" &&
    (timelineEntryIsPersistentResourceCard(entry) || entry.projectedItem.item.type === "subagent")
  ) {
    return entry.projectedItem.item.runId ?? runlessKey;
  }
  return null;
}

function timelineEntryIsSteer(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    (entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer")
  );
}

function timelineEntryStartsResponse(entry: TimelineEntry): boolean {
  return (
    (entry.kind === "message" && entry.message.role === "user" && !timelineEntryIsSteer(entry)) ||
    (entry.kind === "work" && entry.entry.itemType === "notification")
  );
}

function timelineEntryIsSystemNotice(entry: TimelineEntry): boolean {
  return (
    entry.kind === "work" &&
    entry.entry.structuredPayload?.type === "notification" &&
    entry.entry.structuredPayload.source.kind === "system"
  );
}

const RESUMED_NOTICE = /resumed/i;
const RESTARTED_NOTICE = /restarted/i;
const RESTART_NOTICE = /resumed|restarted/i;

/** The short fold-line form of a system notice's summary. */
function systemNoticeFoldLabel(entry: TimelineEntry): string {
  const summary = entry.kind === "work" ? entry.entry.label : "";
  if (RESUMED_NOTICE.test(summary)) return "resumed after restart";
  if (RESTARTED_NOTICE.test(summary)) return "restarted";
  return summary;
}

function timelineEntryIsRestartNotice(entry: TimelineEntry): boolean {
  return (
    timelineEntryIsSystemNotice(entry) &&
    entry.kind === "work" &&
    RESTART_NOTICE.test(entry.entry.label)
  );
}

/**
 * The restart note for one thread: every restart in order, and the id of the notice whose turn
 * carries the note. Earlier turns resumed too, but repeating the note on each finished turn only
 * adds noise; the latest one is the turn the thread is in now.
 */
function threadRestartNotes(entries: ReadonlyArray<TimelineEntry>): {
  readonly restarts: TimelineRestartNote["restarts"];
  readonly carrierNoticeId: string | null;
} {
  const notices = entries.filter(timelineEntryIsRestartNotice);
  return {
    restarts: notices.map((notice) => ({
      at: notice.createdAt,
      text: notice.kind === "work" ? notice.entry.label : "",
    })),
    carrierNoticeId: notices.at(-1)?.id ?? null,
  };
}

function sameRestartNote(
  a: TimelineRestartNote | undefined,
  b: TimelineRestartNote | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.label === b.label &&
    a.restarts.length === b.restarts.length &&
    a.restarts.every((restart, index) => restart.at === b.restarts[index]?.at)
  );
}

function timelineEntryEnd(entry: TimelineEntry): string {
  if (entry.kind === "message") return entry.message.updatedAt;
  // Work cut short by Stop or a restart ends when it stopped, not when it started.
  const item = entry.kind === "work" ? entry.entry.projectedItem?.item : undefined;
  if (!item?.completedAt || (item.status !== "interrupted" && item.status !== "cancelled")) {
    return entry.createdAt;
  }
  return maxIsoTimestamp(entry.createdAt, DateTime.formatIso(item.completedAt)) ?? entry.createdAt;
}

function providerCompactionTitle(
  compaction: Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
): string | undefined {
  if (compaction.trigger === undefined) return undefined;
  const before =
    compaction.beforeTokenCount === undefined
      ? undefined
      : formatTokens(compaction.beforeTokenCount);
  if (compaction.trigger === "manual") {
    return before === undefined ? "Compacted on request" : `Compacted on request: ${before}`;
  }
  const provider =
    compaction.driver === null
      ? undefined
      : String(compaction.driver) === "claudeAgent"
        ? "Claude"
        : formatProviderDriverKindLabel(compaction.driver);
  if (provider === undefined) {
    return before === undefined
      ? "Compacted inside a long turn"
      : `Compacted at ${before} (inside a long turn)`;
  }
  return before === undefined
    ? `Compacted by ${provider} inside a long turn`
    : `Compacted by ${provider} at ${before} (inside a long turn)`;
}

function timelineEntryIsCompaction(entry: TimelineEntry): boolean {
  return entry.kind === "work" && entry.entry.sourceActivityKind === "context-compaction";
}

function responseBoundaryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") return entry.message.runId ?? null;
  if (entry.kind === "work") return entry.entry.runId ?? null;
  return null;
}

// Group promptless restarts under the initiating prompt until settled.
function lastResponseBoundaryIndex(timelineEntries: ReadonlyArray<TimelineEntry>): number {
  return timelineEntries.findLastIndex(timelineEntryStartsResponse);
}

function deriveActiveVisualResponseRunIds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  unsettledRunId: RunId | null;
  isWorking: boolean;
}): ReadonlySet<RunId> {
  const runIds = new Set<RunId>();
  if (input.unsettledRunId === null) {
    return runIds;
  }

  runIds.add(input.unsettledRunId);
  if (!input.isWorking) {
    return runIds;
  }

  const latestResponseBoundaryIndex = lastResponseBoundaryIndex(input.timelineEntries);
  for (
    let index = latestResponseBoundaryIndex + 1;
    index < input.timelineEntries.length;
    index += 1
  ) {
    const runId = timelineEntryRunId(input.timelineEntries[index]!);
    if (runId !== null) {
      runIds.add(runId);
    }
  }
  return runIds;
}

function timelineEntryFailedItem(entry: TimelineEntry) {
  const item =
    entry.kind === "event"
      ? entry.projectedItem.item
      : entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : null;
  return item?.type === "error" && item.status === "failed" && item.parentItemId === null
    ? item
    : null;
}

function failedTimelineRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
) {
  const failed = new Set<RunId>();
  if (latestRun?.status === "failed") failed.add(latestRun.runId);
  for (const entry of entries) {
    const runId = timelineEntryFailedItem(entry)?.runId;
    if (runId) failed.add(runId);
  }
  return failed;
}

function isBlankSettledReply(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    !message.streaming &&
    (message.attachments?.length ?? 0) === 0 &&
    message.text.trim() === ""
  );
}

/** A settled empty reply says nothing once its run has a real one. */
function withoutSupersededBlankReplies(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  const isBlank = (entry: TimelineEntry) =>
    entry.kind === "message" && isBlankSettledReply(entry.message);
  if (!timelineEntries.some(isBlank)) return timelineEntries;
  const answeredRunIds = new Set<RunId>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      entry.message.runId != null &&
      !isBlank(entry)
    ) {
      answeredRunIds.add(entry.message.runId);
    }
  }
  const kept = timelineEntries.filter(
    (entry) =>
      entry.kind !== "message" ||
      entry.message.runId == null ||
      !answeredRunIds.has(entry.message.runId) ||
      !isBlank(entry),
  );
  return kept.length === timelineEntries.length ? timelineEntries : kept;
}

function timelineEntryToTurnFoldReplyEntry(entry: TimelineEntry): TurnFoldReplyEntry | null {
  if (entry.kind === "message" && entry.message.role === "assistant") {
    if (isBlankSettledReply(entry.message)) return null;
    return {
      kind: "assistant",
      id: entry.id,
      text: entry.message.text,
      hasAttachments: (entry.message.attachments?.length ?? 0) > 0,
    };
  }
  if (entry.kind === "work") {
    if (entry.entry.questionAnswer !== undefined) return { kind: "question-answer" };
    if (entry.entry.itemType === "reasoning") return { kind: "reasoning" };
    return turnItemFoldReplyEntry(entry.entry.projectedItem?.item);
  }
  return turnItemFoldReplyEntry(entry.kind === "event" ? entry.projectedItem.item : undefined);
}

interface TurnGroup {
  entries: Array<TimelineEntry>;
  /** An imported V1 turn, keyed by its prompt instead of a run. */
  runless: boolean;
  // Entry timestamps omit startup and can collapse steered turns to an instant.
  startBoundary: string | null;
  anchorEntryId: string;
  /** A restart notice that opened the turn; the fold absorbs it. */
  leadNotice: TimelineEntry | null;
  /**
   * Each steer after the turn has produced output starts a new segment at
   * this index into `entries`, so the steer sits between the work it split.
   */
  steerSegments: Array<{ startIndex: number; steer: TimelineEntry }>;
  /** Each wake run folded into this turn starts at this index into `entries`. */
  wakeSegments: Array<{ startIndex: number; runId: RunId }>;
}

/**
 * Groups each turn's output under the run it folds with. `foldRunId` picks the
 * entries that take part. Also returns the last prompt's runless key.
 */
function groupTimelineEntriesByTurn(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  foldRunId: (
    entry: TimelineEntry,
    runlessKey: RunId | null,
    responseKey: RunId | null,
  ) => RunId | null = timelineEntryFoldRunId,
  separateWakeRunIds: ReadonlySet<RunId> = new Set(),
) {
  const promptIndexByRunId = new Map<RunId, number>();
  for (const [index, entry] of timelineEntries.entries()) {
    if (!timelineEntryStartsResponse(entry)) continue;
    const runId = responseBoundaryRunId(entry);
    if (runId !== null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
  }
  const groupsByRunId = new Map<RunId, TurnGroup>();
  // Key runless responses per prompt to prevent V2 runs unfolding imported turns.
  let runlessKey: RunId | null = null;
  let responseKey: RunId | null = null;
  let pendingBoundary: {
    createdAt: string;
    anchorEntryId: string;
    leadNotice: TimelineEntry | null;
  } | null = null;
  const wakeTargetByRunId = new Map<RunId, RunId>();
  const completedWakeIds = new Set<string>();
  const wakes = createSubagentWakeMatcher();
  let previousKey: RunId | null = null;
  for (const [index, entry] of timelineEntries.entries()) {
    const wake =
      entry.kind === "work" && entry.entry.itemType === "notification" ? entry.entry : null;
    if (
      previousKey !== null &&
      wake?.runId != null &&
      wake.runId !== previousKey &&
      !separateWakeRunIds.has(wake.runId) &&
      wakes.matches(wake.projectedItem?.item, previousKey)
    ) {
      wakeTargetByRunId.set(wake.runId, previousKey);
      // The launching turn already shows the result for every matched task.
      const item = wake.projectedItem?.item;
      if (
        item?.type === "notification" &&
        item.outcome === "completed" &&
        item.source.kind === "delegated_task"
      ) {
        completedWakeIds.add(entry.id);
      }
    } else if (timelineEntryStartsResponse(entry)) {
      const nextEntry = timelineEntries[index + 1];
      pendingBoundary = nextEntry
        ? {
            createdAt: entry.createdAt,
            anchorEntryId: nextEntry.id,
            leadNotice: timelineEntryIsRestartNotice(entry) ? entry : null,
          }
        : null;
      const boundaryRunId = responseBoundaryRunId(entry);
      runlessKey = boundaryRunId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = boundaryRunId ?? runlessKey;
      previousKey = responseKey;
      continue;
    }
    if (entry.kind === "message" && timelineEntryIsSteer(entry)) {
      const ownSteerRunId = entry.message.runId ?? responseKey;
      const steerRunId =
        ownSteerRunId === null ? null : (wakeTargetByRunId.get(ownSteerRunId) ?? ownSteerRunId);
      const group = steerRunId === null ? undefined : groupsByRunId.get(steerRunId);
      if (group !== undefined && group.entries.length > 0) {
        // Back-to-back steers split once, after the last of them.
        if (group.steerSegments.at(-1)?.startIndex === group.entries.length) {
          group.steerSegments.pop();
        }
        group.steerSegments.push({ startIndex: group.entries.length, steer: entry });
      }
      continue;
    }
    const ownRunId = foldRunId(entry, runlessKey, responseKey);
    if (!ownRunId) {
      continue;
    }
    // Resumed subagents keep their position and fold with their original turn.
    const resolvedRunId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    const runId = wakeTargetByRunId.get(resolvedRunId) ?? resolvedRunId;
    if (entry.kind === "event") wakes.record(entry.projectedItem.item, runId);
    previousKey = runId;
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = {
        entries: [],
        runless: runId === runlessKey,
        startBoundary: pendingBoundary?.createdAt ?? null,
        anchorEntryId: pendingBoundary?.anchorEntryId ?? entry.id,
        leadNotice: pendingBoundary?.leadNotice ?? null,
        steerSegments: [],
        wakeSegments: [],
      };
      pendingBoundary = null;
      groupsByRunId.set(runId, group);
    }
    if (resolvedRunId !== runId && group.wakeSegments.at(-1)?.runId !== resolvedRunId) {
      group.wakeSegments.push({ startIndex: group.entries.length, runId: resolvedRunId });
    }
    group.entries.push(entry);
  }
  return { groupsByRunId, runlessKey, completedWakeIds };
}

function turnGroupIsStreaming(group: TurnGroup): boolean {
  return group.entries.some((entry) => entry.kind === "message" && entry.message.streaming);
}

/**
 * Replies the shared fold rules keep visible in settled turns, with `answerIds`. Pass the entries
 * before tool visibility filtering: hidden tools still count as work.
 */
function deriveFoldRetainedAssistantEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  separateWakeRunIds: ReadonlySet<RunId>,
  answerIds: ReadonlySet<string>,
): ReadonlySet<string> {
  // Cards and events that never fold are still work in the response they sit in.
  const { groupsByRunId } = groupTimelineEntriesByTurn(
    timelineEntries,
    (entry, runlessKey, responseKey) =>
      timelineEntryFoldRunId(entry, runlessKey) ??
      (entry.kind === "work" || entry.kind === "message" ? null : responseKey),
    separateWakeRunIds,
  );
  const retained = new Set(answerIds);
  for (const group of groupsByRunId.values()) {
    if (turnGroupIsStreaming(group)) continue;
    const steerIndexes = new Set(group.steerSegments.map((segment) => segment.startIndex));
    const wakeIndexes = new Set(group.wakeSegments.map((segment) => segment.startIndex));
    const replies: TurnFoldReplyEntry[] = [];
    for (let index = 0; index <= group.entries.length; index += 1) {
      if (steerIndexes.has(index)) replies.push({ kind: "steer" });
      if (wakeIndexes.has(index)) replies.push({ kind: "wake" });
      const entry = group.entries[index];
      const reply = entry === undefined ? null : timelineEntryToTurnFoldReplyEntry(entry);
      if (reply !== null) replies.push(reply);
    }
    for (const id of selectRetainedTurnFoldAssistantIds(replies)) retained.add(id);
  }
  return retained;
}

function deriveStandaloneTrailingWorkEntryIds(input: {
  turnGroups: ReturnType<typeof groupTimelineEntriesByTurn>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
}): ReadonlySet<string> {
  const standaloneIds = new Set<string>();
  for (const [runId, group] of input.turnGroups.groupsByRunId) {
    if (
      input.unfoldedRunIds.has(runId) ||
      (input.runlessWorkActive && runId === input.turnGroups.runlessKey) ||
      turnGroupIsStreaming(group)
    ) {
      continue;
    }
    const terminalEntryIndex = group.entries.findLastIndex(
      (entry) =>
        entry.kind === "message" && input.terminalAssistantMessageIds.has(entry.message.id),
    );
    if (terminalEntryIndex < 0) continue;
    for (let index = terminalEntryIndex + 1; index < group.entries.length; index += 1) {
      const entry = group.entries[index]!;
      if (
        entry.kind === "work" &&
        !timelineEntryIsCompaction(entry) &&
        !workEntryIsFoldableTrailingActivity(entry.entry)
      ) {
        standaloneIds.add(entry.id);
      }
    }
  }
  return standaloneIds;
}

/** Wakes that keep their own response: the one still answering, and a latest run that did not complete. */
function separateSubagentWakeRunIds(
  latestRun: TimelineLatestRun | null,
  unfoldedRunIds: ReadonlySet<RunId>,
): ReadonlySet<RunId> {
  if (latestRun === null || latestRun.status === "completed") return unfoldedRunIds;
  return new Set(unfoldedRunIds).add(latestRun.runId);
}

function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  turnGroups?: ReturnType<typeof groupTimelineEntriesByTurn>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  latestRun: TimelineLatestRun | null;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
  liveSubagentEntryIds: ReadonlySet<string>;
  retainedAssistantReplyEntryIds: ReadonlySet<string>;
}): ReadonlyMap<string, TurnFold> {
  const restartNotes = threadRestartNotes(input.timelineEntries);
  const interruptedRunIds = new Set<RunId>();
  // Interrupt events stay out of turn groups, but a stopped turn ran until its stop landed.
  const stoppedAtByRunId = new Map<RunId, string>();
  for (const entry of input.timelineEntries) {
    if (
      entry.kind === "event" &&
      entry.projectedItem.item.runId !== null &&
      (entry.projectedItem.item.type === "run_interrupt_request" ||
        entry.projectedItem.item.type === "run_interrupt_result")
    ) {
      const { runId } = entry.projectedItem.item;
      interruptedRunIds.add(runId);
      if (entry.projectedItem.item.type === "run_interrupt_result") {
        stoppedAtByRunId.set(
          runId,
          maxIsoTimestamp(stoppedAtByRunId.get(runId) ?? null, entry.createdAt) ?? entry.createdAt,
        );
      }
    }
  }
  const { groupsByRunId, runlessKey } =
    input.turnGroups ??
    groupTimelineEntriesByTurn(
      input.timelineEntries,
      undefined,
      separateSubagentWakeRunIds(input.latestRun, input.unfoldedRunIds),
    );

  const foldsByAnchorEntryId = new Map<string, TurnFold>();
  for (const [runId, group] of groupsByRunId) {
    if (
      input.unfoldedRunIds.has(runId) ||
      // A stopped run stays itemized only until a newer run starts.
      (interruptedRunIds.has(runId) &&
        (input.latestRun === null || input.latestRun.runId === runId)) ||
      (input.runlessWorkActive && runId === runlessKey)
    ) {
      continue;
    }
    if (turnGroupIsStreaming(group)) {
      continue;
    }
    const hiddenEntryIds = new Set<string>();
    const terminalEntry = group.entries.findLast(
      (entry): entry is Extract<TimelineEntry, { kind: "message" }> =>
        entry.kind === "message" && input.terminalAssistantMessageIds.has(entry.message.id),
    );
    const terminalEntryIndex = terminalEntry
      ? group.entries.indexOf(terminalEntry)
      : group.entries.length;
    // Folded dividers lose their place in the turn, so only the latest stays visible.
    const visibleCompactionId = group.entries.findLast(timelineEntryIsCompaction)?.id;
    for (const [index, entry] of group.entries.entries()) {
      if (entry === terminalEntry) {
        continue;
      }
      const isCompaction = timelineEntryIsCompaction(entry);
      const isFoldableTrailingActivity =
        entry.kind === "work" && workEntryIsFoldableTrailingActivity(entry.entry);
      if (!isCompaction && index > terminalEntryIndex && !isFoldableTrailingActivity) {
        continue;
      }
      if (
        entry.id === visibleCompactionId ||
        timelineEntryIsPersistentResourceCard(entry) ||
        input.liveSubagentEntryIds.has(entry.id) ||
        input.retainedAssistantReplyEntryIds.has(entry.id)
      ) {
        continue;
      }
      if (timelineEntryFailedItem(entry) !== null) continue;
      if (
        entry.kind === "work" &&
        entry.entry.itemType === "notification" &&
        entry.entry.runId === runId
      ) {
        continue;
      }
      if (entry.kind === "work" && entry.entry.questionAnswer !== undefined) continue;
      hiddenEntryIds.add(entry.id);
    }
    if (hiddenEntryIds.size === 0) {
      continue;
    }
    const hidesNonCompactionWork = (entries: ReadonlyArray<TimelineEntry>) =>
      entries.some((entry) => hiddenEntryIds.has(entry.id) && !timelineEntryIsCompaction(entry));
    if (!hidesNonCompactionWork(group.entries)) {
      continue;
    }

    const firstEntry = group.entries[0];
    const lastEntry = group.entries.at(-1);
    if (!firstEntry || !lastEntry) {
      continue;
    }

    const isStoppedTurn =
      interruptedRunIds.has(runId) ||
      (input.latestRun?.runId === runId && input.latestRun.status === "interrupted");
    // A turn cut short by a steer leaves trailing work entries behind its
    // terminal message — take whichever ended last. A subagent card after it was
    // spawned by background work once the turn settled, so it adds no turn time.
    const lateSubagentIds = new Set(
      group.entries.flatMap((entry, index) =>
        index > terminalEntryIndex &&
        entry.kind === "event" &&
        entry.projectedItem.item.type === "subagent"
          ? [entry.id]
          : [],
      ),
    );
    const lastTurnEntry =
      group.entries.findLast((entry) => !lateSubagentIds.has(entry.id)) ?? lastEntry;
    const stoppedAt = stoppedAtByRunId.get(runId) ?? null;
    const lastWorkEnd = timelineEntryEnd(lastTurnEntry);
    const lastEntryEnd = maxIsoTimestamp(lastWorkEnd, stoppedAt) ?? lastWorkEnd;
    const turnEnd =
      maxIsoTimestamp(terminalEntry?.message.updatedAt ?? null, lastEntryEnd) ?? lastEntryEnd;
    // Wake runs folded into this turn count their own time, not the wait before them.
    const runSpans = [
      { runId, startIndex: 0, start: group.startBoundary ?? firstEntry.createdAt },
      ...group.wakeSegments.map((segment) => ({
        ...segment,
        start: group.entries[segment.startIndex]?.createdAt ?? firstEntry.createdAt,
      })),
    ];
    const elapsedMs = runSpans.reduce<number | null>((total, span, index) => {
      const latestRun = input.latestRun;
      const nextStartIndex = runSpans[index + 1]?.startIndex;
      const spanMs =
        latestRun?.runId === span.runId && latestRun.startedAt && latestRun.completedAt
          ? computeElapsedMs(latestRun.startedAt, latestRun.completedAt)
          : computeElapsedMs(
              span.start,
              nextStartIndex === undefined
                ? turnEnd
                : (group.entries
                    .slice(span.startIndex, nextStartIndex)
                    .filter((entry) => !lateSubagentIds.has(entry.id))
                    .map(timelineEntryEnd)
                    .reduce<string | null>(maxIsoTimestamp, null) ?? span.start),
            );
      return total === null || spanMs === null ? null : total + spanMs;
    }, 0);
    const duration = elapsedMs !== null ? formatWholeSecondsDuration(elapsedMs) : null;
    const label = isStoppedTurn
      ? duration
        ? `You stopped after ${duration}`
        : "You stopped this response"
      : duration
        ? `Worked for ${duration}`
        : "Worked";

    // The top row keeps the whole turn's time, steers included. Work after a
    // steer folds under its own row below that steer, keyed apart from the run
    // so each segment opens on its own.
    const segmentHiddenIds = (entries: ReadonlyArray<TimelineEntry>) =>
      new Set(entries.flatMap((entry) => (hiddenEntryIds.has(entry.id) ? [entry.id] : [])));
    const firstSegment = group.entries.slice(0, group.steerSegments[0]?.startIndex);
    const { leadNotice } = group;
    const leadNoticeIds = leadNotice === null ? [] : [leadNotice.id];
    const anchorEntryId = leadNotice?.id ?? group.anchorEntryId;
    foldsByAnchorEntryId.set(anchorEntryId, {
      runId,
      anchorEntryId,
      createdAt: group.startBoundary ?? firstEntry.createdAt,
      hiddenEntryIds: new Set([...leadNoticeIds, ...segmentHiddenIds(firstSegment)]),
      entryIds: new Set([...leadNoticeIds, ...firstSegment.map((entry) => entry.id)]),
      label,
      restart:
        leadNotice !== null && leadNotice.id === restartNotes.carrierNoticeId
          ? { label: systemNoticeFoldLabel(leadNotice), restarts: restartNotes.restarts }
          : null,
    });
    for (const [index, { startIndex, steer }] of group.steerSegments.entries()) {
      const entries = group.entries.slice(startIndex, group.steerSegments[index + 1]?.startIndex);
      const anchorEntry = entries[0];
      if (anchorEntry === undefined || !hidesNonCompactionWork(entries)) continue;
      const segmentMs = computeElapsedMs(
        steer.createdAt,
        entries
          .filter((entry) => !lateSubagentIds.has(entry.id))
          .map(timelineEntryEnd)
          .reduce<string | null>(
            maxIsoTimestamp,
            index === group.steerSegments.length - 1 ? stoppedAt : null,
          ) ?? steer.createdAt,
      );
      foldsByAnchorEntryId.set(anchorEntry.id, {
        runId: RunId.make(`${runId}:steer:${steer.id}`),
        anchorEntryId: anchorEntry.id,
        createdAt: steer.createdAt,
        hiddenEntryIds: segmentHiddenIds(entries),
        entryIds: new Set(entries.map((entry) => entry.id)),
        label:
          segmentMs !== null
            ? `Continued for ${formatWholeSecondsDuration(segmentMs)}`
            : "Continued",
        restart: null,
      });
    }
  }
  return foldsByAnchorEntryId;
}

function attachTrailingToolGroupsToAssistant(
  rows: ReadonlyArray<MessagesTimelineRow>,
): MessagesTimelineRow[] {
  const messageRowsWithoutMeta = new Set<string>();
  const metaRowsAfterIndex = new Map<
    number,
    Extract<MessagesTimelineRow, { kind: "assistant-meta" }>
  >();

  for (const [messageIndex, row] of rows.entries()) {
    const runId = row.kind === "message" ? (row.message.runId ?? null) : null;
    if (
      row.kind !== "message" ||
      row.message.role !== "assistant" ||
      !row.showAssistantMeta ||
      runId === null
    ) {
      continue;
    }

    let lastTrailingWorkIndex = -1;
    let hasTrailingToolGroup = false;
    for (let index = messageIndex + 1; index < rows.length; index += 1) {
      const candidate = rows[index];
      if (!candidate || candidate.kind === "message") {
        break;
      }
      if (candidate.kind === "work-toggle" && candidate.runId === runId) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "event" &&
        candidate.resourceSummary &&
        candidate.projectedItem.item.runId === runId
      ) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "work" &&
        candidate.groupedEntries.some((entry) => entry.runId === runId)
      ) {
        if (
          !candidate.isExpandedToolGroup &&
          candidate.groupedEntries.some(
            (entry) =>
              workLogEntryIsToolLike(entry) ||
              (entry.projectedItem?.item.type === "error" &&
                entry.projectedItem.item.status === "failed"),
          )
        ) {
          hasTrailingToolGroup = true;
        }
        if (hasTrailingToolGroup) {
          lastTrailingWorkIndex = index;
        }
      }
    }

    if (lastTrailingWorkIndex < 0) {
      continue;
    }

    messageRowsWithoutMeta.add(row.id);
    metaRowsAfterIndex.set(lastTrailingWorkIndex, {
      kind: "assistant-meta",
      id: `assistant-meta:${row.message.id}`,
      ...(row.projectedItem === undefined ? {} : { projectedItem: row.projectedItem }),
      createdAt: rows[lastTrailingWorkIndex]?.createdAt ?? row.message.updatedAt,
      message: row.message,
      showAssistantCopyButton: row.showAssistantCopyButton,
      assistantCopyStreaming: row.assistantCopyStreaming,
    });
  }

  const result: MessagesTimelineRow[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && messageRowsWithoutMeta.has(row.id)) {
      result.push({ ...row, showAssistantMeta: false, showAssistantCopyButton: false });
    } else {
      result.push(row);
    }
    const metaRow = metaRowsAfterIndex.get(index);
    if (metaRow) {
      result.push(metaRow);
    }
  }
  return result;
}

// Hide delegation rows only when task ids identify durable child cards; prompts can repeat.
function withoutSubagentDelegationRows(entries: ReadonlyArray<TimelineEntry>) {
  const childrenByRun = new Map<RunId, Set<string>>();
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") continue;
    const item = entry.projectedItem.item;
    if (item.origin !== "app_owned" || item.runId === null) continue;
    const children = childrenByRun.get(item.runId) ?? new Set<string>();
    children.add(item.subagentId);
    childrenByRun.set(item.runId, children);
  }
  return entries.filter((entry) => {
    if (entry.kind !== "work" || workEntryDisplayIndicatesToolFailure(entry.entry)) return true;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId === null ||
      (item.status !== "running" && item.status !== "completed") ||
      resolveHoustonMcpToolDefinition(item.toolName)?.summaryAction !== "delegate"
    )
      return true;
    const output = compactDynamicToolOutput(item.output);
    if (output?.isError) return true;
    if (output?.taskId !== undefined) {
      return !childrenByRun.get(item.runId)?.has(output.taskId);
    }
    return true;
  });
}

const supersededReasoningEntries = new WeakMap<TimelineEntry, TimelineEntry>();

function settleSupersededReasoning(entries: ReadonlyArray<TimelineEntry>) {
  return entries.map((entry, index) => {
    if (
      index === entries.length - 1 ||
      entry.kind !== "work" ||
      entry.entry.itemType !== "reasoning" ||
      entry.entry.toolLifecycleStatus !== "inProgress"
    ) {
      return entry;
    }
    let settled = supersededReasoningEntries.get(entry);
    if (!settled) {
      settled = { ...entry, entry: { ...entry.entry, toolLifecycleStatus: "completed" } };
      supersededReasoningEntries.set(entry, settled);
    }
    return settled;
  });
}

function workShownAsFinalAnswerOnly(
  entry: TimelineEntry,
  pendingApprovalRequestIds: ReadonlySet<RuntimeRequestId> | undefined,
): boolean {
  if (entry.kind === "event") return entry.projectedItem.item.type !== "subagent";
  if (entry.kind !== "work") return true;
  const work = entry.entry;
  const item = work.projectedItem?.item;
  return (
    (item?.type === "approval_request" &&
      pendingApprovalRequestIds?.has(item.requestId) === true) ||
    work.questionAnswer !== undefined ||
    timelineEntryIsCompaction(entry) ||
    timelineEntryStartsResponse(entry) ||
    work.tone === "error" ||
    work.sourceActivityKind === "runtime.error" ||
    (work.itemType === "error" && work.toolLifecycleStatus !== "completed")
  );
}

function deriveInFlightSteerAnswerIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const ids = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "work" && entry.entry.itemType === "reasoning") continue;
    const reply = entry.kind === "message" && entry.message.role === "assistant" ? entry : null;
    if (candidate !== null && reply !== null) ids.add(candidate);
    candidate = null;
    if (timelineEntryIsSteer(entry)) {
      awaitingReply = true;
    } else if (entry.kind === "message" && entry.message.role === "user") {
      awaitingReply = false;
    } else if (reply !== null && awaitingReply) {
      candidate = reply.message.id;
      awaitingReply = false;
    }
  }
  return ids;
}

export function liveAnswerPreview(entries: ReadonlyArray<TimelineEntry>): string | null {
  const boundary = lastResponseBoundaryIndex(entries);
  for (let index = entries.length - 1; index > boundary; index -= 1) {
    const entry = entries[index]!;
    const text =
      entry.kind === "message" && entry.message.role === "assistant"
        ? entry.message.text
        : entry.kind === "work" && entry.entry.itemType === "reasoning"
          ? (entry.entry.detail ?? "")
          : "";
    const line = liveThoughtLine(text);
    if (line !== "") return line;
  }
  return null;
}

function runningSubagentsAtRunTail(entries: ReadonlyArray<TimelineEntry>, runId: RunId): number {
  const items: Array<OrchestrationV2ProjectedTurnItem["item"]> = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    // The run's own finished reply is the parent parking on the children, not new work.
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      !entry.message.streaming &&
      entry.message.runId === runId
    ) {
      continue;
    }
    if (entry.kind !== "event") break;
    const { item } = entry.projectedItem;
    if (item.type !== "subagent" || item.runId !== runId) break;
    items.push(item);
  }
  return countLiveSubagentTurnItems(items);
}

function timelineRowEntries(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "toolCallVisibility"
    | "revealedMessageId"
    | "isWorking"
    | "latestRun"
    | "runningRunId"
    | "pendingApprovalRequestIds"
  >,
) {
  const visibility = input.toolCallVisibility ?? "showAll";
  const entries = withoutSupersededBlankReplies(input.timelineEntries);
  let shown = entries;
  if (visibility === "zen") {
    const answering = input.isWorking && input.latestRun?.turnEnded !== true;
    const answeringRunId = answering
      ? deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null)
      : null;
    const answeringFrom = answering ? lastResponseBoundaryIndex(entries) + 1 : entries.length;
    const terminalIds = deriveTerminalAssistantMessageIds(entries);
    const steerAnswerIds = deriveInFlightSteerAnswerIds(entries);
    const completeReplyIds = completeSupersededReplyEntryIds(entries);
    const foldRetainedIds = deriveFoldRetainedAssistantEntryIds(entries, new Set(), new Set());
    shown = entries.filter((entry, index) => {
      if (entry.kind !== "message") {
        return workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds);
      }
      const { message } = entry;
      return (
        message.role !== "assistant" ||
        message.id === input.revealedMessageId ||
        steerAnswerIds.has(message.id) ||
        completeReplyIds.has(entry.id) ||
        ((terminalIds.has(message.id) || foldRetainedIds.has(entry.id)) &&
          index < answeringFrom &&
          (answeringRunId === null || message.runId !== answeringRunId))
      );
    });
  } else if (visibility !== "showAll") {
    shown = entries.filter(
      (entry) =>
        entry.kind !== "work" || !workEntryHiddenByToolCallVisibility(entry.entry, visibility),
    );
  }
  return withoutSubagentDelegationRows(settleSupersededReasoning(shown));
}

function deriveTimelineTurnFolds(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
  >,
) {
  if (input.toolCallVisibility === "zen") return new Map<string, TurnFold>();
  const timelineEntries = timelineRowEntries(input);
  const unsettledRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
  });
  return deriveTurnFolds({
    timelineEntries,
    terminalAssistantMessageIds: deriveTerminalAssistantMessageIds(timelineEntries),
    latestRun: input.latestRun ?? null,
    unfoldedRunIds: activeVisualResponseRunIds,
    runlessWorkActive: input.isWorking && input.runlessWorkActive === true,
    liveSubagentEntryIds: liveSubagentCardEntryIds(timelineEntries),
    retainedAssistantReplyEntryIds: deriveFoldRetainedAssistantEntryIds(
      input.timelineEntries,
      separateSubagentWakeRunIds(input.latestRun ?? null, activeVisualResponseRunIds),
      completeSupersededReplyEntryIds(timelineEntries),
    ),
  });
}

export function deriveMessagesTimelineRows(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
  latestRun?: TimelineLatestRun | null;
  runningRunId?: RunId | null;
  expandedRunIds?: ReadonlySet<RunId>;
  /** Child threads waiting on the user; their lines stay in view. */
  subagentRequests?: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  expandedAttemptIds?: ReadonlySet<RunAttemptId>;
  expandedWorkGroupIds?: ReadonlySet<string>;
  isWorking: boolean;
  /** Native subagent work has no app run; runless entries form the live response. */
  runlessWorkActive?: boolean;
  activeTurnStartedAt?: string | null;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  supportsConversationRollback: boolean;
  threadStartCheckpointReady?: boolean;
  availableRevertTurnCounts?: ReadonlySet<number> | undefined;
  worktreeSetup?: WorktreeSetupSnapshot | null;
  toolCallVisibility?: ToolCallVisibility;
  revealedMessageId?: MessageId | null;
}): MessagesTimelineRow[] {
  const timelineEntries = timelineRowEntries(input);
  const isPendingApproval = (entry: WorkLogEntry) => {
    const item = entry.projectedItem?.item;
    return (
      item?.type === "approval_request" &&
      input.pendingApprovalRequestIds?.has(item.requestId) === true
    );
  };
  const turnDiffSummaryByAssistantMessageId = new Map<MessageId, TurnDiffSummary>();
  for (const summary of input.turnDiffSummaries) {
    if (summary.assistantMessageId) {
      turnDiffSummaryByAssistantMessageId.set(summary.assistantMessageId, summary);
    }
  }
  const unsettledRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  const revertTurnCountByUserMessageId = input.supportsConversationRollback
    ? deriveRevertTurnCountByUserMessageId({
        timelineEntries: input.timelineEntries,
        checkpoints: input.turnDiffSummaries,
        threadStartCheckpointReady: input.threadStartCheckpointReady === true,
        unsettledRunId,
        availableRevertTurnCounts: input.availableRevertTurnCounts,
      })
    : new Map<MessageId, number>();
  const nextRows: MessagesTimelineRow[] = [];
  const terminalAssistantMessageIds = deriveTerminalAssistantMessageIds(timelineEntries);
  const failedRunIds = failedTimelineRunIds(timelineEntries, input.latestRun ?? null);
  const liveSubagentEntryIds = liveSubagentCardEntryIds(timelineEntries);
  const completeSupersededReplyIds = completeSupersededReplyEntryIds(timelineEntries);
  const supersededFoldsByAnchorEntryId = deriveSupersededAttemptFolds(
    timelineEntries,
    failedRunIds,
    liveSubagentEntryIds,
    completeSupersededReplyIds,
  );
  const supersededWorkItemIds = new Set(
    [...supersededFoldsByAnchorEntryId.values()].flatMap((fold) => fold.deferredWorkItemIds),
  );
  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries: timelineEntries,
    unsettledRunId,
    isWorking: input.isWorking,
  });
  const runlessWorkActive = input.isWorking && input.runlessWorkActive === true;
  const separateWakeRunIds = separateSubagentWakeRunIds(
    input.latestRun ?? null,
    activeVisualResponseRunIds,
  );
  const turnGroups =
    input.toolCallVisibility === "zen"
      ? null
      : groupTimelineEntriesByTurn(timelineEntries, undefined, separateWakeRunIds);
  const foldsByAnchorEntryId =
    turnGroups === null
      ? new Map<string, TurnFold>()
      : deriveTurnFolds({
          timelineEntries: timelineEntries,
          turnGroups,
          terminalAssistantMessageIds,
          latestRun: input.latestRun ?? null,
          unfoldedRunIds: activeVisualResponseRunIds,
          runlessWorkActive,
          liveSubagentEntryIds,
          retainedAssistantReplyEntryIds: deriveFoldRetainedAssistantEntryIds(
            input.timelineEntries,
            separateWakeRunIds,
            completeSupersededReplyIds,
          ),
        });
  const standaloneTrailingWorkEntryIds =
    turnGroups === null
      ? new Set<string>()
      : deriveStandaloneTrailingWorkEntryIds({
          turnGroups,
          terminalAssistantMessageIds,
          unfoldedRunIds: activeVisualResponseRunIds,
          runlessWorkActive,
        });
  const timelineEntryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
  const collapsedEntryIds = new Set(turnGroups?.completedWakeIds);
  const collapsedFoldMemberIds = new Set<string>();
  for (const fold of foldsByAnchorEntryId.values()) {
    if (!input.expandedRunIds?.has(fold.runId)) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedEntryIds.add(entryId);
      }
      for (const entryId of fold.entryIds) {
        collapsedFoldMemberIds.add(entryId);
      }
    }
  }
  const collapsedSupersededEntryIds = new Set<string>();
  for (const fold of supersededFoldsByAnchorEntryId.values()) {
    if (!input.expandedAttemptIds?.has(fold.attemptId)) {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedSupersededEntryIds.add(entryId);
      }
    }
  }
  if (input.pendingApprovalRequestIds?.size) {
    for (const entry of timelineEntries) {
      if (entry.kind === "work" && isPendingApproval(entry.entry)) {
        collapsedEntryIds.delete(entry.id);
        collapsedSupersededEntryIds.delete(entry.id);
      }
    }
  }
  const runIdIsActiveResponse = (runId: RunId | null | undefined) =>
    runId == null ? runlessWorkActive : activeVisualResponseRunIds.has(runId);
  const workEntryIsInActiveRun = (entry: WorkLogEntry) =>
    input.isWorking &&
    entry.toolLifecycleStatus === "inProgress" &&
    (entry.runId == null ? runlessWorkActive : entry.runId === unsettledRunId);

  const activeTurnHeaderIndex = input.isWorking
    ? lastResponseBoundaryIndex(timelineEntries) + 1
    : timelineEntries.length;

  const agentDisclosures = new Map<string, AgentDisclosure>();
  const agentsByRun = new Map<RunId, TurnAgents>();
  let workingAgents: Extract<MessagesTimelineRow, { kind: "working" }>["agents"];
  for (const [runId, group] of turnGroups?.groupsByRunId ?? []) {
    const active =
      input.isWorking &&
      (runId === unsettledRunId || (runlessWorkActive && turnGroups?.runlessKey === runId));
    const agentIds: string[] = [];
    const running: string[] = [];
    const settled: string[] = [];
    const items: Array<OrchestrationV2ProjectedTurnItem["item"]> = [];
    for (const entry of group.entries) {
      if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") continue;
      const item = entry.projectedItem.item;
      agentIds.push(entry.id);
      items.push(item);
      const isLive = isLiveSubagentTurnItem(item);
      if (
        item.status === "failed" ||
        item.status === "waiting" ||
        (item.childThreadId && input.subagentRequests?.has(item.childThreadId))
      ) {
        collapsedEntryIds.delete(entry.id);
        collapsedSupersededEntryIds.delete(entry.id);
        continue;
      }
      if (!collapsedEntryIds.has(entry.id) && !collapsedSupersededEntryIds.has(entry.id)) {
        (isLive ? running : settled).push(entry.id);
      }
    }
    if (agentIds.length === 0) continue;
    const groupId = `collapsed-work:${runId}`;
    const collapsed = active && input.expandedWorkGroupIds?.has(groupId);
    const agents = { running: countLiveSubagentTurnItems(items) };
    if (active) workingAgents = { ...agents, groupId, expanded: !collapsed };
    else agentsByRun.set(runId, agents);
    const count = running.length + settled.length - INLINE_AGENT_LIMIT;
    const listId = `agents:${runId}`;
    const expanded = input.expandedWorkGroupIds?.has(listId) ?? false;
    if (collapsed || (count > 0 && !expanded)) {
      for (const id of [...running, ...settled].slice(collapsed ? 0 : INLINE_AGENT_LIMIT)) {
        collapsedEntryIds.add(id);
      }
    }
    if (!collapsed && count > 0) {
      const last = agentIds.findLast(
        (id) => !collapsedEntryIds.has(id) && !collapsedSupersededEntryIds.has(id),
      );
      if (last) agentDisclosures.set(last, { groupId: listId, count, expanded });
    }
    if (collapsed) {
      for (const entry of group.entries) {
        if (
          entry.kind === "work" &&
          !workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds) &&
          !workEntryDisplayIndicatesToolFailure(entry.entry)
        )
          collapsedEntryIds.add(entry.id);
      }
    }
  }

  const isStandaloneNotification = (entry: WorkLogEntry) =>
    entry.itemType === "notification" &&
    !(
      input.isWorking &&
      runIdIsActiveResponse(entry.runId) &&
      isCommandCompletion(entry.structuredPayload)
    );

  const activeToolEntries: Array<Extract<TimelineEntry, { kind: "work" }>> = [];
  if (
    input.isWorking &&
    workingAgents?.expanded !== false &&
    (unsettledRunId !== null || runlessWorkActive)
  ) {
    let tailAttemptId: string | null | undefined;
    for (let index = timelineEntries.length - 1; index >= activeTurnHeaderIndex; index -= 1) {
      const entry = timelineEntries[index]!;
      if (
        entry.kind !== "work" ||
        entry.entry.tone === "error" ||
        entry.entry.sourceActivityKind === "runtime.error" ||
        entry.entry.itemType === "system_notice" ||
        isStandaloneNotification(entry.entry) ||
        entry.entry.itemType === "todo_list" ||
        entry.entry.questionAnswer !== undefined ||
        isPendingApproval(entry.entry) ||
        !runIdIsActiveResponse(entry.entry.runId) ||
        entry.entry.sourceActivityKind === "context-compaction" ||
        collapsedEntryIds.has(entry.id) ||
        collapsedSupersededEntryIds.has(entry.id) ||
        foldsByAnchorEntryId.has(entry.id) ||
        supersededFoldsByAnchorEntryId.has(entry.id)
      ) {
        break;
      }
      if (tailAttemptId === undefined) {
        tailAttemptId = entry.attempt?.id ?? null;
      } else if ((entry.attempt?.id ?? null) !== tailAttemptId) {
        break;
      }
      activeToolEntries.push(entry);
    }
  }
  activeToolEntries.reverse();
  const visibleActiveToolEntries = activeToolEntries.filter((entry) =>
    workEntryIsVisibleInGroup(entry.entry, true),
  );
  const activeWorkAnchor = activeToolEntries[0];
  const latestVisibleToolEntry = visibleActiveToolEntries.findLast(
    (entry) => entry.entry.itemType !== "notification",
  );
  const latestRunningToolEntry = latestRunningWork(visibleActiveToolEntries, ({ entry }) =>
    workEntryIsActiveTurnActivity(entry) ? entry : null,
  );
  const latestToolKeepsActivityLive =
    latestRunningToolEntry !== undefined ||
    (latestVisibleToolEntry !== undefined &&
      workEntryIndicatesToolSuccess(latestVisibleToolEntry.entry) &&
      !input.pendingApprovalRequestIds?.size);
  const latestToolFailed =
    latestRunningToolEntry === undefined &&
    latestVisibleToolEntry !== undefined &&
    latestVisibleToolEntry.entry.toolLifecycleStatus !== "declined" &&
    workEntryDisplayIndicatesToolFailure(latestVisibleToolEntry.entry);

  const latestThoughtEntry = visibleActiveToolEntries.findLast(
    (entry) => entry.entry.itemType === "reasoning" && (entry.entry.detail?.trim() ?? "") !== "",
  );
  const activeWorkPlacementEntryId = latestVisibleToolEntry?.id;
  const activeWorkRow =
    activeWorkAnchor && latestVisibleToolEntry && !latestToolFailed
      ? (() => {
          const groupId = workGroupId(activeWorkAnchor.id);
          return {
            kind: "work-live" as const,
            id: latestToolKeepsActivityLive
              ? LIVE_ACTIVITY_ROW_ID
              : `work-live:${activeWorkAnchor.id}`,
            createdAt: activeWorkAnchor.createdAt,
            entry: (latestRunningToolEntry ?? latestVisibleToolEntry).entry,
            groupedEntries: visibleActiveToolEntries.map((entry) => entry.entry),
            groupId,
            expanded: input.expandedWorkGroupIds?.has(groupId) ?? false,
            active: latestToolKeepsActivityLive,
            ...(latestThoughtEntry ? { thought: latestThoughtEntry.entry } : {}),
          };
        })()
      : null;
  const activeWorkEntryIds = new Set(
    activeWorkRow !== null || latestToolFailed ? activeToolEntries.map((entry) => entry.id) : [],
  );
  // A bare `/compact` turn is the compaction itself: one compaction row stands in for its prompt
  // and working indicator, from the moment the turn starts. Likewise an answered "compact before
  // continuing?" question folds into the compaction it asked for.
  const compactionRuns = new Map<RunId, OrchestrationV2IdleCompaction | undefined>();
  const compactionReasons = new Map<RunId, OrchestrationV2CompactionReason>();
  const compactedRunIds = new Set<RunId>();
  const pendingResumeCompactionAgeByRunId = new Map<RunId, string>();
  const resumeCompactionAgeByEntryId = new Map<string, string>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      compactionRuns.set(entry.message.runId, idleCompactionOf(entry.message));
      if (entry.message.compactionReason !== undefined) {
        compactionReasons.set(entry.message.runId, entry.message.compactionReason);
      }
    } else if (entry.kind === "work" && entry.entry.runId) {
      if (timelineEntryIsCompaction(entry)) {
        compactedRunIds.add(entry.entry.runId);
        const age = pendingResumeCompactionAgeByRunId.get(entry.entry.runId);
        if (age !== undefined) {
          resumeCompactionAgeByEntryId.set(entry.id, age);
          pendingResumeCompactionAgeByRunId.delete(entry.entry.runId);
        }
      }
      const age = entry.entry.questionAnswer
        ? claudeResumeCompactionAge(entry.entry.questionAnswer)
        : null;
      if (age !== null) pendingResumeCompactionAgeByRunId.set(entry.entry.runId, age);
    }
  }
  const compactionTitle = (
    runId: RunId | null | undefined,
    entryId: string,
    compaction: Extract<OrchestrationV2TurnItem, { type: "compaction" }> | undefined,
  ): { readonly title?: string; readonly replacesTokenCounts: boolean } => {
    if (runId != null) {
      const reason = compactionReasons.get(runId);
      if (reason !== undefined) {
        return {
          title: compactionReasonTitle(reason, compaction?.beforeTokenCount),
          replacesTokenCounts: true,
        };
      }
      if (compactionRuns.has(runId)) {
        const idle = compactionRuns.get(runId);
        if (idle !== undefined) {
          return { title: IDLE_COMPACTION_TITLES[idle], replacesTokenCounts: false };
        }
      }
      const age = resumeCompactionAgeByEntryId.get(entryId);
      if (age !== undefined) {
        return { title: `Context compacted after ${age} idle`, replacesTokenCounts: false };
      }
      // A legacy `/compact` someone asked for keeps its older title, never a provider one.
      if (compactionRuns.has(runId)) return { replacesTokenCounts: false };
    }
    const title = compaction === undefined ? undefined : providerCompactionTitle(compaction);
    return title === undefined
      ? { replacesTokenCounts: false }
      : { title, replacesTokenCounts: true };
  };
  const activeCompactionEntry = timelineEntries.find(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> =>
      timelineEntryIsCompaction(entry) &&
      entry.kind === "work" &&
      workEntryIsInActiveRun(entry.entry),
  );
  const activeRunIsCompaction =
    input.isWorking && unsettledRunId !== null && compactionRuns.has(unsettledRunId);
  // The item can finish before its run settles; only other work should keep activity visible.
  const compactionRunFinished =
    activeRunIsCompaction &&
    compactedRunIds.has(unsettledRunId) &&
    activeCompactionEntry === undefined;
  const compactionOnlyRunFinished =
    compactionRunFinished &&
    !timelineEntries.some(
      (entry) =>
        timelineEntryRunId(entry) === unsettledRunId &&
        !timelineEntryIsCompaction(entry) &&
        !(entry.kind === "message" && isCompactionCommandMessage(entry.message)),
    );
  const runningCompactionRunId =
    activeRunIsCompaction && !compactionRunFinished ? unsettledRunId : null;
  // Compacting on return holds back the message the user just sent, so the working row says why
  // it is waiting. Any other compaction shows only its live divider, never both.
  const compactsOnReturn =
    runningCompactionRunId !== null && compactionRuns.get(runningCompactionRunId) === "onReturn";
  // The question is answered mid-turn, so the row times this compaction, not the turn.
  const resumeCompactionEntry =
    activeCompactionEntry?.entry.runId != null &&
    resumeCompactionAgeByEntryId.has(activeCompactionEntry.id)
      ? activeCompactionEntry
      : undefined;
  const activeCompactionRunId = compactsOnReturn
    ? runningCompactionRunId
    : (resumeCompactionEntry?.entry.runId ?? null);
  // A system notice that opened the running turn shows on the working row, not as its own row.
  const runningLeadNotice =
    input.isWorking && activeTurnHeaderIndex > 0
      ? timelineEntries[activeTurnHeaderIndex - 1]
      : undefined;
  const runningLeadNoticeId =
    runningLeadNotice !== undefined &&
    timelineEntryIsRestartNotice(runningLeadNotice) &&
    !foldsByAnchorEntryId.has(runningLeadNotice.id)
      ? runningLeadNotice.id
      : null;
  const endedRunId = input.latestRun?.turnEnded === true ? input.latestRun.runId : null;
  const zenAnswerLanded =
    input.toolCallVisibility === "zen" &&
    endedRunId !== null &&
    timelineEntries.findLastIndex((entry) => timelineEntryRunId(entry) === endedRunId) >=
      activeTurnHeaderIndex;
  const appendWorkingRow = () => {
    if (compactionOnlyRunFinished || zenAnswerLanded) return;
    if (runningCompactionRunId !== null && activeCompactionRunId === null) return;
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      ...(workingAgents ? { agents: workingAgents } : {}),
      createdAt:
        (compactsOnReturn ? undefined : resumeCompactionEntry?.entry.createdAt) ??
        input.activeTurnStartedAt ??
        null,
      ...(activeCompactionRunId !== null ? { compacting: true as const } : {}),
      ...(runningLeadNotice !== undefined && runningLeadNoticeId !== null
        ? {
            notice: {
              label: systemNoticeFoldLabel(runningLeadNotice),
              text: runningLeadNotice.kind === "work" ? runningLeadNotice.entry.label : "",
              restarts: threadRestartNotes(timelineEntries).restarts,
            },
          }
        : {}),
    });
  };
  let hasActivityRow = false;
  let lastCompactionRunId: RunId | null = null;
  const hasActiveCompaction =
    activeCompactionEntry !== undefined || (activeRunIsCompaction && !compactionRunFinished);
  const appendActiveWorkRows = () => {
    if (activeWorkRow === null) return;
    nextRows.push(activeWorkRow);
    hasActivityRow ||= activeWorkRow.active;
    if (activeWorkRow.expanded) {
      nextRows.push(
        expandedWorkGroupRow(
          activeWorkRow.groupId,
          activeWorkRow.createdAt,
          activeWorkRow.groupedEntries,
        ),
      );
    }
    nextRows.push(
      ...viewedImagesRows(
        activeWorkRow.groupId,
        activeWorkRow.createdAt,
        activeWorkRow.groupedEntries,
      ),
    );
  };

  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) {
      continue;
    }
    if (input.isWorking && index === activeTurnHeaderIndex) {
      appendWorkingRow();
    }

    if (timelineEntry.id === activeWorkPlacementEntryId) {
      appendActiveWorkRows();
    }

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id);
    if (turnFold) {
      const deferredWorkItemIds = [...turnFold.entryIds].flatMap((entryId) => {
        const entry = timelineEntryById.get(entryId);
        return entry?.kind === "work" &&
          entry.entry.projectedItem?.item.deferredWork &&
          !supersededWorkItemIds.has(String(entry.entry.projectedItem.sourceItemId))
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [];
      });
      nextRows.push({
        kind: "turn-fold",
        id: `turn-fold:${turnFold.runId}`,
        ...(deferredWorkItemIds.length > 0 ? { deferredWorkItemIds } : {}),
        createdAt: turnFold.createdAt,
        runId: turnFold.runId,
        label: turnFold.label,
        agents: agentsByRun.get(turnFold.runId),
        ...(turnFold.restart ? { restart: turnFold.restart } : {}),
        expanded: input.expandedRunIds?.has(turnFold.runId) ?? false,
      });
    }

    // A stopped compaction's own divider already says it stopped.
    if (
      timelineEntry.kind === "event" &&
      (timelineEntry.projectedItem.item.type === "run_interrupt_request" ||
        (timelineEntry.projectedItem.item.type === "run_interrupt_result" &&
          timelineEntry.projectedItem.item.runId !== null &&
          compactionRuns.has(timelineEntry.projectedItem.item.runId) &&
          compactedRunIds.has(timelineEntry.projectedItem.item.runId)))
    ) {
      continue;
    }

    if (collapsedEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (timelineEntry.id === runningLeadNoticeId) {
      continue;
    }

    const supersededFold = supersededFoldsByAnchorEntryId.get(timelineEntry.id);
    if (supersededFold) {
      nextRows.push({
        kind: "attempt-fold",
        deferredWorkItemIds: supersededFold.deferredWorkItemIds,
        id: `attempt-fold:${supersededFold.attemptId}`,
        createdAt: supersededFold.createdAt,
        runId: supersededFold.runId,
        attemptId: supersededFold.attemptId,
        label: "Superseded attempt",
        expanded: input.expandedAttemptIds?.has(supersededFold.attemptId) ?? false,
      });
    }

    if (collapsedSupersededEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (activeWorkEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.sourceActivityKind === "context-compaction"
    ) {
      const active = workEntryIsInActiveRun(timelineEntry.entry);
      if (
        active &&
        activeCompactionRunId !== null &&
        timelineEntry.entry.runId === activeCompactionRunId
      )
        continue;
      const compaction = timelineEntry.entry.structuredPayload;
      const compactionItem = compaction?.type === "compaction" ? compaction : undefined;
      const compactionRunId = timelineEntry.entry.runId;
      const { title, replacesTokenCounts } = compactionTitle(
        compactionRunId,
        timelineEntry.id,
        compactionItem,
      );
      const reason = compactionRunId == null ? undefined : compactionRuns.get(compactionRunId);
      const failed = compactionItem?.status === "failed";
      const failure = failed ? compactionItem.summary?.trim() || undefined : undefined;
      const compactionRow: MessagesTimelineRow = {
        kind: "context-compaction",
        id: timelineEntry.id,
        ...(title ? { title } : {}),
        ...(failed ? { failed: true } : {}),
        ...(failure ? { failure } : {}),
        createdAt: timelineEntry.createdAt,
        label: active && reason ? IDLE_COMPACTING_LABELS[reason] : timelineEntry.entry.label,
        tokenCounts:
          replacesTokenCounts || compactionItem === undefined
            ? null
            : contextCompactionTokenCounts(compactionItem),
        active,
      };
      const previousRow = nextRows.at(-1);
      // Back-to-back compactions of one run say one thing; a failed one keeps its own line.
      if (
        previousRow?.kind === "context-compaction" &&
        !previousRow.failed &&
        lastCompactionRunId === (compactionRunId ?? null)
      ) {
        nextRows[nextRows.length - 1] = compactionRow;
      } else {
        nextRows.push(compactionRow);
      }
      lastCompactionRunId = compactionRunId ?? null;
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.runId != null &&
      compactedRunIds.has(timelineEntry.entry.runId) &&
      timelineEntry.entry.questionAnswer !== undefined &&
      claudeResumeCompactionAge(timelineEntry.entry.questionAnswer) !== null
    ) {
      continue;
    }

    if (timelineEntry.kind === "work") {
      if (
        isPendingApproval(timelineEntry.entry) ||
        (timelineEntry.entry.itemType === "error" &&
          timelineEntry.entry.toolLifecycleStatus === "failed") ||
        timelineEntry.entry.tone === "error" ||
        timelineEntry.entry.sourceActivityKind === "runtime.error" ||
        timelineEntry.entry.itemType === "system_notice" ||
        isStandaloneNotification(timelineEntry.entry) ||
        timelineEntry.entry.itemType === "todo_list" ||
        timelineEntry.entry.questionAnswer !== undefined
      ) {
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          groupedEntries: [timelineEntry.entry],
          isExpandedToolGroup: false,
        });
        continue;
      }
      const groupedEntries = [timelineEntry.entry];
      let cursor = index + 1;
      if (!standaloneTrailingWorkEntryIds.has(timelineEntry.id)) {
        while (cursor < timelineEntries.length && cursor !== activeTurnHeaderIndex) {
          const nextEntry = timelineEntries[cursor];
          if (
            !nextEntry ||
            nextEntry.kind !== "work" ||
            standaloneTrailingWorkEntryIds.has(nextEntry.id) ||
            nextEntry.entry.sourceActivityKind === "context-compaction" ||
            (nextEntry.entry.itemType === "error" &&
              nextEntry.entry.toolLifecycleStatus === "failed") ||
            nextEntry.entry.tone === "error" ||
            nextEntry.entry.sourceActivityKind === "runtime.error" ||
            nextEntry.entry.itemType === "system_notice" ||
            isStandaloneNotification(nextEntry.entry) ||
            nextEntry.entry.itemType === "todo_list" ||
            nextEntry.entry.questionAnswer !== undefined ||
            isPendingApproval(nextEntry.entry) ||
            activeWorkEntryIds.has(nextEntry.id) ||
            collapsedEntryIds.has(nextEntry.id) ||
            collapsedSupersededEntryIds.has(nextEntry.id) ||
            foldsByAnchorEntryId.has(nextEntry.id) ||
            supersededFoldsByAnchorEntryId.has(nextEntry.id) ||
            (nextEntry.entry.runId ?? null) !== (timelineEntry.entry.runId ?? null) ||
            nextEntry.attempt?.id !== timelineEntry.attempt?.id
          ) {
            break;
          }
          groupedEntries.push(nextEntry.entry);
          cursor += 1;
        }
      }
      const visibleGroupedEntries = groupedEntries.filter((entry) =>
        workEntryIsVisibleInGroup(
          entry,
          workEntryIsInActiveRun(entry) ||
            (entry.toolLifecycleStatus === "inProgress" &&
              entry.runId != null &&
              entry.runId !== unsettledRunId &&
              failedRunIds.has(entry.runId)),
        ),
      );
      if (visibleGroupedEntries.length > 0) {
        const latestActiveToolEntry = latestRunningWork(visibleGroupedEntries, (entry) =>
          workEntryIsInActiveRun(entry) ? entry : null,
        );
        if (latestActiveToolEntry !== undefined) {
          const groupId = workGroupId(timelineEntry.id);
          const expanded = input.expandedWorkGroupIds?.has(groupId) ?? false;
          nextRows.push({
            kind: "work-live",
            id: `work-live:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            entry: latestActiveToolEntry,
            groupedEntries: visibleGroupedEntries,
            groupId,
            expanded,
            active: true,
          });
          hasActivityRow = true;
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(groupId, timelineEntry.createdAt, visibleGroupedEntries),
            );
          }
        } else if (
          visibleGroupedEntries.length === 1 &&
          (workLogEntryIsToolLike(visibleGroupedEntries[0]!) ||
            visibleGroupedEntries[0]!.itemType === "notification")
        ) {
          const singleEntry = visibleGroupedEntries[0]!;
          const displayLabel =
            toolGroupAction(singleEntry) === "edit" && !workEntryFileAction(singleEntry)
              ? summarizeToolGroup(visibleGroupedEntries).summary
              : singleToolCallLabel(singleEntry);
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: visibleGroupedEntries,
            isExpandedToolGroup: false,
            ...(displayLabel === undefined ? {} : { displayLabel }),
          });
        } else {
          const groupId = workGroupId(timelineEntry.id);
          const expanded = input.expandedWorkGroupIds?.has(groupId) ?? false;
          const summaryKind = toolGroupSummaryKind(visibleGroupedEntries);
          const primarySourceEntry = visibleGroupedEntries.find(
            (entry) => entry.toolSource !== undefined,
          );
          const primarySourceKey = primarySourceEntry?.toolSource?.key;
          const primarySourceIcon = primarySourceKey
            ? (visibleGroupedEntries.find(
                (entry) =>
                  entry.toolSource?.key === primarySourceKey && entry.toolIcon !== undefined,
              )?.toolIcon ?? primarySourceEntry?.toolSource?.icon)
            : undefined;
          const groupToolSurface =
            primarySourceEntry?.toolSurface ??
            visibleGroupedEntries.findLast((entry) => entry.toolSurface !== undefined)?.toolSurface;
          const groupToolIcon =
            primarySourceIcon ??
            visibleGroupedEntries.findLast((entry) => entry.toolIcon !== undefined)?.toolIcon;
          const latestToolEntry = visibleGroupedEntries.findLast(workLogEntryIsToolLike);
          const singleEntry =
            visibleGroupedEntries.length === 1 ? (visibleGroupedEntries[0] ?? null) : null;
          nextRows.push({
            kind: "work-toggle",
            id: `work-toggle:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            runId: timelineEntry.entry.runId ?? null,
            groupId,
            hiddenCount: visibleGroupedEntries.length,
            expanded,
            summary:
              singleEntry !== null && !workLogEntryIsToolLike(singleEntry)
                ? singleEntry.label
                : summarizeToolGroup(visibleGroupedEntries).summary,
            summaryKind,
            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),
            ...(groupToolIcon ? { toolIcon: groupToolIcon } : {}),
            hasFailure:
              latestToolEntry !== undefined &&
              workEntryDisplayIndicatesToolFailure(latestToolEntry),
          });
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(groupId, timelineEntry.createdAt, visibleGroupedEntries),
            );
          }
        }
        nextRows.push(
          ...viewedImagesRows(
            workGroupId(timelineEntry.id),
            timelineEntry.createdAt,
            visibleGroupedEntries,
          ),
        );
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "workflow") {
      nextRows.push({
        kind: "workflow",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        item: timelineEntry.item,
      });
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "html-render") {
      nextRows.push({
        kind: "html-render",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        htmlRender: timelineEntry.htmlRender,
      });
      continue;
    }

    if (timelineEntry.kind === "mcp-app") {
      nextRows.push({
        kind: "mcp-app",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        sourceThreadId: timelineEntry.sourceThreadId,
        itemId: timelineEntry.itemId,
        revision: timelineEntry.revision,
        mcpApp: timelineEntry.mcpApp,
      });
      continue;
    }

    if (timelineEntry.kind === "event") {
      const previous = nextRows.at(-1);
      if (
        timelineEntry.projectedItem.item.type === "subagent" &&
        previous?.kind === "event" &&
        previous.projectedItem.item.type === "subagent" &&
        previous.projectedItem.item.runId === timelineEntry.projectedItem.item.runId &&
        previous.projectedItem.item.providerTurnId ===
          timelineEntry.projectedItem.item.providerTurnId
      ) {
        nextRows[nextRows.length - 1] = {
          ...previous,
          agentDisclosure: agentDisclosures.get(timelineEntry.id),
          subagents: [
            ...(previous.subagents ?? [previous.projectedItem]),
            timelineEntry.projectedItem,
          ],
        };
        continue;
      }
      nextRows.push({
        kind: "event",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        projectedItem: timelineEntry.projectedItem,
        agentDisclosure: agentDisclosures.get(timelineEntry.id),
      });
      continue;
    }

    const compactionRunId = timelineEntry.message.runId;
    const compactionRun =
      compactionRunId !== null && isCompactionCommandMessage(timelineEntry.message);
    if (compactionRun) {
      if (!compactedRunIds.has(compactionRunId) && compactionRunId !== activeCompactionRunId) {
        const pending = compactionRunId === runningCompactionRunId;
        const reason = compactionRuns.get(compactionRunId);
        const compactionReason = compactionReasons.get(compactionRunId);
        nextRows.push({
          kind: "context-compaction",
          id: `compaction:${compactionRunId}`,
          createdAt: timelineEntry.createdAt,
          ...(!pending && compactionReason !== undefined
            ? { title: compactionReasonTitle(compactionReason, undefined) }
            : {}),
          label: pending
            ? reason
              ? IDLE_COMPACTING_LABELS[reason]
              : "Compacting context"
            : "Context compaction",
          tokenCounts: null,
          active: pending,
        });
        lastCompactionRunId = compactionRunId;
      }
      continue;
    }

    const assistantResponseStillInProgress =
      timelineEntry.message.role === "assistant" &&
      runIdIsActiveResponse(timelineEntry.message.runId);

    const showAssistantMeta =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id) &&
      !assistantResponseStillInProgress;

    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message: timelineEntry.message,
      ...(timelineEntry.projectedItem === undefined
        ? {}
        : { projectedItem: timelineEntry.projectedItem }),
      showAssistantMeta,
      showAssistantCopyButton: showAssistantMeta,
      assistantCopyStreaming: timelineEntry.message.streaming || assistantResponseStillInProgress,
      assistantTurnDiffSummary:
        timelineEntry.message.role === "assistant"
          ? turnDiffSummaryByAssistantMessageId.get(timelineEntry.message.id)
          : undefined,
      revertTurnCount:
        timelineEntry.message.role === "user"
          ? revertTurnCountByUserMessageId.get(timelineEntry.message.id)
          : undefined,
    });
  }

  const setupHandedOff =
    input.worktreeSetup !== null &&
    input.worktreeSetup !== undefined &&
    worktreeSetupAgentStarted(input.worktreeSetup) &&
    input.latestRun?.startedAt != null;
  const setupOwnsWorkingSlot =
    !setupHandedOff &&
    (input.worktreeSetup?.phase === "running" || input.worktreeSetup?.phase === "done");
  if (input.worktreeSetup && (!setupHandedOff || input.worktreeSetup.phase !== "running")) {
    const setupRow = {
      kind: "worktree-setup",
      id: WORKTREE_SETUP_ROW_ID,
      createdAt: input.worktreeSetup.startedAt,
      snapshot: input.worktreeSetup,
      embedded: setupHandedOff,
    } as const;
    const firstUserRowIndex = nextRows.findIndex(
      (row) => row.kind === "message" && row.message.role === "user",
    );
    const workingRowIndex = setupOwnsWorkingSlot
      ? nextRows.findIndex((row) => row.kind === "working")
      : -1;
    if (workingRowIndex >= 0) {
      nextRows.splice(workingRowIndex + 1, 0, setupRow);
    } else {
      const insertAt = firstUserRowIndex >= 0 ? firstUserRowIndex + 1 : nextRows.length;
      nextRows.splice(
        insertAt,
        0,
        ...(setupOwnsWorkingSlot
          ? [
              {
                kind: "working",
                id: "working-indicator-row",
                createdAt: input.worktreeSetup.startedAt,
              } as const,
              setupRow,
            ]
          : [setupRow]),
      );
    }
  }

  const latestTimelineEntry = timelineEntries.at(-1);
  const replyIsStreaming =
    latestTimelineEntry?.kind === "message" &&
    latestTimelineEntry.message.role === "assistant" &&
    latestTimelineEntry.message.streaming;
  const hasWorkingRow = nextRows.some((row) => row.kind === "working");
  if (input.isWorking && !hasWorkingRow && activeTurnHeaderIndex === timelineEntries.length) {
    appendWorkingRow();
  }
  if (
    input.isWorking &&
    input.latestRun?.turnEnded !== true &&
    workingAgents?.expanded !== false &&
    !replyIsStreaming &&
    !setupOwnsWorkingSlot &&
    !hasActiveCompaction &&
    !compactionOnlyRunFinished &&
    (latestToolFailed || (!hasActivityRow && !input.pendingApprovalRequestIds?.size))
  ) {
    const failedGroupAnchor = latestToolFailed ? activeWorkAnchor : undefined;
    if (failedGroupAnchor) {
      const groupId = workGroupId(failedGroupAnchor.id);
      const expanded = input.expandedWorkGroupIds?.has(groupId) ?? false;
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        groupId,
        expanded,
      });
      const groupedEntries = visibleActiveToolEntries.map((entry) => entry.entry);
      if (expanded) {
        nextRows.push(expandedWorkGroupRow(groupId, failedGroupAnchor.createdAt, groupedEntries));
      }
      nextRows.push(...viewedImagesRows(groupId, failedGroupAnchor.createdAt, groupedEntries));
    } else {
      const waitingOn =
        unsettledRunId === null
          ? 0
          : runningSubagentsAtRunTail(
              withoutSubagentDelegationRows(input.timelineEntries),
              unsettledRunId,
            );
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        ...(waitingOn > 0 ? { label: waitingOnSubagentsLabel(waitingOn) } : {}),
      });
    }
  }

  const result = attachTrailingToolGroupsToAssistant(
    attachCreatedThreadSummaries(nextRows, timelineEntries, collapsedFoldMemberIds),
  );
  let previousAnswerRunId: RunId | null = null;
  return result.map((row, index) => {
    if (row.kind === "message" && row.message.role === "assistant" && row.message.runId) {
      const before = previousAnswerRunId;
      previousAnswerRunId = row.message.runId;
      if (before !== null && before !== row.message.runId) {
        return { ...row, previousAnswerRunId: before };
      }
      return row;
    }
    if (timelineRowIsWorkLog(row) && timelineRowIsWorkLog(result[index + 1])) {
      return { ...row, continuesWorkLog: true };
    }
    if (!timelineRowIsOwnUserMessage(row)) return row;
    const previous = result[index - 1];
    const groupedWithNext = timelineRowIsOwnUserMessage(result[index + 1]);
    const groupedWithPrevious = timelineRowIsOwnUserMessage(previous);
    const continuesSteer =
      groupedWithPrevious && messageIsSteer(row.message) && messageIsSteer(previous.message);
    if (!groupedWithNext && !groupedWithPrevious) return row;
    return { ...row, groupedWithNext, groupedWithPrevious, continuesSteer };
  });
}

function timelineRowIsOwnUserMessage(
  row: MessagesTimelineRow | undefined,
): row is Extract<MessagesTimelineRow, { kind: "message" }> {
  return (
    row?.kind === "message" &&
    row.message.role === "user" &&
    resolveUserMessagePresentation(row.message).attribution === null
  );
}

function messageIsSteer(message: ChatMessage): boolean {
  return message.inputIntent === "steer" || message.inputIntent === "promoted_queued_to_steer";
}

function timelineRowIsWorkLog(row: MessagesTimelineRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.kind === "work" ||
      row.kind === "work-toggle" ||
      row.kind === "work-live" ||
      row.kind === "thinking" ||
      (row.kind === "event" &&
        (row.projectedItem.item.type === "run_interrupt_result" ||
          row.projectedItem.item.type === "subagent")))
  );
}

function attachCreatedThreadSummaries(
  rows: MessagesTimelineRow[],
  timelineEntries: ReadonlyArray<TimelineEntry>,
  collapsedFoldMemberIds: ReadonlySet<string>,
): MessagesTimelineRow[] {
  const terminalIndexes = new Map<RunId, number>();
  const createdByRun = new Map<RunId, Array<Extract<MessagesTimelineRow, { kind: "event" }>>>();
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      terminalIndexes.set(row.message.runId, index);
    }
  }
  for (const entry of timelineEntries) {
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event"
          ? entry.projectedItem
          : undefined;
    if (projectedItem?.item.type === "thread_created" && projectedItem.item.runId) {
      const runId = projectedItem.item.runId;
      const entries = createdByRun.get(runId) ?? [];
      entries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
      createdByRun.set(runId, entries);
    }
  }
  return rows.flatMap((row, index): MessagesTimelineRow[] => {
    if (row.kind === "event" && row.projectedItem.item.type === "thread_created") {
      const runId = row.projectedItem.item.runId;
      const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
      if (
        terminalIndex !== undefined &&
        (collapsedFoldMemberIds.has(row.id) || index > terminalIndex)
      )
        return [];
    }
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      return [
        row,
        ...(createdByRun.get(row.message.runId) ?? []).map((entry) => ({
          ...entry,
          id: `summary:${entry.id}`,
          resourceSummary: true,
        })),
      ];
    }
    return [row];
  });
}

const WORKTREE_SETUP_ROW_ID = "worktree-setup-row";

export type MessagesTimelineRowsInput = Parameters<typeof deriveMessagesTimelineRows>[0];

interface MessagesTimelineRowsProjection {
  readonly input: MessagesTimelineRowsInput;
  readonly rows: MessagesTimelineRow[];
}

/**
 * Runless (imported V1) turns and work after a steer fold under synthetic
 * keys, so the entry's own run id is not enough to open them.
 */
export function timelineTurnFoldRunIdsByEntryId(
  input: Pick<
    MessagesTimelineRowsInput,
    | "timelineEntries"
    | "latestRun"
    | "isWorking"
    | "runlessWorkActive"
    | "runningRunId"
    | "toolCallVisibility"
    | "revealedMessageId"
  >,
): ReadonlyMap<string, RunId> {
  const byEntryId = new Map<string, RunId>();
  for (const fold of deriveTimelineTurnFolds(input).values()) {
    for (const entryId of fold.hiddenEntryIds) byEntryId.set(entryId, fold.runId);
  }
  return byEntryId;
}

function sameCheckpointSummaries(
  previous: MessagesTimelineRowsInput["turnDiffSummaries"],
  next: MessagesTimelineRowsInput["turnDiffSummaries"],
): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (const [index, summary] of previous.entries()) {
    if (!shallow(summary, next[index])) return false;
  }
  return true;
}

/** Whether everything the rows depend on besides the entries is the same. */
function sameRowsContext(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsInput,
): boolean {
  const {
    timelineEntries: _previousEntries,
    latestRun: previousRun,
    turnDiffSummaries: previousCheckpoints,
    expandedRunIds: previousExpandedRuns,
    expandedAttemptIds: previousExpandedAttempts,
    expandedWorkGroupIds: previousExpandedGroups,
    pendingApprovalRequestIds: previousPendingApprovalRequestIds,
    availableRevertTurnCounts: previousAvailableRevertTurnCounts,
    ...previousContext
  } = previous;
  const {
    timelineEntries: _entries,
    latestRun,
    turnDiffSummaries,
    expandedRunIds,
    expandedAttemptIds,
    expandedWorkGroupIds,
    pendingApprovalRequestIds,
    availableRevertTurnCounts,
    ...context
  } = input;
  // Shell/checkpoint selectors rebuild summaries per event; compare contents.
  return (
    shallow(previousContext, context) &&
    shallow(previousRun, latestRun) &&
    shallow(previousExpandedRuns, expandedRunIds) &&
    shallow(previousExpandedAttempts, expandedAttemptIds) &&
    shallow(previousExpandedGroups, expandedWorkGroupIds) &&
    shallow(previousPendingApprovalRequestIds, pendingApprovalRequestIds) &&
    shallow(previousAvailableRevertTurnCounts, availableRevertTurnCounts) &&
    sameCheckpointSummaries(previousCheckpoints, turnDiffSummaries)
  );
}

function replaceStreamingMessageRows(
  { timelineEntries }: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection,
): MessagesTimelineRow[] | null {
  const previousEntries = previous.input.timelineEntries;
  if (timelineEntries.length !== previousEntries.length) return null;
  const replacements = new Map<ChatMessage, Extract<TimelineEntry, { kind: "message" }>>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    const previousEntry = previousEntries[index]!;
    if (entry === previousEntry) continue;
    if (
      entry.kind !== "message" ||
      previousEntry.kind !== "message" ||
      entry.id !== previousEntry.id ||
      entry.createdAt !== previousEntry.createdAt ||
      entry.attempt !== previousEntry.attempt
    ) {
      return null;
    }
    if (
      entry.projectedItem !== previousEntry.projectedItem &&
      (entry.projectedItem === undefined ||
        previousEntry.projectedItem === undefined ||
        !isStreamingTurnItemTextUpdate(previousEntry.projectedItem, entry.projectedItem))
    ) {
      return null;
    }
    if (
      entry.message === previousEntry.message &&
      entry.projectedItem === previousEntry.projectedItem
    )
      continue;
    if (!isStreamingMessageTextUpdate(previousEntry.message, entry.message)) return null;
    replacements.set(previousEntry.message, entry);
  }
  if (replacements.size === 0) return previous.rows;
  return previous.rows.map((row) => {
    if (row.kind !== "message" && row.kind !== "assistant-meta") return row;
    const entry = replacements.get(row.message);
    return entry
      ? {
          ...row,
          message: entry.message,
          ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
        }
      : row;
  });
}

/** Calls and thoughts: outside their own rows they only matter while in flight. */
const LOCAL_ITEM_TYPES: ReadonlySet<WorkLogEntry["itemType"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "reasoning",
  "todo_list",
  "web_search",
] as const);
const RUNLESS = RunId.make("runless");

/** Whether an entry of the open run shapes no row but its own and the ones grouped with it. */
function entryIsLocal(entry: TimelineEntry): boolean {
  if (entry.attempt?.status === "superseded") return false;
  return entry.kind === "work"
    ? LOCAL_ITEM_TYPES.has(entry.entry.itemType) && entry.entry.questionAnswer === undefined
    : entry.kind === "message" && entry.message.role === "assistant";
}

/** The run an entry folds with; steers fold too. Null for one that never does. */
function foldingRunId(entry: TimelineEntry): RunId | null {
  return entry.kind === "message"
    ? (entry.message.runId ?? RUNLESS)
    : timelineEntryFoldRunId(entry, RUNLESS);
}

function entryIsInFlight(entry: TimelineEntry): boolean {
  return entry.kind === "work" && entry.entry.toolLifecycleStatus === "inProgress";
}

/** The entry a message, a lone call or a group of calls starts with. */
function rowStartEntryId(row: MessagesTimelineRow): string | null {
  if (row.kind === "work-toggle") return row.groupId.slice(workGroupId("").length);
  if (row.kind === "work") return row.isExpandedToolGroup ? null : row.id;
  return row.kind === "message" ? row.id : null;
}

/**
 * While a turn runs, its finished rows hold: they end at the last row whose first entry did not
 * change. Only the rows from there on are derived again, from the entries after that point and
 * the earlier ones that reach past their own rows. Null when a change could reach further back.
 */
function replaceOpenTurnTail(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection,
): MessagesTimelineRow[] | null {
  const openRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  // Zen shows an answer by what follows it, so its rows are always derived in full.
  if (!input.isWorking || openRunId === null || input.toolCallVisibility === "zen") return null;
  const entries = input.timelineEntries;
  const previousEntries = previous.input.timelineEntries;
  let changedFrom = 0;
  while (changedFrom < entries.length && entries[changedFrom] === previousEntries[changedFrom]) {
    changedFrom += 1;
  }
  const changeIsLocal = (entry: TimelineEntry) =>
    entryIsLocal(entry) && foldingRunId(entry) === openRunId;
  if (
    !entries.slice(changedFrom).every(changeIsLocal) ||
    !previousEntries.slice(changedFrom).every(changeIsLocal)
  ) {
    return null;
  }
  // An entry of another run here can fold, and a fold reaches over the rows between its ends.
  const turnStart = lastResponseBoundaryIndex(entries) + 1;
  for (let index = turnStart; index < changedFrom; index += 1) {
    const runId = foldingRunId(entries[index]!);
    if (runId !== null && runId !== openRunId) return null;
  }
  // What the open run did before its own prompt folds with the turn it landed in.
  const promptIndex = entries.findIndex(
    (entry) => timelineEntryStartsResponse(entry) && responseBoundaryRunId(entry) === openRunId,
  );
  const beforePrompt = entries.slice(entries.findIndex(timelineEntryStartsResponse), promptIndex);
  if (promptIndex > 0 && beforePrompt.some((entry) => foldingRunId(entry) === openRunId)) {
    return null;
  }

  const { rows } = previous;
  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
    const entryId = rowStartEntryId(rows[rowIndex]!);
    if (entryId === null) continue;
    const cut = entries.findLastIndex((entry) => entry.id === entryId);
    if (cut === -1 || cut >= changedFrom) continue;
    if (cut < turnStart) return null;
    // Superseded work after the cut folds with work before it, which the entries dropped below can change.
    if (entries.slice(cut).some((entry) => entry.attempt?.status === "superseded")) return null;
    const first = entries[cut]!;
    if (!entryIsLocal(first) || entryIsInFlight(first)) continue;
    // An answer shows its model when the run behind the answer above it is another one.
    let answerRunId: RunId | null | undefined;
    const reaching = entries.slice(0, cut).filter((entry) => {
      if (!entryIsLocal(entry) || entryIsInFlight(entry)) {
        // A superseded answer can be folded away, so the next answer stays too.
        if (entry.kind === "message") answerRunId = undefined;
        return true;
      }
      if (entry.kind !== "message" || entry.message.runId === answerRunId) return false;
      answerRunId = entry.message.runId;
      return true;
    });
    const derived = deriveMessagesTimelineRows({
      ...input,
      timelineEntries: [...reaching, ...entries.slice(cut)],
    });
    const start = derived.findIndex((row) => rowStartEntryId(row) === entryId);
    return start === -1 ? null : [...rows.slice(0, rowIndex), ...derived.slice(start)];
  }
  return null;
}

export function deriveMessagesTimelineRowsWithState(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection | null = null,
): MessagesTimelineRowsProjection {
  const reused =
    previous !== null && sameRowsContext(input, previous.input)
      ? (replaceStreamingMessageRows(input, previous) ?? replaceOpenTurnTail(input, previous))
      : null;
  return { input, rows: reused ?? deriveMessagesTimelineRows(input) };
}

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.result.length;

  const result = rows.map((row, index) => {
    if (previous.source?.[index] === row) {
      const kept = previous.result[index]!;
      next.set(row.id, kept);
      return kept;
    }
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result, source: rows } : previous;
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false;
  // Spacing flags come from a row's neighbours, so a new neighbour changes the row's layout.
  if (a.continuesWorkLog !== b.continuesWorkLog) return false;

  switch (a.kind) {
    case "working":
      return (
        a.createdAt === (b as typeof a).createdAt &&
        a.compacting === (b as typeof a).compacting &&
        shallow(a.agents, (b as typeof a).agents) &&
        a.notice?.label === (b as typeof a).notice?.label &&
        a.notice?.restarts.length === (b as typeof a).notice?.restarts.length
      );
    case "thinking": {
      const bt = b as typeof a;
      return (
        a.createdAt === bt.createdAt &&
        a.label === bt.label &&
        a.groupId === bt.groupId &&
        a.expanded === bt.expanded
      );
    }
    case "worktree-setup":
      return a.snapshot === (b as typeof a).snapshot;

    case "assistant-meta": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.projectedItem === bm.projectedItem &&
        a.message === bm.message &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming
      );
    }

    case "attempt-fold":
    case "turn-fold": {
      const bf = b as typeof a;
      const anchors = a.deferredWorkItemIds ?? [];
      const nextAnchors = bf.deferredWorkItemIds ?? [];
      return (
        a.createdAt === bf.createdAt &&
        a.label === bf.label &&
        (a.kind !== "turn-fold" ||
          (shallow(a.agents, (bf as typeof a).agents) &&
            sameRestartNote(a.restart, (bf as typeof a).restart))) &&
        a.expanded === bf.expanded &&
        anchors.length === nextAnchors.length &&
        anchors.every((id, index) => id === nextAnchors[index])
      );
    }

    case "context-compaction": {
      const bc = b as typeof a;
      return (
        a.createdAt === bc.createdAt &&
        a.label === bc.label &&
        a.active === bc.active &&
        a.title === bc.title &&
        a.failed === bc.failed &&
        a.failure === bc.failure
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "workflow":
      return workflowItemsEqual(a.item, (b as typeof a).item);

    case "viewed-images": {
      const bv = b as typeof a;
      return a.createdAt === bv.createdAt && shallow(a.paths, bv.paths);
    }

    case "html-render": {
      // Tool updates rebuild entries; preserve frames for unchanged pages.
      const bh = b as typeof a;
      return a.createdAt === bh.createdAt && htmlRenderReferencesEqual(a.htmlRender, bh.htmlRender);
    }

    case "mcp-app": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.revision === bm.revision &&
        mcpAppReferencesEqual(a.mcpApp, bm.mcpApp)
      );
    }

    case "event":
      return (
        a.projectedItem === (b as typeof a).projectedItem &&
        a.resourceSummary === (b as typeof a).resourceSummary &&
        shallow(a.agentDisclosure, (b as typeof a).agentDisclosure) &&
        Equal.equals(a.subagents, (b as typeof a).subagents)
      );

    case "work": {
      const bw = b as typeof a;
      return (
        a.isExpandedToolGroup === bw.isExpandedToolGroup &&
        a.displayLabel === bw.displayLabel &&
        Equal.equals(a.groupedEntries, bw.groupedEntries)
      );
    }

    case "work-live": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.groupId === bw.groupId &&
        a.expanded === bw.expanded &&
        a.active === bw.active &&
        Equal.equals(a.thought, bw.thought) &&
        Equal.equals(a.entry, bw.entry) &&
        Equal.equals(a.groupedEntries, bw.groupedEntries)
      );
    }

    case "work-toggle": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.runId === bw.runId &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        a.expanded === bw.expanded &&
        a.summary === bw.summary &&
        a.summaryKind === bw.summaryKind &&
        a.toolSurface === bw.toolSurface &&
        Equal.equals(a.toolIcon, bw.toolIcon) &&
        a.hasFailure === bw.hasFailure
      );
    }

    case "message": {
      const bm = b as typeof a;
      return (
        a.message === bm.message &&
        a.projectedItem === bm.projectedItem &&
        a.showAssistantMeta === bm.showAssistantMeta &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.assistantTurnDiffSummary === bm.assistantTurnDiffSummary &&
        a.revertTurnCount === bm.revertTurnCount &&
        a.groupedWithNext === bm.groupedWithNext &&
        a.groupedWithPrevious === bm.groupedWithPrevious &&
        a.continuesSteer === bm.continuesSteer &&
        a.previousAnswerRunId === bm.previousAnswerRunId
      );
    }
  }
}

const MAX_COLLAPSED_USER_MESSAGE_LINES = 8;
const MAX_COLLAPSED_USER_MESSAGE_LENGTH = 600;
/** Lines a quote card clamps to; keep in step with the card's `line-clamp` in the timeline. */
const QUOTE_CARD_LINES = 3;
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^\s)]*)\)/g;

function visibleUserMessageText(text: string): string {
  const linkLabels = (segment: string) => segment.replace(MARKDOWN_LINK, "$1");
  let visible = "";
  let cursor = 0;
  for (const match of collectAssistantCitations(text)) {
    visible += linkLabels(text.slice(cursor, match.start));
    // A quote shows as a card of at most QUOTE_CARD_LINES lines, with its comment under it.
    visible += "\u275D\n".repeat(QUOTE_CARD_LINES) + (match.citation.comment ?? "");
    cursor = match.end;
  }
  return visible + linkLabels(text.slice(cursor));
}

export function shouldCollapseUserMessage(text: string): boolean {
  const visible = visibleUserMessageText(text);
  if (visible.trim().length === 0) {
    return false;
  }

  return (
    visible.length > MAX_COLLAPSED_USER_MESSAGE_LENGTH ||
    visible.split("\n").length > MAX_COLLAPSED_USER_MESSAGE_LINES
  );
}

export function handoffRunsSignature(runs: ReadonlyArray<HandoffTimelineRun>): string {
  return runs
    .map(
      (run) =>
        `${run.id}\0${run.providerInstanceId}\0${run.ordinal}\0${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
    )
    .join("\n");
}

// Expanded-id sets can be rebuilt during render; comparing them by content keeps
// the render-time state update in useIncrementalTimelineRows from repeating forever.
export function sameRowsInput(
  left: MessagesTimelineRowsInput,
  right: MessagesTimelineRowsInput,
): boolean {
  for (const key of Object.keys(right) as Array<keyof MessagesTimelineRowsInput>) {
    const previous = left[key];
    const next = right[key];
    if (Object.is(previous, next)) continue;
    if (previous instanceof Set && next instanceof Set && shallow(previous, next)) continue;
    return false;
  }
  return Object.keys(left).length === Object.keys(right).length;
}
