import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef } from "@houston-app/contracts";
import { formatTokens, formatUsd } from "@houston-app/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { FolderIcon, SquareTerminalIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useT } from "~/i18n/useT";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { cn } from "../../lib/utils";
import { useHiddenThreadKeys, useProjects, useThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { threadStatusKind, threadStatusWord } from "../../threads/statusWord";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { ThreadStatusKindInkGlyph } from "../ui/thread-state-glyph";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderMark } from "./UsageProviderMark";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import {
  rankUsage,
  wholePercents,
  type RankingGrouping,
  type RankingRow,
  type RankingSource,
  type RankingThread,
} from "./usageRanking";

/** The list answers "what is the big spender"; the tail folds into one row. */
const ROWS_SHOWN = 7;

export const RANKING_PERIODS = [
  { value: "session", label: "This session" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
] as const;
export type RankingPeriod = (typeof RANKING_PERIODS)[number]["value"];

const GROUPINGS = [
  { value: "threads", label: "Threads", column: "Thread" },
  { value: "projects", label: "Projects", column: "Project" },
  { value: "models", label: "Models", column: "Model" },
] as const;

interface RowView {
  readonly key: string;
  readonly glyph: ReactNode;
  readonly name: string;
  readonly detail?: string;
  readonly color?: string;
  readonly open?: () => void;
  readonly quiet?: boolean;
}

/** What a row needs of a thread, live or archived. */
type ListedThread = Pick<EnvironmentThreadShell, "title" | "projectId" | "lineage"> & {
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"];
  readonly live?: EnvironmentThreadShell;
};

/** The thread a sub-agent's usage belongs to; forks are threads of their own. */
function rootThreadOf(
  shells: ReadonlyMap<string, ListedThread>,
  thread: RankingThread,
): RankingThread {
  let current = thread;
  const seen = new Set<string>();
  for (;;) {
    const key = scopedThreadKey(scopeThreadRef(current.environmentId, current.threadId));
    const shell = shells.get(key);
    if (shell === undefined || seen.has(key)) return current;
    seen.add(key);
    const parent =
      shell.delegatedFrom ??
      (shell.lineage.relationshipToParent === "subagent" && shell.lineage.parentThreadId !== null
        ? { environmentId: current.environmentId, threadId: shell.lineage.parentThreadId }
        : undefined);
    if (parent === undefined) return current;
    const parentKey = scopedThreadKey(scopeThreadRef(parent.environmentId, parent.threadId));
    if (!shells.has(parentKey)) return current;
    current = { environmentId: parent.environmentId, threadId: parent.threadId };
  }
}

export function UsageRanking({
  sources,
  loading,
  periods,
  period,
  onPeriodChange,
  periodHint,
  grouping,
  onGroupingChange,
  threadsAvailable,
  environments,
  onSelectModel,
  note,
}: {
  readonly sources: readonly RankingSource[];
  readonly loading: boolean;
  readonly periods: readonly RankingPeriod[];
  readonly period: RankingPeriod;
  readonly onPeriodChange: (period: RankingPeriod) => void;
  readonly periodHint: (period: RankingPeriod) => string | undefined;
  readonly grouping: RankingGrouping;
  readonly onGroupingChange: (grouping: RankingGrouping) => void;
  /** False when no selected server can tell which thread used what. */
  readonly threadsAvailable: boolean;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly isConnected: boolean;
  }>;
  readonly onSelectModel: (key: string) => void;
  readonly note: string | null;
}) {
  const t = useT();
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const liveShells = useThreadShells();
  const archived = useArchivedThreadSnapshots(
    environments.map((environment) => environment.environmentId),
  );
  const projects = useProjects();
  const hiddenKeys = useHiddenThreadKeys();
  const shownGrouping = threadsAvailable ? grouping : "models";

  const shells = new Map<string, ListedThread>();
  for (const { environmentId, snapshot } of archived.snapshots) {
    for (const thread of snapshot.threads) {
      shells.set(scopedThreadKey(scopeThreadRef(environmentId, thread.id)), thread);
    }
  }
  for (const thread of liveShells) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    shells.set(key, { ...thread, live: thread });
  }

  const projectTitles = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const machine = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId);
  const ranking = rankUsage(shownGrouping, sources, (thread) => rootThreadOf(shells, thread));
  const rows = ranking.rows;
  const foldable = rows.length > ROWS_SHOWN + 1;
  const visible = foldable && !all ? rows.slice(0, ROWS_SHOWN) : rows;
  const rest = rows.slice(visible.length);
  const percents = wholePercents(
    rows.map((row) => (ranking.shareOf === "cost" ? row.costUsd : row.tokens)),
  );
  const restPercent = percents.slice(visible.length).reduce((sum, value) => sum + value, 0);
  // The folded row can outweigh every listed one, and its bar must still fit the column.
  const max = Math.max(...percents, restPercent, 1);

  const openThread = (ref: ScopedThreadRef) => () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });

  const view = (row: RankingRow): RowView => {
    const { target } = row;
    if (target.type === "unlinked") {
      return {
        key: row.key,
        glyph: <SquareTerminalIcon aria-hidden className="size-3.5 text-muted-foreground" />,
        name: t("Not linked to a thread"),
        detail: t("Terminal sessions and deleted threads"),
      };
    }
    if (target.type === "model") {
      return {
        key: row.key,
        glyph: <ProviderMark provider={target.provider} className="size-3.5" />,
        name: target.model,
        color: PROVIDER_PRESENTATION[target.provider].color,
        open: () => onSelectModel(`${target.provider}:${target.model}`),
      };
    }
    const environment = machine(target.environmentId);
    const machineLabel = environments.length > 1 ? environment?.label : undefined;
    if (target.type === "project") {
      const title = projectTitles.get(
        scopedProjectKey(scopeProjectRef(target.environmentId, target.projectId)),
      );
      return {
        key: row.key,
        glyph: <FolderIcon aria-hidden className="size-3.5 text-muted-foreground" />,
        name: title ?? t("Project not listed"),
        ...(machineLabel ? { detail: machineLabel } : {}),
      };
    }
    const ref = scopeThreadRef(target.environmentId, target.threadId);
    const key = scopedThreadKey(ref);
    const shell = shells.get(key);
    if (shell === undefined || hiddenKeys.has(key)) {
      const offline = environment !== undefined && !environment.isConnected;
      return {
        key: row.key,
        glyph: <SquareTerminalIcon aria-hidden className="size-3.5 text-muted-foreground" />,
        name:
          shell !== undefined
            ? t("Hidden thread")
            : offline
              ? t("Thread on {machine}", { machine: environment.label })
              : t("Thread not listed"),
        detail: offline
          ? t("That machine is offline")
          : shell !== undefined
            ? t("Its tag is hidden")
            : t("It may have been removed"),
        quiet: true,
      };
    }
    const { live } = shell;
    const isArchived = live === undefined || live.archivedAt !== null;
    const pill = isArchived ? null : resolveThreadStatusPill({ thread: live });
    const kind = live === undefined || pill === null ? "idle" : threadStatusKind(live, pill.state);
    const word = live === undefined || pill === null ? null : threadStatusWord(live, pill.state);
    const share = row.subagents
      ? ranking.shareOf === "cost"
        ? row.subagents.costUsd / row.costUsd
        : row.subagents.tokens / row.tokens
      : 0;
    return {
      key: row.key,
      glyph: (
        <span>
          <ThreadStatusKindInkGlyph kind={kind} />
          <span className="sr-only">{word ?? t("Idle")}</span>
        </span>
      ),
      name: shell.title,
      detail: [
        projectTitles.get(scopedProjectKey(scopeProjectRef(target.environmentId, shell.projectId))),
        isArchived ? t("Archived") : undefined,
        machineLabel,
        row.subagents
          ? t("{count} sub-agents, {percent}% of it", {
              count: row.subagents.count,
              percent: Math.round(share * 100),
            })
          : undefined,
      ]
        .filter(Boolean)
        .join(" · "),
      open: openThread(ref),
    };
  };

  const column = GROUPINGS.find((option) => option.value === shownGrouping)!.column;
  return (
    <section aria-label={t("What is using it")} data-usage-ranking="">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-base font-emphasis">{t("What is using it")}</h2>
        <ToggleGroup
          className="max-phone:*:h-11"
          aria-label={t("Group by")}
          value={[shownGrouping]}
          onValueChange={(next) => next[0] && onGroupingChange(next[0] as RankingGrouping)}
        >
          {GROUPINGS.filter((option) => threadsAvailable || option.value === "models").map(
            (option) => (
              <Toggle key={option.value} value={option.value}>
                {t(option.label)}
              </Toggle>
            ),
          )}
        </ToggleGroup>
        <ToggleGroup
          className="max-w-full overflow-x-auto max-phone:*:h-11 @3xl:ml-auto"
          aria-label={t("Period")}
          value={[period]}
          onValueChange={(next) => next[0] && onPeriodChange(next[0] as RankingPeriod)}
        >
          {RANKING_PERIODS.filter(({ value }) => periods.includes(value)).map(
            ({ value, label }) => (
              <Toggle key={value} value={value} title={periodHint(value)}>
                {t(label)}
              </Toggle>
            ),
          )}
        </ToggleGroup>
      </div>
      {loading ? (
        <div aria-busy className="mt-9 border-t border-border">
          <span className="sr-only">{t("Reading usage")}</span>
          {["a", "b", "c"].map((row) => (
            <div key={row} className="flex h-11 items-center gap-2.5 border-b border-border">
              <Skeleton shape="pill" className="size-3.5" />
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="ms-auto h-3.5 w-24" />
            </div>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="mt-3 border-t border-border py-4 text-sm text-muted-foreground">
          {t("No use in this period.")}
        </p>
      ) : (
        <table className="mt-3 w-full table-fixed text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 text-left font-normal">{t(column)}</th>
              <th className="w-20 py-1.5 text-left font-normal @md:w-[26%]">
                {ranking.shareOf === "cost" ? t("Share of cost") : t("Share of tokens")}
              </th>
              <th className="w-20 py-1.5 text-right font-normal">{t("Tokens")}</th>
              <th className="hidden w-24 py-1.5 text-right font-normal @2xl:table-cell">
                {t("API price")}
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <Row key={row.key} view={view(row)} row={row} percent={percents[index]!} max={max} />
            ))}
            {rest.length > 0 ? (
              <Row
                view={{ key: "rest", glyph: null, name: t("Everything else"), quiet: true }}
                row={{
                  tokens: rest.reduce((sum, row) => sum + row.tokens, 0),
                  costUsd: rest.reduce((sum, row) => sum + row.costUsd, 0),
                  unpriced: rest.every((row) => row.unpriced),
                }}
                percent={restPercent}
                max={max}
              />
            ) : null}
          </tbody>
        </table>
      )}
      {foldable && !loading ? (
        <Button variant="ghost" size="xs" className="mt-1 -ml-2" onClick={() => setAll(!all)}>
          {all ? t("Show fewer") : t("Show all {count}", { count: rows.length })}
        </Button>
      ) : null}
      {note ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}

function Row({
  view,
  row,
  percent,
  max,
}: {
  readonly view: RowView;
  readonly row: Pick<RankingRow, "tokens" | "costUsd" | "unpriced">;
  readonly percent: number;
  readonly max: number;
}) {
  const t = useT();
  const name = (
    <>
      <span className={cn("block truncate", view.quiet && "text-muted-foreground")}>
        {view.name}
      </span>
      {view.detail ? (
        <span className="block truncate text-xs text-muted-foreground">{view.detail}</span>
      ) : null}
    </>
  );
  return (
    <tr className={cn("relative h-11 border-b border-border", view.open && "hover:bg-hover")}>
      <td className="py-0.5 pr-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-4 shrink-0 place-items-center">{view.glyph}</span>
          {view.open ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                    onClick={view.open}
                  />
                }
              >
                {name}
              </TooltipTrigger>
              <TooltipPopup side="top">{view.name}</TooltipPopup>
            </Tooltip>
          ) : (
            <span className="min-w-0">{name}</span>
          )}
        </div>
      </td>
      <td>
        <div className="flex items-center gap-3 pr-4">
          <div aria-hidden className="hidden h-1 min-w-0 flex-1 @md:block">
            <div
              className="h-full rounded-full"
              style={{
                width: `${(percent / max) * 100}%`,
                backgroundColor: view.color ?? "var(--secondary-foreground)",
              }}
            />
          </div>
          <span className="ms-auto w-9 shrink-0 text-right">{percent}%</span>
        </div>
      </td>
      <td className="text-right text-muted-foreground">{formatTokens(row.tokens)}</td>
      <td className="hidden text-right text-muted-foreground @2xl:table-cell">
        {row.unpriced ? t("Unpriced") : formatUsd(row.costUsd)}
      </td>
    </tr>
  );
}
