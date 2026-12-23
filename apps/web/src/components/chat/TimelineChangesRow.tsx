import type { ScopedThreadRef } from "@houston-app/contracts";
import { useSyncLayout } from "@legendapp/list/react";
import { ChevronDown, ChevronRight } from "lucide";
import { PencilIcon } from "lucide-react";
import {
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { formatWorkspaceRelativePath, splitChangePath } from "../../filePathDisplay";
import { filePillDragHandlers } from "~/lib/filePillDrag";
import { MorphIcon } from "~/components/MorphIcon";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  TIMELINE_CHANGE_FILE_CLS,
  TIMELINE_CHANGE_LINK_NAME_CLS,
  TIMELINE_CHANGE_STAT_CLS,
} from "../ui/timeline-changes-recipes";
import { REVEAL_ON_TIMELINE_ROW_HOVER_CLASS } from "../ui/timeline-row-reveal";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { useT } from "~/i18n/useT";

export interface TimelineChangeFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

/**
 * One edited file as a work row: its name opens the diff in the panel, and the row itself opens
 * `detail`, the change drawn in place.
 */
export function TimelineChangesRow({
  file,
  workspaceRoot,
  threadRef,
  onOpenDiff,
  detail,
}: {
  readonly file: TimelineChangeFile;
  readonly workspaceRoot?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
  readonly detail?: ReactNode;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const syncTimelineLayout = useSyncLayout();
  const toggleExpanded = () => {
    setExpanded((current) => !current);
    // Measure the new height before paint instead of waiting for LegendList's deferred pass.
    syncTimelineLayout();
  };
  const label = formatWorkspaceRelativePath(file.path, workspaceRoot);
  const { name } = splitChangePath(label);
  const toggleProps =
    detail === undefined
      ? {}
      : {
          role: "button" as const,
          tabIndex: 0 as const,
          "aria-expanded": expanded,
          "aria-label": t("Edited {name}", { name: label }),
          onClick: toggleExpanded,
          onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
            if (event.target !== event.currentTarget) return;
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            toggleExpanded();
          },
        };
  return (
    <WorkLogRow
      data-timeline-changes=""
      {...toggleProps}
      icon={<PencilIcon aria-hidden />}
      label={
        <span className="flex min-w-0 items-center gap-1">
          <span className="shrink-0">{t("Edited")}</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t("Open diff for {path}", { path: label })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDiff?.();
                  }}
                  className={TIMELINE_CHANGE_FILE_CLS}
                  {...filePillDragHandlers({
                    path: file.path,
                    workspaceRoot,
                    ...(threadRef === undefined ? {} : { threadRef }),
                    title: label,
                  })}
                />
              }
            >
              {name}
            </TooltipTrigger>
            <TooltipPopup>{file.path}</TooltipPopup>
          </Tooltip>
        </span>
      }
      meta={
        <>
          {hasNonZeroStat(file) ? (
            <DiffStatLabel
              additions={file.additions}
              deletions={file.deletions}
              layout="inline"
              className={TIMELINE_CHANGE_STAT_CLS}
            />
          ) : null}
          {detail === undefined ? null : (
            <MorphIcon
              className={cn(
                "-ms-1 size-3.5 shrink-0 text-(--houston)",
                !expanded && REVEAL_ON_TIMELINE_ROW_HOVER_CLASS,
              )}
              icon={expanded ? ChevronDown : ChevronRight}
            />
          )}
        </>
      }
    >
      {expanded && detail !== undefined ? (
        <WorkLogDetails kind="panel">{detail}</WorkLogDetails>
      ) : null}
    </WorkLogRow>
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
    <div data-timeline-changes="" className="flex min-w-0 flex-wrap items-center gap-x-5">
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
                className={TIMELINE_CHANGE_STAT_CLS}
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
