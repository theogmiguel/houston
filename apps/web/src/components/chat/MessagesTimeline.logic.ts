import type { ThreadWorkflowItem } from "@houston-app/client-runtime/workflow-thread";
import { worktreeSetupAgentStarted } from "@houston-app/client-runtime/worktree-setup";
import { resolveUserMessagePresentation } from "@houston-app/client-runtime/user-message";
import { isLiveSubagentTurnItem } from "@houston-app/client-runtime/state/subagentRuntime";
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
  liveThoughtLine,
  workEntryHiddenByToolCallVisibility,
  type ToolGroupSummaryKind,
} from "@houston-app/client-runtime/work-log/presentation";
import {
  deriveRevertTurnCountByUserMessageId,
  formatDuration,
  isStreamingMessageTextUpdate,
  isStreamingTurnItemTextUpdate,
  timelineEntryIsPersistentResourceCard,
  workEntryDisplayIndicatesToolFailure,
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

function singleToolCallLabel(entry: WorkLogEntry): string {
  if (entry.itemType === "reasoning")
    return entry.detail?.trim().replace(WHITESPACE_RUN, " ") || "Thought";
  const toolPresentation = resolveWorkEntryToolPresentation(entry, "completed");
  if (toolPresentation) return toolPresentation.displayName;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool" ? dynamicToolTitle(item.toolName, item.input, item.title) : null;
  if (title) return title;
  if (entry.itemType === "web_search") return entry.toolTitle ?? "Web search";
  return workEntryDisplayLabel(entry, undefined);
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
  if (entry.command?.trim()) return commandName(entry) ?? commandDisplayText(entry.command);
  const action = toolGroupAction(entry);
  if (action === "code-search" || action === "search") {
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
  const detailIsSearchOutput =
    (action === "code-search" || action === "search") && LINE_BREAK_CHAR.test(compactDetail ?? "");
  if (compactDetail && !providerRetry && action !== "read" && !detailIsSearchOutput) {
    return compactDetail;
  }
  const [firstPath] = entry.changedFiles ?? [];
  if (firstPath) {
    const path = formatWorkspaceRelativePath(firstPath, workspaceRoot);
    return entry.changedFiles!.length === 1
      ? path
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

/**
 * The name a provider gave a shell command, so a row can say what it does instead of showing the
 * command line. Null for placeholders and for titles that only repeat the command.
 */
export function commandName(entry: WorkLogEntry): string | null {
  const item = entry.projectedItem?.item;
  if (item?.type !== "command_execution") return null;
  const title = item.title?.trim();
  if (!title || title === entry.command?.trim() || title === item.input.trim()) return null;
  return PLACEHOLDER_COMMANDS.has(title.toLowerCase()) ? null : title;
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
  const command = entry.command?.trim();
  if (command) {
    const name = commandName(entry);
    if (name !== null) return name;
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

export type MessagesTimelineRow = MessagesTimelineRowContent & {
  readonly continuesWorkLog?: boolean;
  /** The last row of an expanded turn fold: it owns the gap before whatever follows the group. */
  readonly endsFoldGroup?: boolean;
  /** A row of an expanded turn fold, drawn along the fold's start rail. */
  readonly inFold?: boolean;
  /** The next row is a user message that opens a turn: this row leaves the turn gap below it. */
  readonly leadsToTurn?: boolean;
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
      /** The time on the expanded fold's header above this row; the row drops its own when equal. */
      headerCreatedAt?: string;
    }
  | {
      kind: "working";
      id: string;
      createdAt: string | null;
      /** A running compaction owns the working row, so its divider appears only once it ends. */
      compacting?: true;
      /**
       * The restart notice that opened the running turn: a short label, the full text and every
       * restart the thread has resumed from. Only the latest restart's turn carries it.
       */
      notice?: TimelineRestartNote & { readonly text: string };
      /** What the running turn is doing right now; absent while nothing is in flight. */
      live?: TimelineLiveActivity;
    }
  | {
      /** Where a steer landed inside an expanded fold; the message itself sits under the request. */
      kind: "steer-note";
      id: string;
      createdAt: string;
      text: string;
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
      /** Lines the group's file changes added and removed. */
      diffStat?: { readonly additions: number; readonly deletions: number };
    }
  | {
      kind: "turn-fold";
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
      /** The thread's latest answer keeps its footer visible instead of revealing it on hover. */
      assistantMetaAlwaysVisible?: boolean;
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
      /** The thread's latest answer keeps its footer visible instead of revealing it on hover. */
      alwaysVisible?: boolean;
    }
  | {
      kind: "event";
      id: string;
      createdAt: string;
      projectedItem: OrchestrationV2ProjectedTurnItem;
      subagents?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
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

export interface TimelineLiveActivity {
  /** The calls in flight, oldest first. */
  readonly entries: ReadonlyArray<WorkLogEntry>;
  /** The newest thought in flight, shown when no call is running. */
  readonly thought?: WorkLogEntry;
  /** Subagents still running, named when they are all that is left. */
  readonly subagents: number;
  readonly groupId: string;
  readonly expanded: boolean;
}

export interface StableMessagesTimelineRowsState {
  /** The rows `result` was made from; one that is still in place needs no comparison. */
  source?: ReadonlyArray<MessagesTimelineRow>;
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

const LEADING_DOT_SLASH = /^\.\//;

function sameFilePath(a: string, b: string): boolean {
  const normalize = (path: string) =>
    path.trim().replaceAll("\\", "/").replace(LEADING_DOT_SLASH, "").replace(LEADING_SLASHES, "");
  const left = normalize(a);
  const right = normalize(b);
  if (left.length === 0 || right.length === 0) return false;
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

/**
 * A visible read of a file (the last row of an expanded group, or a lone read row) directly
 * followed by that file's edit card: the read row takes the edit as its open-diff action and the
 * card is not drawn. Returns the replacement for the read's row, or null when the card stands on
 * its own.
 */
export function mergeFileChangeIntoRead(
  previous: MessagesTimelineRow | undefined,
  fileChange: WorkLogEntry,
): Extract<MessagesTimelineRow, { kind: "work" }> | null {
  if (previous?.kind !== "work") return null;
  if (!previous.isExpandedToolGroup && previous.groupedEntries.length !== 1) return null;
  const item = fileChange.structuredPayload;
  if (item?.type !== "file_change") return null;
  const read = previous.groupedEntries.at(-1);
  if (read === undefined || toolGroupAction(read) !== "read") return null;
  const readPaths = workEntryReadRawPaths(read);
  if (readPaths.length !== 1 || !sameFilePath(readPaths[0]!, item.fileName)) return null;
  return {
    ...previous,
    groupedEntries: [
      ...previous.groupedEntries.slice(0, -1),
      { ...read, mergedFileChange: fileChange },
    ],
  };
}

/**
 * How an approval request ended. Only your accept completes one; a cancelled one may have been
 * declined or withdrawn by the provider, so it is never reported as your choice.
 */
export function approvalDecision(entry: WorkLogEntry): "allowed" | "not_granted" | null {
  const item = entry.projectedItem?.item;
  if (item?.type !== "approval_request") return null;
  return item.status === "completed"
    ? "allowed"
    : item.status === "cancelled"
      ? "not_granted"
      : null;
}

/** A named command, a failed call or your decision reads as its own step, never as part of a count. */
function workEntryTakesOwnLine(entry: WorkLogEntry): boolean {
  return (
    commandName(entry) !== null ||
    approvalDecision(entry) !== null ||
    (workLogEntryIsToolLike(entry) && workEntryDisplayIndicatesToolFailure(entry))
  );
}

function groupDiffStat(entries: ReadonlyArray<WorkLogEntry>) {
  let additions = 0;
  let deletions = 0;
  for (const entry of entries) {
    const item = entry.structuredPayload;
    if (item?.type !== "file_change") continue;
    additions += item.additions ?? 0;
    deletions += item.deletions ?? 0;
  }
  return additions + deletions > 0 ? { additions, deletions } : null;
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
  /** Every entry in the turn, including the cards a fold never hides. */
  entryIds: ReadonlySet<string>;
  /** Steers sent after the turn had produced output; they move under the request. */
  steers: ReadonlyArray<Extract<TimelineEntry, { kind: "message" }>>;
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
  return entry.kind === "message" ? entry.message.updatedAt : entry.createdAt;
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

/** Usage-limit pauses keep their tool groups; any other failure itemizes the run's work. */
function itemizedFailedRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  failedRunIds: ReadonlySet<RunId>,
) {
  const usageLimited = new Set<RunId>();
  const otherFailures = new Set<RunId>();
  for (const entry of entries) {
    const item = timelineEntryFailedItem(entry);
    if (item?.runId) {
      (item.failure.class === "usage_limit" ? usageLimited : otherFailures).add(item.runId);
    }
  }
  return new Set(
    [...failedRunIds].filter((runId) => !usageLimited.has(runId) || otherFailures.has(runId)),
  );
}

function deriveTurnFolds(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  terminalAssistantMessageIds: ReadonlySet<string>;
  latestRun: TimelineLatestRun | null;
  unfoldedRunIds: ReadonlySet<RunId>;
  runlessWorkActive: boolean;
  liveSubagentEntryIds: ReadonlySet<string>;
  completeSupersededReplyEntryIds: ReadonlySet<string>;
}): ReadonlyMap<string, TurnFold> {
  const restartNotes = threadRestartNotes(input.timelineEntries);
  const interruptedRunIds = new Set<RunId>();
  const promptIndexByRunId = new Map<RunId, number>();
  for (const [index, entry] of input.timelineEntries.entries()) {
    if (timelineEntryStartsResponse(entry)) {
      const runId = responseBoundaryRunId(entry);
      if (runId !== null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
    }
    if (
      entry.kind === "event" &&
      entry.projectedItem.item.runId !== null &&
      (entry.projectedItem.item.type === "run_interrupt_request" ||
        entry.projectedItem.item.type === "run_interrupt_result")
    ) {
      interruptedRunIds.add(entry.projectedItem.item.runId);
    }
  }

  interface TurnGroup {
    entries: Array<TimelineEntry>;
    terminalEntry: Extract<TimelineEntry, { kind: "message" }> | null;
    hasStreamingMessage: boolean;
    // Entry timestamps omit startup and can collapse steered turns to an instant.
    startBoundary: string | null;
    anchorEntryId: string;
    /** A system notice (such as a restart) that opened the turn; the fold absorbs it. */
    leadNotice: TimelineEntry | null;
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
  const steersByRunId = new Map<RunId, Array<Extract<TimelineEntry, { kind: "message" }>>>();
  for (const [index, entry] of input.timelineEntries.entries()) {
    if (timelineEntryStartsResponse(entry)) {
      const nextEntry = input.timelineEntries[index + 1];
      pendingBoundary = nextEntry
        ? {
            createdAt: entry.createdAt,
            anchorEntryId: nextEntry.id,
            leadNotice: timelineEntryIsSystemNotice(entry) ? entry : null,
          }
        : null;
      const boundaryRunId = responseBoundaryRunId(entry);
      runlessKey = boundaryRunId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = boundaryRunId ?? runlessKey;
      continue;
    }
    if (entry.kind === "message" && timelineEntryIsSteer(entry)) {
      const steerRunId = entry.message.runId ?? responseKey;
      if (steerRunId !== null) {
        steersByRunId.set(steerRunId, [...(steersByRunId.get(steerRunId) ?? []), entry]);
      }
      continue;
    }
    const ownRunId = timelineEntryFoldRunId(entry, runlessKey);
    if (!ownRunId) {
      continue;
    }
    // Resumed subagents keep their position and fold with their original turn.
    const runId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = {
        entries: [],
        terminalEntry: null,
        hasStreamingMessage: false,
        startBoundary: pendingBoundary?.createdAt ?? null,
        anchorEntryId: pendingBoundary?.anchorEntryId ?? entry.id,
        leadNotice: pendingBoundary?.leadNotice ?? null,
      };
      pendingBoundary = null;
      groupsByRunId.set(runId, group);
    }
    group.entries.push(entry);
    if (entry.kind === "message") {
      if (input.terminalAssistantMessageIds.has(entry.message.id)) {
        group.terminalEntry = entry;
      }
      if (entry.message.streaming) {
        group.hasStreamingMessage = true;
      }
    }
  }

  const foldsByAnchorEntryId = new Map<string, TurnFold>();
  for (const [runId, group] of groupsByRunId) {
    if (input.unfoldedRunIds.has(runId) || (input.runlessWorkActive && runId === runlessKey)) {
      continue;
    }
    if (group.hasStreamingMessage) {
      continue;
    }
    const hiddenEntryIds = new Set<string>();
    const terminalEntryIndex = group.terminalEntry
      ? group.entries.findIndex((entry) => entry.id === group.terminalEntry?.id)
      : group.entries.length;
    for (const [index, entry] of group.entries.entries()) {
      if (entry.id === group.terminalEntry?.id) {
        continue;
      }
      const isCompaction = timelineEntryIsCompaction(entry);
      const isFoldableTrailingActivity =
        entry.kind === "work" &&
        entry.entry.toolLifecycleStatus !== "inProgress" &&
        !workEntryDisplayIndicatesToolFailure(entry.entry);
      if (!isCompaction && index > terminalEntryIndex && !isFoldableTrailingActivity) {
        continue;
      }
      if (
        isCompaction ||
        timelineEntryIsPersistentResourceCard(entry) ||
        input.liveSubagentEntryIds.has(entry.id) ||
        input.completeSupersededReplyEntryIds.has(entry.id)
      ) {
        continue;
      }
      if (entry.kind === "work" && entry.entry.itemType === "notification") continue;
      if (entry.kind === "work" && entry.entry.questionAnswer !== undefined) continue;
      // The failure card closes the turn, so it stays in view.
      if (timelineEntryFailedItem(entry) !== null) continue;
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

    const stopped =
      interruptedRunIds.has(runId) ||
      (input.latestRun?.runId === runId && input.latestRun.status === "interrupted");
    // A turn cut short by a steer leaves trailing work entries behind its
    // terminal message, so take whichever ended last.
    const lastEntryEnd = timelineEntryEnd(lastEntry);
    const elapsedMs =
      input.latestRun?.runId === runId && input.latestRun.startedAt && input.latestRun.completedAt
        ? computeElapsedMs(input.latestRun.startedAt, input.latestRun.completedAt)
        : computeElapsedMs(
            group.startBoundary ?? firstEntry.createdAt,
            maxIsoTimestamp(group.terminalEntry?.message.updatedAt ?? null, lastEntryEnd) ??
              lastEntryEnd,
          );
    const duration = elapsedMs !== null ? formatDuration(elapsedMs) : null;
    const label = stopped
      ? duration
        ? `You stopped it after ${duration}`
        : "You stopped it"
      : duration
        ? `Worked for ${duration}`
        : "Worked";

    const leadNotice = group.leadNotice;
    const carriesRestart =
      leadNotice !== null &&
      timelineEntryIsRestartNotice(leadNotice) &&
      leadNotice.id === restartNotes.carrierNoticeId;
    foldsByAnchorEntryId.set(leadNotice?.id ?? group.anchorEntryId, {
      runId,
      anchorEntryId: leadNotice?.id ?? group.anchorEntryId,
      createdAt: group.startBoundary ?? firstEntry.createdAt,
      hiddenEntryIds: new Set([...(leadNotice ? [leadNotice.id] : []), ...hiddenEntryIds]),
      entryIds: new Set([
        ...(leadNotice ? [leadNotice.id] : []),
        ...group.entries.map((entry) => entry.id),
        ...(steersByRunId.get(runId) ?? []).map((entry) => entry.id),
      ]),
      steers: steersByRunId.get(runId) ?? [],
      label,
      restart:
        carriesRestart && leadNotice !== null
          ? { label: systemNoticeFoldLabel(leadNotice), restarts: restartNotes.restarts }
          : null,
    });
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
  const entries = input.timelineEntries;
  let shown = entries;
  if (visibility === "zen") {
    const answering = input.isWorking && input.latestRun?.turnEnded !== true;
    const answeringRunId = answering
      ? deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null)
      : null;
    const answeringFrom = answering ? lastResponseBoundaryIndex(entries) + 1 : entries.length;
    const terminalIds = deriveTerminalAssistantMessageIds(entries);
    const steerAnswerIds = deriveInFlightSteerAnswerIds(entries);
    shown = entries.filter((entry, index) => {
      if (entry.kind !== "message") {
        return workShownAsFinalAnswerOnly(entry, input.pendingApprovalRequestIds);
      }
      const { message } = entry;
      return (
        message.role !== "assistant" ||
        message.id === input.revealedMessageId ||
        steerAnswerIds.has(message.id) ||
        (terminalIds.has(message.id) &&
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
  // The composer's tray shows the agent's todo list.
  return withoutSubagentDelegationRows(
    settleSupersededReasoning(
      shown.filter((entry) => entry.kind !== "work" || entry.entry.itemType !== "todo_list"),
    ),
  );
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
    completeSupersededReplyEntryIds: completeSupersededReplyEntryIds(timelineEntries),
  });
}

export function deriveMessagesTimelineRows(input: {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
  latestRun?: TimelineLatestRun | null;
  runningRunId?: RunId | null;
  expandedRunIds?: ReadonlySet<RunId>;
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
  const itemizedRunIds = itemizedFailedRunIds(timelineEntries, failedRunIds);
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
  const foldsByAnchorEntryId =
    input.toolCallVisibility === "zen"
      ? new Map<string, TurnFold>()
      : deriveTurnFolds({
          timelineEntries: timelineEntries,
          terminalAssistantMessageIds,
          latestRun: input.latestRun ?? null,
          unfoldedRunIds: activeVisualResponseRunIds,
          runlessWorkActive,
          liveSubagentEntryIds,
          completeSupersededReplyEntryIds: completeSupersededReplyIds,
        });
  const timelineEntryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
  const collapsedEntryIds = new Set<string>();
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
  const expandedFoldEntryIds = new Set<string>();
  const expandedFoldHeaderTime = new Map<string, string>();
  for (const fold of foldsByAnchorEntryId.values()) {
    if (!input.expandedRunIds?.has(fold.runId)) continue;
    for (const entryId of fold.entryIds) {
      expandedFoldEntryIds.add(entryId);
      expandedFoldHeaderTime.set(entryId, fold.createdAt);
    }
  }
  const headerTimeOf = (entryId: string) => {
    const headerCreatedAt = expandedFoldHeaderTime.get(entryId);
    return headerCreatedAt === undefined ? {} : { headerCreatedAt };
  };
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

  // Calls and thoughts still in flight feed the one live line at the end instead of rows.
  const liveWorkEntries = timelineEntries.filter(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> =>
      entry.kind === "work" &&
      workEntryIsInActiveRun(entry.entry) &&
      entry.entry.tone !== "error" &&
      entry.entry.sourceActivityKind !== "context-compaction" &&
      entry.entry.itemType !== "system_notice" &&
      entry.entry.itemType !== "notification" &&
      entry.entry.questionAnswer === undefined &&
      !isPendingApproval(entry.entry) &&
      !collapsedEntryIds.has(entry.id) &&
      !collapsedSupersededEntryIds.has(entry.id),
  );
  const liveWorkEntryIds = new Set(liveWorkEntries.map((entry) => entry.id));
  const liveCalls = liveWorkEntries.flatMap((entry) =>
    entry.entry.itemType === "reasoning" || !workEntryIsVisibleInGroup(entry.entry, true)
      ? []
      : [entry.entry],
  );
  const endedRunId = input.latestRun?.turnEnded === true ? input.latestRun.runId : null;
  const liveThought = liveWorkEntries.findLast(
    (entry) =>
      entry.entry.itemType === "reasoning" &&
      (entry.entry.detail?.trim() ?? "") !== "" &&
      (entry.entry.runId == null || entry.entry.runId !== endedRunId),
  )?.entry;
  const runningSubagents = !input.isWorking
    ? 0
    : timelineEntries.filter(
        (entry) =>
          entry.kind === "event" &&
          entry.projectedItem.item.type === "subagent" &&
          isLiveSubagentTurnItem(entry.projectedItem.item),
      ).length;
  const liveGroupId = workGroupId("live");
  const liveActivity: TimelineLiveActivity | null =
    liveCalls.length === 0 && liveThought === undefined && runningSubagents === 0
      ? null
      : {
          entries: liveCalls,
          ...(liveThought === undefined ? {} : { thought: liveThought }),
          subagents: runningSubagents,
          groupId: liveGroupId,
          expanded: liveCalls.length > 0 && (input.expandedWorkGroupIds?.has(liveGroupId) ?? false),
        };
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
    timelineEntryIsSystemNotice(runningLeadNotice) &&
    !foldsByAnchorEntryId.has(runningLeadNotice.id)
      ? runningLeadNotice.id
      : null;
  const zenAnswerLanded =
    input.toolCallVisibility === "zen" &&
    endedRunId !== null &&
    timelineEntries.findLastIndex((entry) => timelineEntryRunId(entry) === endedRunId) >=
      activeTurnHeaderIndex;
  const appendWorkingRow = () => {
    if (compactionOnlyRunFinished || zenAnswerLanded) return;
    if (runningCompactionRunId !== null && activeCompactionRunId === null) return;
    if (liveActivity?.expanded === true) {
      nextRows.push(
        expandedWorkGroupRow(liveActivity.groupId, liveActivity.entries[0]!.createdAt, [
          ...liveActivity.entries,
        ]),
      );
    }
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      createdAt:
        (compactsOnReturn ? undefined : resumeCompactionEntry?.entry.createdAt) ??
        input.activeTurnStartedAt ??
        null,
      ...(activeCompactionRunId !== null ? { compacting: true as const } : {}),
      ...(liveActivity === null ? {} : { live: liveActivity }),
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
  const messageRow = (
    timelineEntry: Extract<TimelineEntry, { kind: "message" }>,
  ): Extract<MessagesTimelineRow, { kind: "message" }> => {
    const assistantResponseStillInProgress =
      timelineEntry.message.role === "assistant" &&
      runIdIsActiveResponse(timelineEntry.message.runId);
    const showAssistantMeta =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id) &&
      !assistantResponseStillInProgress;
    return {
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
    };
  };
  const foldBySteerId = new Map(
    [...foldsByAnchorEntryId.values()].flatMap((fold) =>
      fold.steers.map((steer) => [steer.id, fold] as const),
    ),
  );

  const entryRowStarts: Array<{ readonly entryId: string; readonly start: number }> = [];
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) {
      continue;
    }
    entryRowStarts.push({ entryId: timelineEntry.id, start: nextRows.length });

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

    const turnFold = foldsByAnchorEntryId.get(timelineEntry.id);
    if (turnFold) {
      nextRows.push(...turnFold.steers.map(messageRow));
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
        ...(turnFold.restart ? { restart: turnFold.restart } : {}),
        expanded: input.expandedRunIds?.has(turnFold.runId) ?? false,
      });
    }

    const steeredFold = foldBySteerId.get(timelineEntry.id);
    if (steeredFold && timelineEntry.kind === "message") {
      if (input.expandedRunIds?.has(steeredFold.runId)) {
        nextRows.push({
          kind: "steer-note",
          id: `steer-note:${timelineEntry.id}`,
          createdAt: timelineEntry.createdAt,
          text: timelineEntry.message.text,
        });
      }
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

    if (liveWorkEntryIds.has(timelineEntry.id)) {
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
      nextRows.push({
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
      });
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
        (timelineEntry.entry.runId != null && itemizedRunIds.has(timelineEntry.entry.runId)) ||
        (timelineEntry.entry.itemType === "error" &&
          timelineEntry.entry.toolLifecycleStatus === "failed") ||
        timelineEntry.entry.tone === "error" ||
        timelineEntry.entry.sourceActivityKind === "runtime.error" ||
        timelineEntry.entry.itemType === "system_notice" ||
        timelineEntry.entry.itemType === "notification" ||
        timelineEntry.entry.questionAnswer !== undefined
      ) {
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          groupedEntries: [timelineEntry.entry],
          isExpandedToolGroup: false,
          ...headerTimeOf(timelineEntry.id),
        });
        continue;
      }
      if (timelineEntry.entry.itemType === "file_change") {
        const merged = mergeFileChangeIntoRead(nextRows.at(-1), timelineEntry.entry);
        if (merged !== null) {
          nextRows[nextRows.length - 1] = merged;
          continue;
        }
      }
      const groupedEntries = [timelineEntry.entry];
      let cursor = index + 1;
      while (cursor < timelineEntries.length) {
        const nextEntry = timelineEntries[cursor];
        if (
          !nextEntry ||
          nextEntry.kind !== "work" ||
          nextEntry.entry.sourceActivityKind === "context-compaction" ||
          (nextEntry.entry.itemType === "error" &&
            nextEntry.entry.toolLifecycleStatus === "failed") ||
          nextEntry.entry.tone === "error" ||
          nextEntry.entry.sourceActivityKind === "runtime.error" ||
          nextEntry.entry.itemType === "system_notice" ||
          nextEntry.entry.itemType === "notification" ||
          nextEntry.entry.questionAnswer !== undefined ||
          isPendingApproval(nextEntry.entry) ||
          (nextEntry.entry.itemType === "file_change") !==
            (timelineEntry.entry.itemType === "file_change") ||
          workEntryTakesOwnLine(nextEntry.entry) ||
          workEntryTakesOwnLine(timelineEntry.entry) ||
          liveWorkEntryIds.has(nextEntry.id) ||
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
      const visibleGroupedEntries = groupedEntries.filter((entry) =>
        workEntryIsVisibleInGroup(entry, workEntryIsInActiveRun(entry)),
      );
      if (visibleGroupedEntries.length > 0) {
        if (
          visibleGroupedEntries.length === 1 &&
          workLogEntryIsToolLike(visibleGroupedEntries[0]!)
        ) {
          const singleEntry = visibleGroupedEntries[0]!;
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: visibleGroupedEntries,
            isExpandedToolGroup: false,
            ...headerTimeOf(timelineEntry.id),
            displayLabel:
              toolGroupAction(singleEntry) === "edit"
                ? summarizeToolGroup(visibleGroupedEntries).summary
                : singleToolCallLabel(singleEntry),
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
          const singleEntry =
            visibleGroupedEntries.length === 1 ? (visibleGroupedEntries[0] ?? null) : null;
          const diffStat = groupDiffStat(visibleGroupedEntries);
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
            ...(diffStat ? { diffStat } : {}),
          });
          if (expanded) {
            nextRows.push(
              expandedWorkGroupRow(groupId, timelineEntry.createdAt, visibleGroupedEntries),
            );
          }
        }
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
      }
      continue;
    }

    nextRows.push(messageRow(timelineEntry));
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
    nextRows.splice(firstUserRowIndex >= 0 ? firstUserRowIndex + 1 : nextRows.length, 0, setupRow);
  }

  // The live line is always last.
  if (input.isWorking) appendWorkingRow();
  else if (setupOwnsWorkingSlot) {
    nextRows.push({
      kind: "working",
      id: "working-indicator-row",
      createdAt: input.worktreeSetup!.startedAt,
    });
  }

  const result = attachTrailingToolGroupsToAssistant(
    attachCreatedThreadSummaries(
      closeExpandedFolds(nextRows, entryRowStarts, foldsByAnchorEntryId, input.expandedRunIds),
      timelineEntries,
      collapsedFoldMemberIds,
    ),
  );
  let previousAnswerRunId: RunId | null = null;
  const decorated = result.map((row, index) => {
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
  const startsTurn = (row: MessagesTimelineRow | undefined) =>
    row?.kind === "message" && row.message.role === "user";
  // The answer that ends the thread shows its footer without waiting for a hover. Once a newer
  // turn starts, the footer would sit between that answer and the new message.
  let lastAnswerMessageId: string | null = null;
  for (const row of decorated) {
    if (startsTurn(row)) lastAnswerMessageId = null;
    else if (row.kind === "assistant-meta") lastAnswerMessageId = row.message.id;
    else if (row.kind === "message" && row.message.role === "assistant" && row.showAssistantMeta) {
      lastAnswerMessageId = row.message.id;
    }
  }
  return decorated.map((row, index) => {
    const leadsToTurn = !startsTurn(row) && startsTurn(decorated[index + 1]);
    if (row.kind === "message" && row.message.id === lastAnswerMessageId) {
      return {
        ...row,
        assistantMetaAlwaysVisible: true,
        ...(leadsToTurn ? { leadsToTurn: true } : {}),
      };
    }
    if (row.kind === "assistant-meta" && row.message.id === lastAnswerMessageId) {
      return { ...row, alwaysVisible: true, ...(leadsToTurn ? { leadsToTurn: true } : {}) };
    }
    return leadsToTurn ? { ...row, leadsToTurn: true } : row;
  });
}

/** Marks the rows an expanded fold shows, so they hang from the fold's start rail. */
function closeExpandedFolds(
  rows: ReadonlyArray<MessagesTimelineRow>,
  entryRowStarts: ReadonlyArray<{ readonly entryId: string; readonly start: number }>,
  folds: ReadonlyMap<string, TurnFold>,
  expandedRunIds: ReadonlySet<RunId> | undefined,
): MessagesTimelineRow[] {
  const inFold = new Set<string>();
  const endsFold = new Set<number>();
  for (const fold of folds.values()) {
    if (!expandedRunIds?.has(fold.runId)) continue;
    const members = new Set([...fold.hiddenEntryIds, ...fold.steers.map((steer) => steer.id)]);
    let owner: string | null = null;
    let next = 0;
    let first: number | null = null;
    let last: number | null = null;
    for (const [index, row] of rows.entries()) {
      while (next < entryRowStarts.length && entryRowStarts[next]!.start <= index) {
        owner = entryRowStarts[next]!.entryId;
        next += 1;
      }
      if (owner === null || !members.has(owner) || row.kind === "turn-fold") continue;
      if (row.kind === "message" && row.message.role === "user") continue;
      first ??= index;
      last = index;
      inFold.add(row.id);
    }
    // Rows that never fold, such as a compaction, keep their place inside the rail.
    for (const row of first === null || last === null ? [] : rows.slice(first + 1, last)) {
      if (row.kind !== "message" && row.kind !== "assistant-meta") inFold.add(row.id);
    }
    if (last !== null) endsFold.add(last);
  }
  if (inFold.size === 0) return [...rows];
  return rows.map((row, index) =>
    inFold.has(row.id)
      ? { ...row, inFold: true, ...(endsFold.has(index) ? { endsFoldGroup: true } : {}) }
      : row,
  );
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
      (row.kind === "event" && row.projectedItem.item.type === "subagent"))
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
  if (
    a.continuesWorkLog !== b.continuesWorkLog ||
    a.endsFoldGroup !== b.endsFoldGroup ||
    a.inFold !== b.inFold ||
    a.leadsToTurn !== b.leadsToTurn
  ) {
    return false;
  }

  switch (a.kind) {
    case "working":
      return (
        a.createdAt === (b as typeof a).createdAt &&
        a.compacting === (b as typeof a).compacting &&
        Equal.equals(a.live, (b as typeof a).live) &&
        a.notice?.label === (b as typeof a).notice?.label &&
        a.notice?.restarts.length === (b as typeof a).notice?.restarts.length
      );
    case "steer-note":
      return a.text === (b as typeof a).text;
    case "worktree-setup":
      return a.snapshot === (b as typeof a).snapshot;

    case "assistant-meta": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.projectedItem === bm.projectedItem &&
        a.message === bm.message &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.alwaysVisible === bm.alwaysVisible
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
        (a.kind !== "turn-fold" || sameRestartNote(a.restart, (bf as typeof a).restart)) &&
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
        Equal.equals(a.subagents, (b as typeof a).subagents)
      );

    case "work": {
      const bw = b as typeof a;
      return (
        a.isExpandedToolGroup === bw.isExpandedToolGroup &&
        a.displayLabel === bw.displayLabel &&
        a.headerCreatedAt === bw.headerCreatedAt &&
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
        a.diffStat?.additions === bw.diffStat?.additions &&
        a.diffStat?.deletions === bw.diffStat?.deletions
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
        a.assistantMetaAlwaysVisible === bm.assistantMetaAlwaysVisible &&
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
