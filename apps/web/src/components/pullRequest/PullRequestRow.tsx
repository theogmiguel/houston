import type { PullRequestAction } from "@houston-app/contracts";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { memo, type ReactNode, type RefCallback } from "react";

import { useT } from "~/i18n/useT";
import { getSourceControlPresentationForKind } from "~/sourceControlPresentation";

import { ListItem, type ListNoteTone } from "../ui/list-page";
import { PullRequestChecksUnknown } from "../ui/pull-request-checks-unknown";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PullRequestChangeBreakdownStat } from "./PullRequestChangeBreakdownStat";
import { PullRequestChecksPopover } from "./PullRequestChecksPopover";
import { openOnHostLabel, showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";
import {
  PULL_REQUEST_WAITING_ON_LABEL,
  pullRequestTurn,
  pullRequestWaitingOn,
  type EnvironmentPullRequestEntry,
} from "./pullRequestList.logic";
import { PullRequestLabelChip, PullRequestStateGlyph } from "./pullRequestPresentation";
import {
  PullRequestSpeedActions,
  type PullRequestSpeedActionResult,
} from "./PullRequestSpeedActions";
import { PullRequestStackPopover } from "./PullRequestStackPopover";

// These providers put checks on the row; the others need the request opened.
const CHECK_STATE_KNOWN_PROVIDERS = new Set(["github", "gitcafe", "gitlab"]);
const LABEL_LIMIT = 2;

export type PullRequestRowTarget = Pick<
  EnvironmentPullRequestEntry,
  "environmentId" | "projectId" | "host" | "repository" | "number"
> & {
  /** The detail tab to open on, when the row's button asks for one. */
  readonly detailTab?: "code";
};

/** The second line's first words: what the pull request is waiting on, coloured when it is you. */
export function pullRequestRowNote(
  entry: EnvironmentPullRequestEntry,
  mine: boolean,
): { readonly text: string; readonly tone: ListNoteTone } | null {
  if (entry.state !== "open" || entry.isDraft) return null;
  const waitingOn = pullRequestWaitingOn(entry);
  const label = PULL_REQUEST_WAITING_ON_LABEL[waitingOn];
  switch (waitingOn) {
    case "checks-failing":
    case "conflicts":
      return { text: label, tone: mine ? "danger" : "muted" };
    case "changes-requested":
      return { text: label, tone: mine ? "warning" : "muted" };
    case "review-requested":
      return { text: mine ? "Needs a review" : "Your review is requested", tone: "muted" };
    case "review-required":
      return { text: "Needs a review", tone: "muted" };
    case "ready":
      return { text: label, tone: mine ? "success" : "muted" };
    default:
      return { text: label, tone: "muted" };
  }
}

function PullRequestRowImpl({
  entry,
  selected,
  mine = false,
  compact = false,
  showProvider,
  environmentLabel,
  matchedElsewhere,
  queuePosition,
  statsKey,
  statsRef,
  onSelect,
  onIntent,
  hostActions,
  onActed,
  closing = false,
  sweeping = false,
  onCloseSweepStart,
}: {
  entry: EnvironmentPullRequestEntry;
  selected: boolean;
  /** The viewer opened it, which decides whose move it is. */
  mine?: boolean;
  /** An open panel shares the page: no button, and the second line cuts short. */
  compact?: boolean;
  showProvider: boolean;
  environmentLabel?: string;
  matchedElsewhere?: boolean;
  /** Its place in the merge queue, `0` when queued but unranked. */
  queuePosition?: number | null;
  /** Visibility key for deferred line-count reads. */
  statsKey?: string;
  statsRef?: RefCallback<HTMLDivElement>;
  onSelect: (entry: PullRequestRowTarget) => void;
  /** The row the pointer or focus rests on, or null when it leaves. */
  onIntent?: (entry: PullRequestRowTarget | null) => void;
  hostActions: ReadonlySet<PullRequestAction>;
  onActed: (result: PullRequestSpeedActionResult) => void;
  closing?: boolean;
  sweeping?: boolean;
  onCloseSweepStart?: (entry: EnvironmentPullRequestEntry, event: PointerEvent) => void;
}) {
  const t = useT();
  const { Icon, providerName, terminology } = getSourceControlPresentationForKind(entry.provider);
  const queued = queuePosition !== undefined && queuePosition !== null;
  const { step } = pullRequestTurn(entry, { mine, queued });
  const note = pullRequestRowNote(entry, mine);
  const reference = {
    projectId: entry.projectId,
    host: entry.host,
    repository: entry.repository,
    number: entry.number,
  };
  let noteNode: ReactNode = note === null ? null : t(note.text);
  if (note !== null && entry.checksState !== undefined) {
    noteNode = (
      <PullRequestChecksPopover
        variant="words"
        checksState={entry.checksState}
        environmentId={entry.environmentId}
        reference={reference}
      >
        {noteNode}
      </PullRequestChecksPopover>
    );
  }
  return (
    <ListItem
      ref={statsRef}
      data-pull-request-stats-key={statsKey}
      data-pull-request-key={statsKey}
      selected={selected}
      compact={compact}
      buttonProps={{
        onClick: () => onSelect(entry),
        onPointerEnter: () => onIntent?.(entry),
        onPointerLeave: (event) => {
          if (event.currentTarget !== document.activeElement) onIntent?.(null);
        },
        onFocus: () => onIntent?.(entry),
        onBlur: (event) => {
          if (!event.currentTarget.matches(":hover")) onIntent?.(null);
        },
      }}
      glyph={<PullRequestStateGlyph state={entry.state} isDraft={entry.isDraft} />}
      title={entry.title}
      note={noteNode}
      noteTone={note?.tone ?? "muted"}
      noteTestId="pull-request-waiting-on"
      noteKind={note === null ? undefined : pullRequestWaitingOn(entry)}
      time={entry.updatedAt}
      meta={
        <>
          <span
            className="shrink-0 tabular-nums"
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void showPullRequestLinkContextMenu({
                url: entry.url,
                openLabel: openOnHostLabel(sourceControlClients.get(entry.provider)),
                position: { x: event.clientX, y: event.clientY },
              });
            }}
          >
            {entry.projectTitle} #{entry.number}
          </span>
          {queued ? (
            <span className="shrink-0">
              {queuePosition > 0 ? `Queue ${queuePosition}` : "Queued"}
            </span>
          ) : null}
          {mine || entry.author === null ? null : (
            <Tooltip>
              <TooltipTrigger render={<span className="min-w-0 max-w-40 truncate" />}>
                {entry.author.login}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {entry.author.name && entry.author.name !== entry.author.login
                  ? `${entry.author.name} (@${entry.author.login})`
                  : entry.author.login}
              </TooltipPopup>
            </Tooltip>
          )}
          <PullRequestChangeBreakdownStat
            environmentId={entry.environmentId}
            reference={reference}
            additions={entry.additions}
            deletions={entry.deletions}
            className="shrink-0 font-mono"
          />
          {entry.stack ? (
            <PullRequestStackPopover
              environmentId={entry.environmentId}
              reference={reference}
              membership={entry.stack}
              onSelect={(target) =>
                onSelect({ ...target, host: entry.host, environmentId: entry.environmentId })
              }
            />
          ) : null}
          {entry.checksState === undefined && !CHECK_STATE_KNOWN_PROVIDERS.has(entry.provider) ? (
            <PullRequestChecksUnknown provider={entry.provider} />
          ) : null}
          {showProvider ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
                <Icon aria-label={providerName} className="size-3" />
              </TooltipTrigger>
              <TooltipPopup>{providerName}</TooltipPopup>
            </Tooltip>
          ) : null}
          {environmentLabel ? (
            <span className="min-w-0 max-w-32 truncate">{environmentLabel}</span>
          ) : null}
          {matchedElsewhere ? (
            <span className="min-w-0 truncate">{t("matched in the description")}</span>
          ) : null}
          {entry.labels.slice(0, LABEL_LIMIT).map((label, index) => (
            <PullRequestLabelChip
              key={label.name}
              label={label}
              className="hidden @2xl/list:inline-flex"
            >
              {index === LABEL_LIMIT - 1 && entry.labels.length > LABEL_LIMIT ? (
                <span className="shrink-0">+{entry.labels.length - LABEL_LIMIT}</span>
              ) : null}
            </PullRequestLabelChip>
          ))}
        </>
      }
      action={
        <PullRequestSpeedActions
          entry={entry}
          hostActions={hostActions}
          terminology={terminology}
          onActed={onActed}
          closing={closing}
          sweeping={sweeping}
          flush
          {...(compact || step === null
            ? {}
            : {
                nextStep: step,
                onOpenStep: (next: "fix" | "review") =>
                  onSelect({
                    ...entry,
                    ...(next === "review" ? { detailTab: "code" as const } : {}),
                  }),
              })}
          {...(onCloseSweepStart ? { onCloseSweepStart } : {})}
        />
      }
    />
  );
}

export const PullRequestRow = memo(PullRequestRowImpl);
