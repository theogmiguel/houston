import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useT, type Translate } from "~/i18n/useT";
import { cn } from "../../lib/utils";
import { searchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PaceChart } from "./PaceChart";
import {
  formatMoment,
  headline,
  isWarning,
  longerOutage,
  mostUrgentRow,
  rowName,
  rowVerdict,
  windowLength,
  type LimitRow,
  type LimitRowAccount,
} from "./usageLimitRows";
import { ProviderMark } from "./UsageProviderMark";

/** The spaces inside "2h 28m" and "3:15 PM", which a headline must not break at. */
const UNBREAKABLE_GAP = /(\d+[dh]) (?=\d+[hm])|(\d) (?=[AP]M)/g;

function accountName(entry: LimitRowAccount, index: number, t: Translate): string {
  return entry.account.displayName ?? t("Account {number}", { number: index + 1 });
}

export function UsageLimitsOverview({
  rows,
  now,
  hour12,
  holdSuggested,
  footnotes,
  onOpenAccounts,
}: {
  readonly rows: readonly LimitRow[];
  readonly now: number;
  readonly hour12: boolean;
  /** No selected machine holds threads at the limit yet. */
  readonly holdSuggested: boolean;
  readonly footnotes: readonly string[];
  readonly onOpenAccounts: () => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const focus = mostUrgentRow(rows);
  const [chosen, setChosen] = useState<string | null>(null);
  const [chosenAccount, setChosenAccount] = useState<string | null>(null);
  const shown = rows.find((row) => row.key === chosen) ?? focus;
  const entry =
    shown?.accounts.find(({ account }) => account.key === chosenAccount) ?? shown?.best ?? null;
  const later = longerOutage(rows, now, hour12, t);
  const resetCredits = new Map(
    rows.flatMap((row) =>
      row.accounts.map(({ account }) => [
        account.key,
        account.limits.resetCredits?.availableCount ?? 0,
      ]),
    ),
  );
  const credits = [...resetCredits.values()].reduce((sum, count) => sum + count, 0);
  const title = headline(rows, now, hour12, t).replace(UNBREAKABLE_GAP, "$1$2\u00a0");

  return (
    <section aria-label={t("Limits")} data-usage-limits="">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-[28rem]">
          <h2 className="max-w-[60ch] text-2xl font-emphasis tracking-tight text-balance tabular-nums max-phone:text-xl">
            {title}
          </h2>
          {later ? (
            <p className="mt-1 text-sm text-muted-foreground tabular-nums">{later}</p>
          ) : null}
        </div>
        {holdSuggested && focus && isWarning(focus) ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void navigate({
                to: "/settings/threads",
                hash: searchableSetting("snooze-limited-threads").id,
              })
            }
          >
            {t("Hold threads at the limit")}
          </Button>
        ) : null}
      </div>
      {shown && entry ? (
        <div className="mt-6 grid gap-x-8 gap-y-5 @3xl:grid-cols-[minmax(0,1fr)_22rem]">
          <figure className="min-w-0">
            <figcaption className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {shown.provider ? (
                <ProviderMark provider={shown.provider} className="size-3.5" />
              ) : null}
              <span className="text-foreground">{rowName(shown, t)}</span>
              <span>{windowLength(shown.durationMins, t)}</span>
              {entry.account.environments.length > 0 ? (
                <span className="truncate">
                  {entry.account.environments.map((environment) => environment.label).join(", ")}
                </span>
              ) : null}
              {shown.accounts.length > 1 ? (
                <ToggleGroup
                  className="ms-auto max-phone:*:h-11"
                  aria-label={t("Account")}
                  value={[entry.account.key]}
                  onValueChange={(next) => next[0] && setChosenAccount(next[0])}
                >
                  {shown.accounts.map((member, index) => (
                    <Toggle key={member.account.key} value={member.account.key}>
                      {accountName(member, index, t)}
                    </Toggle>
                  ))}
                </ToggleGroup>
              ) : null}
            </figcaption>
            <PaceChart
              key={`${shown.key}:${entry.account.key}`}
              row={shown}
              entry={entry}
              now={now}
              hour12={hour12}
            />
          </figure>
          <div className="flex min-w-0 flex-col gap-0.5">
            {rows.map((row) => (
              <WindowRow
                key={row.key}
                row={row}
                now={now}
                hour12={hour12}
                selected={row.key === shown.key}
                onSelect={() => {
                  setChosen(row.key);
                  setChosenAccount(null);
                }}
              />
            ))}
            {credits > 0 ? (
              <span className="px-1">
                <Button variant="ghost" size="xs" onClick={onOpenAccounts}>
                  {t("{count} reset credits banked", { count: credits })}
                </Button>
              </span>
            ) : null}
            {footnotes.map((note) => (
              <p key={note} className="px-2.5 pt-2 text-xs break-words text-muted-foreground">
                {note}
              </p>
            ))}
          </div>
        </div>
      ) : footnotes.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1">
          {footnotes.map((note) => (
            <p key={note} className="text-sm text-muted-foreground">
              {note}
            </p>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function WindowRow({
  row,
  now,
  hour12,
  selected,
  onSelect,
}: {
  readonly row: LimitRow;
  readonly now: number;
  readonly hour12: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const t = useT();
  const { resetsAt } = row.best.projection;
  const atLimit = row.accounts.filter((entry) => entry.projection.status === "limit").length;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "grid cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2.5 py-1.5 text-left tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        selected ? "bg-muted" : "hover:bg-hover",
      )}
    >
      {row.provider ? <ProviderMark provider={row.provider} className="size-3.5" /> : <span />}
      <span className="truncate text-sm">
        {rowName(row, t)}
        {row.accounts.length > 1 ? (
          <span className="text-muted-foreground">
            {" "}
            {atLimit > 0 && atLimit < row.accounts.length
              ? t("{atLimit} of {count} accounts at limit", {
                  atLimit,
                  count: row.accounts.length,
                })
              : t("{count} accounts", { count: row.accounts.length })}
          </span>
        ) : null}
      </span>
      <span className="text-right text-sm">
        {t("{percent}% left", { percent: row.leftPercent })}
      </span>
      <span />
      <span
        className={cn(
          "truncate text-xs",
          isWarning(row) ? "font-emphasis text-status-input-ink" : "text-muted-foreground",
        )}
      >
        {rowVerdict(row, now, hour12, t)}
      </span>
      <span className="text-right text-xs text-muted-foreground">
        {resetsAt === null
          ? ""
          : t("Resets {moment}", { moment: formatMoment(resetsAt, now, hour12) })}
      </span>
    </button>
  );
}
