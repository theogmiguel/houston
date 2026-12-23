import { Fragment, useState, type ReactNode } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";

/** The tray's line kinds, from the top of the tray down. */
const TRAY_RANK = {
  limit: 0,
  error: 0,
  compact: 1,
  editing: 1,
  banner: 2,
  task: 3,
  queue: 4,
  changes: 5,
} as const;

export type TrayLineKind = keyof typeof TRAY_RANK;

/** Lines that share one wrapper, such as the queued messages' list. */
export interface TrayLineGroup {
  readonly key: string;
  readonly render: (rows: ReactNode) => ReactNode;
}

export interface TrayLine {
  readonly key: string;
  readonly kind: TrayLineKind;
  readonly row: ReactNode;
  readonly group?: TrayLineGroup;
  /** Stays in sight when the other lines fold. */
  readonly pinned?: boolean;
}

/** More lines than this fold, so the tray never outgrows the card it sits behind. */
const TRAY_VISIBLE_LINES = 3;

export type TrayTone = "neutral" | "warning" | "danger";

const ICON_TONE_CLS: Record<TrayTone, string> = {
  neutral: "text-muted-foreground",
  warning: "text-(--warn-ink)",
  danger: "text-(--danger-fill)",
};

/** A line whose own details open under its row; the rule above it covers both. */
export const COMPOSER_TRAY_BLOCK_CLS = "flex min-w-0 flex-col border-t border-(--card-edge)";

/**
 * A notice's title, then its muted detail. The detail gives way first; in a narrow composer it
 * takes a second line, so the title and the actions keep the first one.
 */
export const COMPOSER_TRAY_NOTICE_CLS =
  "flex min-w-0 grow items-center gap-x-2 [&>*]:min-w-0 [&>*]:truncate [&>*+*]:w-0 [&>*+*]:grow [&>*+*]:text-muted-foreground @max-[400px]/composer-surface:flex-col @max-[400px]/composer-surface:items-stretch @max-[400px]/composer-surface:py-1 @max-[400px]/composer-surface:[&>*+*]:w-auto";

/** One line's layout: icon, text, muted detail, then actions at the end. */
export function ComposerTrayRow({
  icon,
  tone = "neutral",
  children,
  meta,
  actions,
  ruled = false,
  iconInheritsColor = false,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  readonly icon?: ReactNode;
  readonly tone?: TrayTone;
  readonly children: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  /** Draws the hairline above the row, for a row with no wrapper that draws it. */
  readonly ruled?: boolean;
  /** For an icon that carries its own colour. */
  readonly iconInheritsColor?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-8.5 min-w-0 flex-wrap items-center gap-x-2 ps-3 pe-1.5",
        ruled && "border-t border-(--card-edge)",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span
          aria-hidden
          className={cn(
            "flex shrink-0 items-center [&>svg]:size-3.5 [&>svg]:shrink-0",
            iconInheritsColor ? "text-inherit" : ICON_TONE_CLS[tone],
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-24 flex-1 items-center gap-2 whitespace-nowrap">
        <span className="contents text-foreground">{children}</span>
        {meta ? <span className="contents text-muted-foreground">{meta}</span> : null}
      </span>
      {actions ? <span className="ms-auto flex shrink-0 items-center gap-1">{actions}</span> : null}
    </div>
  );
}

/**
 * One frame tucked behind the composer card, one line for each thing worth knowing before a send.
 * `detached` stands it alone, under a card that replaced the composer.
 */
export function ComposerTray({
  lines,
  detached = false,
  className,
}: {
  readonly lines: ReadonlyArray<TrayLine>;
  readonly detached?: boolean;
  readonly className?: string;
}) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  if (lines.length === 0) return null;
  const ordered = lines.toSorted((left, right) => TRAY_RANK[left.kind] - TRAY_RANK[right.kind]);
  const folds = ordered.length > TRAY_VISIBLE_LINES;
  const pinned = ordered.filter((line) => line.pinned);
  const shown = ordered
    .filter((line) => !line.pinned)
    .slice(0, Math.max(0, TRAY_VISIBLE_LINES - pinned.length));
  const visible =
    folds && !showAll
      ? ordered.filter((line) => pinned.includes(line) || shown.includes(line))
      : ordered;
  // Consecutive lines of one group share its wrapper.
  const runs: { group: TrayLineGroup | undefined; lines: TrayLine[] }[] = [];
  for (const line of visible) {
    const last = runs.at(-1);
    if (last && line.group !== undefined && last.group?.key === line.group.key) {
      last.lines.push(line);
    } else {
      runs.push({ group: line.group, lines: [line] });
    }
  }
  return (
    <div
      data-composer-tray={detached ? "detached" : "attached"}
      className={cn(
        "relative z-0 flex min-w-0 flex-col overflow-hidden border border-(--card-edge) bg-(--pane-head) text-xs text-secondary-foreground",
        detached ? "rounded-xl" : "mx-3.5 -mb-4 rounded-t-xl border-b-0 pb-4",
        className,
      )}
    >
      <div className="-mt-px flex min-w-0 flex-col">
        {runs.map((run) => {
          const rows = run.lines.map((line) => <Fragment key={line.key}>{line.row}</Fragment>);
          const key = run.lines[0]!.key;
          return <Fragment key={run.group?.key ?? key}>{run.group?.render(rows) ?? rows}</Fragment>;
        })}
        {folds ? (
          <button
            type="button"
            aria-expanded={showAll}
            className="flex h-8.5 cursor-pointer items-center border-t border-(--card-edge) ps-3 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            // Keeps the composer focused; keyboard activation still works.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll
              ? t("Show less")
              : t("{count} more", { count: ordered.length - visible.length })}
          </button>
        ) : null}
      </div>
    </div>
  );
}
