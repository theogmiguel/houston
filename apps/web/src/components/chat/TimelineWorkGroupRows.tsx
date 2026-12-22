import { WorkLogButton, WorkLogList } from "./WorkLog";
import { useT } from "~/i18n/useT";
import type { WorktreeSetupSnapshot } from "@houston-app/contracts";
import { liveThoughtLine } from "@houston-app/client-runtime/work-log/presentation";
import { resolveWorkGroupScrollAnchor } from "@houston-app/client-runtime/work-log/scroll-anchor";
import { observeResize } from "~/lib/observeResize";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { memo, use, useLayoutEffect, useRef, useState } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import ChatMarkdown from "../ChatMarkdown";
import { Minimize2Icon } from "lucide-react";
import { ChevronDown, ChevronRight } from "lucide";
import { MorphIcon } from "~/components/MorphIcon";
import type { CommandOutputView } from "@houston-app/client-runtime/state/command-output";
import type { ThreadId, TurnItemId } from "@houston-app/contracts";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@houston-app/shared/terminalOutput";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useCommandOutputStreaming } from "./CommandOutputPanel";
import { DiffStatLabel } from "./DiffStatLabel";
import { REVEAL_ON_TIMELINE_ROW_HOVER_CLASS } from "../ui/timeline-row-reveal";
import { Button } from "../ui/button";
import { NESTED_WORK_TYPE_CLASS, RESTART_NOTE_WORKING_CLS } from "../ui/work-log-recipes";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import {
  liveWorkEntryLabel,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { ThreadStateGlyph, THREAD_STATE_TEXT_CLASS } from "../ui/thread-state-glyph";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { cn } from "~/lib/utils";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type TimelineWorkEntry,
  type TimelineRow,
} from "./timelineRowContext";
import {
  TimelineRowTimestamp,
  ActivityShimmerOverlay,
  StreamingGlyph,
  RestartNoteTrigger,
} from "./TimelineRowParts";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import {
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import { THINKING_PREVIEW_PLUGINS, toolGroupSummaryIconName } from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow, resolveBlockedThreadStatus } from "./TimelineWorkGroupRows.logic";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  createdAt,
  headerCreatedAt,
  disclosureAnchorKey = anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
}: {
  anchorKey: string;
  /** The group header's time; a row inside the group drops its own time when it is the same. */
  createdAt: string;
  /** The time of an expanded fold's header above these rows. */
  headerCreatedAt?: string;
  disclosureAnchorKey?: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  isExpandedToolGroup: boolean;
  displayLabel?: string | undefined;
}) {
  const t = useT();
  const { workspaceRoot, routeThreadKey, onToggleWorkEntry, pendingApprovals } =
    use(TimelineRowCtx);
  const onToggleStandaloneEntry = (collapsed: boolean) =>
    onToggleWorkEntry(disclosureAnchorKey, collapsed);
  const nonEmptyEntries = groupedEntries.filter((entry) => {
    const item = entry.projectedItem?.item;
    return (
      (item?.type === "approval_request" && pendingApprovals.has(item.requestId)) ||
      workEntryIsVisibleInGroup(entry, isExpandedToolGroup)
    );
  });

  if (nonEmptyEntries.length === 0) return null;
  if (isExpandedToolGroup && nonEmptyEntries.every((entry) => entry.itemType === "reasoning")) {
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    return (
      <ExpandedWorkGroupEntries
        key={`${routeThreadKey}:${anchorKey}`}
        anchorKey={anchorKey}
        createdAt={createdAt}
        disclosureAnchorKey={disclosureAnchorKey}
        entries={nonEmptyEntries}
        workspaceRoot={workspaceRoot}
      />
    );
  }

  return (
    <section aria-label={t("Activity")}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          headerCreatedAt={headerCreatedAt}
          onToggleEntry={onToggleStandaloneEntry}
        />
      ))}
    </section>
  );
});

function WorkingTimer({ createdAt }: { createdAt: string }) {
  return (
    <span
      ref={tickTextContent(() => formatWorkingTimerNow(createdAt), true)}
      className="tabular-nums"
    />
  );
}

const compactWorkEntryHeight = 28;

const LINE_BREAKS = /\r?\n/;

function ExpandedWorkGroupEntries({
  anchorKey,
  createdAt,
  disclosureAnchorKey,
  entries,
  workspaceRoot,
}: {
  anchorKey: string;
  createdAt: string;
  disclosureAnchorKey: string;
  entries: TimelineWorkEntry[];
  workspaceRoot: string | undefined;
}) {
  const t = useT();
  const { workGroupViewState: viewState, onToggleWorkEntry } = use(TimelineRowCtx);
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  // Capture the pre-change edge once per incoming array, before new layout
  // metrics arrive. Edge/viewport changes never turn a status update into a follow.
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const groupView = {
    createdAt,
    state: viewState,
    onToggleEntry: (collapsed: boolean) => onToggleWorkEntry(disclosureAnchorKey, collapsed),
  };
  const updateScrollFades = () => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  };

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      // Bootstrap can report the restored target before the DOM has applied it.
      // Reconcile once at load, before releasing the measured anchor row.
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- observes the list scroller and its content with ResizeObserver to update scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    updateScrollFades();
    const content = element.firstElementChild;
    return observeResize(content ? [element, content] : element, updateScrollFades);
  }, [updateScrollFades]);

  const renderEntry = ({ item }: { item: TimelineWorkEntry }) => (
    <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? compactWorkEntryHeight) - compactWorkEntryHeight,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewCtx value={groupView}>
      <WorkLogList>
        <LegendList
          ref={listRef}
          data={entries}
          extraData={workspaceRoot}
          keyExtractor={workEntryKey}
          renderItem={renderEntry}
          estimatedItemSize={compactWorkEntryHeight}
          drawDistance={240}
          recycleItems
          {...(initialScrollIndex ? { initialScrollIndex } : {})}
          maintainScrollAtEnd={
            appendState.follow ? { animated: false, on: { dataChange: true } } : false
          }
          maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
          // Measure the restored row even when an intra-row offset puts its
          // estimated bounds outside the list's small bootstrap render window.
          {...(restoringPosition && initialScrollIndex
            ? { alwaysRender: { indices: [initialScrollIndex.index] } }
            : {})}
          maintainVisibleContentPosition
          onLoad={handleLoad}
          onScroll={handleScroll}
          onLayout={updateScrollFades}
          onItemSizeChanged={updateExpandedContentHeight}
          tabIndex={0}
          role="region"
          aria-label={t("Tool calls")}
          data-tool-group-scroll
          style={{ maxHeight: `calc(min(18rem, 50dvh) + ${expandedContentHeight}px)` }}
          className={cn(
            "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
            NESTED_WORK_TYPE_CLASS,
            getVirtualizedScrollFadeClassName(fades),
          )}
        />
      </WorkLogList>
    </WorkGroupViewCtx>
  );
}

const workEntryKey = (entry: TimelineWorkEntry) => entry.id;

export function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const t = useT();
  const ctx = use(TimelineRowCtx);
  const {
    isCompacting,
    isPreparingWorktree,
    backgroundWorktreeSetup,
    threadStatusPill,
    liveAnswerPreview,
  } = use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  const shimmer = isPreparingWorktree || compacting;
  // The sidebar's own status says when the turn is blocked on the user. The line keeps
  // the turn's timer, but the needs mark replaces the running spinner.
  const needsUser = resolveBlockedThreadStatus(threadStatusPill);
  const live = shimmer || needsUser ? undefined : row.live;
  const running = live?.entries.at(-1);
  const startedAt = running?.createdAt ?? row.createdAt;
  const label = isPreparingWorktree ? (
    t("Setting up worktree…")
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} />
  ) : needsUser ? (
    <span className={THREAD_STATE_TEXT_CLASS.needs}>{needsUser.label}</span>
  ) : running ? (
    <LiveCallLabel entry={running} />
  ) : live?.thought ? (
    <ChatMarkdown
      inline
      text={liveThoughtLine(live.thought.detail ?? "")}
      cwd={ctx.markdownCwd}
      parseRawHtml={false}
      extraRemarkPlugins={THINKING_PREVIEW_PLUGINS}
    />
  ) : live && live.subagents > 0 ? (
    live.subagents === 1 ? (
      t("Waiting for 1 subagent")
    ) : (
      t("Waiting for {count} subagents", { count: live.subagents })
    )
  ) : (
    (liveAnswerPreview ?? t("Working"))
  );
  const line = (
    <>
      {needsUser ? (
        <ThreadStateGlyph state="needs" className={THREAD_STATE_TEXT_CLASS.needs} />
      ) : (
        <StreamingGlyph />
      )}
      <span
        ref={shimmer ? observeVisibleAnimation : undefined}
        className="relative min-w-0 truncate text-foreground"
      >
        {label}
        {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
      </span>
      {startedAt && !compacting && !isPreparingWorktree ? (
        <span className="shrink-0 text-muted-foreground">
          <WorkingTimer createdAt={startedAt} />
        </span>
      ) : null}
    </>
  );
  const lineClassName =
    "flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-(--r-ctl) px-1 text-left text-body text-(--t2) tabular-nums max-phone:px-0";
  return (
    // The clock ticks every second, so the line stays out of any live region; turn status
    // changes are announced by ThreadActivityAnnouncer.
    <div className="group/timeline-row" aria-live="off">
      <div className="flex min-w-0 items-center gap-2">
        {live && live.entries.length > 0 ? (
          <button
            type="button"
            data-working-row=""
            aria-expanded={live.expanded}
            onClick={() => ctx.onToggleWorkGroup(live.groupId, row.id)}
            className={cn(
              lineClassName,
              "cursor-pointer hover:bg-(--hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
            )}
          >
            {line}
          </button>
        ) : (
          <div data-working-row="" className={lineClassName}>
            {line}
          </div>
        )}
        {backgroundWorktreeSetup ? (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        ) : null}
        {row.notice && !shimmer ? (
          <RestartNoteTrigger note={row.notice} className={RESTART_NOTE_WORKING_CLS} />
        ) : null}
      </div>
      {running ? <LiveCommandTail entry={running} /> : null}
    </div>
  );
}

function LiveCallLabel({ entry }: { entry: TimelineWorkEntry }) {
  const ctx = use(TimelineRowCtx);
  const threadTarget = useThreadReadTarget(entry, ctx.activeThreadEnvironmentId);
  const label = liveWorkEntryLabel(entry, ctx.workspaceRoot, true);
  const threadLabel = threadReadLabel(label, threadTarget);
  return threadLabel ? (
    <ThreadReadLabel
      label={threadLabel}
      environmentId={ctx.activeThreadEnvironmentId}
      linked={false}
    />
  ) : (
    label
  );
}

/** How many output lines of a running command sit under the live line. */
const LIVE_TAIL_LINES = 2;

function TailText({ text }: { text: string }) {
  const lines = terminalOutputSpans(text, TERMINAL_PALETTES.dark)
    .map((span) => span.text)
    .join("")
    .split(LINE_BREAKS)
    .filter((line) => line.trim().length > 0)
    .slice(-LIVE_TAIL_LINES);
  if (lines.length === 0) return null;
  return (
    <pre
      data-live-output=""
      className="ms-6 mt-1 mb-0 overflow-hidden font-mono text-xs leading-5 text-muted-foreground"
    >
      {lines.map((line, index) => (
        // The tail is positional: the same text can repeat on both lines.
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="truncate">
          {line}
        </div>
      ))}
    </pre>
  );
}

function StreamedCommandTail({ threadId, itemId }: { threadId: ThreadId; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const input = { threadId, itemId };
  const { data } = useEnvironmentQuery<CommandOutputView, unknown>(
    ctx.turnItemSource
      ? ctx.turnItemSource.commandOutput(input)
      : orchestrationEnvironment.v2.commandOutput({
          environmentId: ctx.activeThreadEnvironmentId,
          input,
        }),
  );
  return <TailText text={data?.output.text ?? ""} />;
}

function LiveCommandTail({ entry }: { entry: TimelineWorkEntry }) {
  const ctx = use(TimelineRowCtx);
  const streaming = useCommandOutputStreaming(ctx.activeThreadEnvironmentId);
  const projected = entry.projectedItem;
  if (projected?.item.type !== "command_execution") return null;
  return streaming || ctx.turnItemSource ? (
    <StreamedCommandTail threadId={projected.sourceThreadId} itemId={projected.sourceItemId} />
  ) : (
    <TailText text={projected.item.output ?? ""} />
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const t = useT();
  const ctx = use(TimelineRowCtx);
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? t("Setup script");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={t("Background setup is still running: {script}. Show setup progress.", {
              script: scriptName,
            })}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">{t("Background setup")}</span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          {t("Compacting for")} <WorkingTimer createdAt={createdAt} />
        </span>
      ) : (
        t("Compacting…")
      )}
    </span>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const label = row.boardSummary ?? row.summary;
  return (
    <WorkLogButton
      aria-label={label}
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
      icon={
        <ToolActivityIconView
          icon={row.toolIcon}
          fallbackName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}
          className="block size-3.5 shrink-0 stroke-2"
          muted
        />
      }
      label={
        <span className="block truncate text-body text-(--t2) @max-[560px]/pane:line-clamp-2 @max-[560px]/pane:whitespace-normal">
          {label}
        </span>
      }
      meta={
        <>
          {row.diffStat ? (
            <DiffStatLabel
              additions={row.diffStat.additions}
              deletions={row.diffStat.deletions}
              layout="inline"
              className="shrink-0 text-xs"
            />
          ) : null}
          <MorphIcon
            className={cn(
              "-ms-1 size-3.5 shrink-0 text-(--houston)",
              !row.expanded && REVEAL_ON_TIMELINE_ROW_HOVER_CLASS,
            )}
            icon={row.expanded ? ChevronDown : ChevronRight}
          />
          {row.expanded ? null : (
            <TimelineRowTimestamp createdAt={row.createdAt} timestampFormat={ctx.timestampFormat} />
          )}
        </>
      }
    />
  );
}
