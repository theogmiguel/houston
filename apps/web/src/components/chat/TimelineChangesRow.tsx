import type { OrchestrationV2CheckpointFileTotals, ScopedThreadRef } from "@houston-app/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { ChevronRightIcon, PencilIcon } from "lucide-react";
import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { formatWorkspaceRelativePath, splitChangePath } from "../../filePathDisplay";
import { filePillDragHandlers } from "~/lib/filePillDrag";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  TIMELINE_CHANGE_FILE_CLS,
  TIMELINE_CHANGE_ICON_CLS,
  TIMELINE_CHANGE_LINE_CLS,
  TIMELINE_CHANGE_LINK_NAME_CLS,
  TIMELINE_CHANGE_LINK_STAT_CLS,
  TIMELINE_CHANGE_MORE_CLS,
  TIMELINE_CHANGE_STAT_CLS,
  TIMELINE_CHANGE_TOGGLE_CLS,
} from "../ui/timeline-changes-recipes";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { useT } from "~/i18n/useT";

export interface TimelineChangeFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

/** A changed file's name as an openable, draggable link; its full path is the tooltip. */
export function TimelineFileLink({
  file,
  workspaceRoot,
  threadRef,
  onOpen,
  onContextMenu,
}: {
  readonly file: TimelineChangeFile;
  readonly workspaceRoot?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onOpen: () => void;
  readonly onContextMenu?: ((event: ReactMouseEvent<HTMLButtonElement>) => void) | undefined;
}) {
  const t = useT();
  const label = formatWorkspaceRelativePath(file.path, workspaceRoot);
  const { dir, name } = splitChangePath(label);
  const drag = filePillDragHandlers({
    path: file.path,
    workspaceRoot,
    ...(threadRef === undefined ? {} : { threadRef }),
    title: label,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={t("Open diff for {path}", { path: label })}
            onClick={onOpen}
            onContextMenu={onContextMenu}
            className={TIMELINE_CHANGE_FILE_CLS}
            {...drag}
          />
        }
      >
        {dir === "" ? null : <span className="shrink-0 text-(--t3)">{dir}</span>}
        <span className="min-w-0 truncate">{name}</span>
      </TooltipTrigger>
      <TooltipPopup>{file.path}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * A turn's changes as one quiet line: the first file, how many more, and the totals. The file
 * opens its diff and the trailing chevron opens the whole turn's. `detail` keeps a card's own
 * inline diff under the line, behind the pencil toggle.
 */
export function TimelineChangesRow({
  files,
  totals,
  workspaceRoot,
  threadRef,
  onOpenDiff,
  onOpenFile,
  onFileContextMenu,
  detail,
  defaultExpanded = false,
}: {
  readonly files: ReadonlyArray<TimelineChangeFile>;
  readonly totals: Pick<OrchestrationV2CheckpointFileTotals, "count" | "additions" | "deletions">;
  readonly workspaceRoot?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
  readonly onOpenFile: (path: string) => void;
  readonly onFileContextMenu?:
    | ((path: string, event: ReactMouseEvent<HTMLButtonElement>) => void)
    | undefined;
  readonly detail?: ReactNode;
  readonly defaultExpanded?: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const syncTimelineLayout = useSyncLayout();
  const toggleExpanded = () => {
    setExpanded((current) => !current);
    // Measure the new height before paint instead of waiting for LegendList's deferred pass.
    syncTimelineLayout();
  };
  const first = files[0];
  const count = totals.count.toLocaleString();
  const countLabel =
    totals.count === 1 ? t("{count} file", { count }) : t("{count} files", { count });
  const moreCount = Math.max(0, totals.count - 1);
  const moreLabel = t("+{count} more", { count: moreCount.toLocaleString() });
  const icon = (
    <PencilIcon aria-hidden className={cn(TIMELINE_CHANGE_ICON_CLS, "text-(--houston)")} />
  );

  return (
    <div data-timeline-changes="" className="min-w-0">
      <div className={TIMELINE_CHANGE_LINE_CLS}>
        {detail === undefined ? (
          icon
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={
              expanded
                ? t("Collapse {label}", { label: countLabel })
                : t("Expand {label}", { label: countLabel })
            }
            onClick={toggleExpanded}
            className={TIMELINE_CHANGE_TOGGLE_CLS}
          >
            {icon}
          </button>
        )}
        <span className="shrink-0">{t("Edited")}</span>
        {first === undefined ? (
          <span className="min-w-0 truncate text-(--t1)">{countLabel}</span>
        ) : (
          <TimelineFileLink
            file={first}
            workspaceRoot={workspaceRoot}
            {...(threadRef === undefined ? {} : { threadRef })}
            onOpen={() => onOpenFile(first.path)}
            {...(onFileContextMenu === undefined
              ? {}
              : {
                  onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => {
                    event.preventDefault();
                    onFileContextMenu(first.path, event);
                  },
                })}
          />
        )}
        {moreCount === 0 ? null : onOpenDiff === undefined ? (
          <span className="shrink-0">{moreLabel}</span>
        ) : (
          <button type="button" onClick={onOpenDiff} className={TIMELINE_CHANGE_MORE_CLS}>
            {moreLabel}
          </button>
        )}
        {hasNonZeroStat(totals) ? (
          <DiffStatLabel
            additions={totals.additions}
            deletions={totals.deletions}
            layout="inline"
            className={TIMELINE_CHANGE_STAT_CLS}
          />
        ) : null}
        {onOpenDiff === undefined ? null : (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            className="ms-auto shrink-0"
            aria-label={t("Open diff")}
            onClick={onOpenDiff}
          >
            <ChevronRightIcon aria-hidden className="size-3" />
          </Button>
        )}
      </div>
      {expanded && detail !== undefined ? <div className="mt-1">{detail}</div> : null}
    </div>
  );
}

/** Past this the links would push the answer's footer off screen; "+N more" opens the diff. */
const TOUCHED_FILES_SHOWN = 8;

/** The files a turn changed, as quiet links under its answer. */
export function TimelineTouchedFiles({
  files,
  resolvedTheme,
  workspaceRoot,
  threadRef,
  onOpenDiff,
  onOpenFile,
  onFileContextMenu,
}: {
  readonly files: ReadonlyArray<TimelineChangeFile>;
  readonly resolvedTheme: "light" | "dark";
  readonly workspaceRoot?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onOpenDiff: () => void;
  readonly onOpenFile: (path: string) => void;
  readonly onFileContextMenu: (path: string, event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const t = useT();
  const hidden = files.length - TOUCHED_FILES_SHOWN;
  return (
    <div data-timeline-changes="" className="flex min-w-0 flex-wrap items-center gap-x-4">
      {files.slice(0, TOUCHED_FILES_SHOWN).map((file) => {
        const label = formatWorkspaceRelativePath(file.path, workspaceRoot);
        const { name } = splitChangePath(label);
        return (
          <Tooltip key={file.path}>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  className="-mx-2 max-w-full"
                  aria-label={t("Open diff for {path}", { path: label })}
                  onClick={() => onOpenFile(file.path)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onFileContextMenu(file.path, event);
                  }}
                  {...filePillDragHandlers({
                    path: file.path,
                    workspaceRoot,
                    ...(threadRef === undefined ? {} : { threadRef }),
                    title: label,
                  })}
                />
              }
            >
              <PierreEntryIcon pathValue={file.path} kind="file" theme={resolvedTheme} />
              <span className={cn("min-w-0 truncate", TIMELINE_CHANGE_LINK_NAME_CLS)}>{name}</span>
              <DiffStatLabel
                additions={file.additions}
                deletions={file.deletions}
                layout="inline"
                className={cn("shrink-0", TIMELINE_CHANGE_LINK_STAT_CLS)}
              />
            </TooltipTrigger>
            <TooltipPopup>{file.path}</TooltipPopup>
          </Tooltip>
        );
      })}
      {hidden > 0 ? (
        <Button type="button" size="xs" variant="ghost-muted" onClick={onOpenDiff}>
          {t("+{count} more", { count: hidden.toLocaleString() })}
        </Button>
      ) : null}
    </div>
  );
}
