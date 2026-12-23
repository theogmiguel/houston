import type { PullRequestListEntry, PullRequestSummary } from "@houston-app/contracts";
import { ArrowRightIcon, PanelRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  sourceControlClients,
  type ChangeRequestTerminology,
} from "@houston-app/client-runtime/source-control-clients";

import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { RelativeTime } from "~/components/RelativeTime";

import { Button, InlineButton } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { PullRequestCopyableCode } from "./PullRequestCopyableCode";
import { PullRequestDetailTitleRow } from "./PullRequestDetailLayout";
import { PullRequestPageBackButton } from "./PullRequestPageHeader";
import { PullRequestPageTabs, type PullRequestPageTab } from "./PullRequestPageTabs";
import {
  PR_META_CLS,
  PR_META_MONO_CLS,
  PR_MUTED_CLS,
  PR_PAGE_CLS,
  PR_TITLE_CLS,
} from "../ui/pull-request-page-recipes";
import { DETAILS_CARD_INLINE_CLS } from "../ui/thread-details-recipes";
import {
  PullRequestActorLabel,
  PullRequestLabelChip,
  pullRequestChecksStatePresentation,
  resolvePullRequestState,
} from "./pullRequestPresentation";

export function GhostBar({ className }: { className?: string | undefined }) {
  return <span aria-hidden className={cn("block h-3 rounded bg-muted-foreground/15", className)} />;
}

const TITLE_WIDTHS = ["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-2/5", "w-3/5", "w-1/2"];
const META_WIDTHS = ["w-2/5", "w-1/3", "w-2/5", "w-1/4", "w-1/3", "w-2/5", "w-1/3"];
const DEFAULT_DETAIL_TABS = [
  { value: "summary", label: "Conversation" },
  { value: "code", label: "Files" },
];

export function PullRequestListGhost({ rows = 7, caption }: { rows?: number; caption?: string }) {
  return (
    <div role="status" aria-label={caption ?? "Loading pull requests"} className="space-y-0.5">
      {/* Outside the pulse so the explanation stays readable. */}
      {caption ? (
        <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">{caption}</p>
      ) : null}
      <div className="motion-safe:animate-skeleton space-y-0.5">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-3 py-2.5"
          >
            <GhostBar className="size-4 rounded-full" />
            <div className="min-w-0 space-y-1.5">
              <GhostBar className={cn("h-4", TITLE_WIDTHS[index % TITLE_WIDTHS.length])} />
              <GhostBar className={cn("h-3.5", META_WIDTHS[index % META_WIDTHS.length])} />
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <GhostBar className="w-12" />
              <GhostBar className="w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PullRequestDetailGhost({
  seed: entry,
  summary,
  actions,
  checkoutCommand,
  tabs = DEFAULT_DETAIL_TABS,
  activeTab,
  number,
  onBack,
  onClose,
  onCheckoutError,
}: {
  seed?: PullRequestListEntry | null;
  summary?: PullRequestSummary | null;
  actions?: ReactNode;
  checkoutCommand?: string | null;
  tabs?: ReadonlyArray<PullRequestPageTab<string>>;
  activeTab?: string;
  number?: number;
  onBack?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onCheckoutError?: ((error: Error) => void) | undefined;
}) {
  const seed = summary
    ? {
        ...entry,
        ...summary,
        isDraft: summary.isDraft ?? entry?.isDraft,
      }
    : entry;
  const terminology = sourceControlClients.get(seed?.provider).changeRequest;
  const state = seed
    ? resolvePullRequestState({ state: seed.state, isDraft: seed.isDraft ?? false })
    : null;
  // Passing list rollups can omit workflows awaiting approval; wait for detail.
  const checksPresentation =
    seed?.checksState === "failing" || seed?.checksState === "pending"
      ? pullRequestChecksStatePresentation(seed.checksState)
      : null;
  const selectedTab =
    tabs.find((item) => item.value === activeTab)?.value ?? tabs[0]?.value ?? "summary";

  return (
    <div
      role="status"
      aria-label={`Loading ${terminology.singular}`}
      className={cn(
        "@container/pr-page flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden max-phone:flex-1",
        PR_PAGE_CLS,
        !seed && "motion-safe:animate-skeleton",
      )}
    >
      <div className="mx-auto grid w-full max-w-[66.25rem] items-start gap-x-10 gap-y-5 px-6 pt-7 max-phone:px-4 max-phone:pt-3 @4xl/pr-page:grid-cols-[minmax(0,45rem)_17.5rem] @4xl/pr-page:justify-center">
        <header className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 items-start gap-2">
            {onBack ? <PullRequestPageBackButton onBack={onBack} /> : null}
            <PullRequestDetailTitleRow className="min-w-0 flex-1">
              {seed ? (
                <h1 className={cn("min-w-0", PR_TITLE_CLS)}>{seed.title}</h1>
              ) : (
                <GhostBar className="h-5 w-4/5 max-w-md" />
              )}
            </PullRequestDetailTitleRow>
            {onClose ? (
              <Button
                size="icon-xs"
                variant="ghost"
                className="max-phone:size-11"
                aria-label={`Collapse ${terminology.singular} panel`}
                onClick={onClose}
              >
                <PanelRightIcon aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </div>
          <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1", PR_META_CLS)}>
            {seed && state ? (
              <>
                <span className={cn("inline-flex items-center gap-1", state.toneClassName)}>
                  <state.Icon aria-hidden className="size-3.5" />
                  {state.label}
                </span>
                <InlineButton
                  onClick={() => void readLocalApi()?.shell.openExternal(seed.url)}
                  aria-label={`Open ${terminology.singular} #${seed.number} on host`}
                >
                  #{seed.number}
                </InlineButton>
                <PullRequestActorLabel actor={seed.author ?? null} tooltip={false} />
                <RelativeTime timestamp={seed.updatedAt} />
                <span className={cn("flex min-w-0 items-center gap-1.5", PR_META_MONO_CLS)}>
                  <PullRequestCopyableCode
                    key={seed.headBranch}
                    value={seed.headBranch}
                    target="branch name"
                    copyLabel={`Copy ${terminology.singular} branch`}
                    copiedLabel="Branch name copied"
                  />
                  <ArrowRightIcon aria-label="into" className="size-3 shrink-0" />
                  <code className="flex min-w-0">
                    <MiddleTruncate value={seed.baseBranch} />
                  </code>
                </span>
              </>
            ) : (
              <>
                <span>#{number ?? "?"}</span>
                <GhostBar className="h-3 w-24" />
                <GhostBar className="h-3 w-32" />
              </>
            )}
          </div>
        </header>
        <aside
          className={cn(
            "flex min-w-0 flex-col gap-2.5 p-2.5 @4xl/pr-page:col-start-2 @4xl/pr-page:row-span-3 @4xl/pr-page:row-start-1",
            DETAILS_CARD_INLINE_CLS,
          )}
        >
          {checksPresentation ? (
            <span className={cn("flex items-center gap-2", checksPresentation.toneClassName)}>
              <checksPresentation.Icon aria-hidden className="size-4" />
              {checksPresentation.label}
            </span>
          ) : (
            <GhostBar className="h-3 w-32" />
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {actions ?? <GhostBar className="h-6 w-full" />}
          </div>
          {checkoutCommand ? (
            <PullRequestCopyableCode
              key={checkoutCommand}
              value={checkoutCommand}
              target={`${terminology.singular} checkout command`}
              copyLabel="Copy checkout command"
              copiedLabel="Checkout command copied"
              className={PR_META_MONO_CLS}
              tooltipSide="bottom"
              {...(onCheckoutError ? { onError: onCheckoutError } : {})}
            />
          ) : null}
          {summary?.changedFiles != null ? (
            <span className={PR_MUTED_CLS}>
              {summary.changedFiles.toLocaleString()}{" "}
              {summary.changedFiles === 1 ? "file" : "files"}
            </span>
          ) : (
            <GhostBar className="h-3 w-20" />
          )}
          {seed?.labels && seed.labels.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {seed.labels.map((label) => (
                <PullRequestLabelChip
                  key={label.name}
                  label={label}
                  size="default"
                  className="max-w-48"
                />
              ))}
            </div>
          ) : null}
        </aside>
        <div inert>
          <PullRequestPageTabs tabs={tabs} value={selectedTab} />
        </div>
        <div className="space-y-2">
          <GhostBar className="h-4 w-full" />
          <GhostBar className="h-4 w-11/12" />
          <GhostBar className="h-4 w-4/5" />
          <GhostBar className="h-4 w-2/3" />
        </div>
      </div>
    </div>
  );
}

export function PullRequestPeopleGhost({ rows = 4 }: { rows?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading people"
      className="motion-safe:animate-skeleton space-y-1 p-1"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-7 items-center gap-2 rounded-md px-2">
          <GhostBar className="size-4 rounded-full" />
          <GhostBar className={META_WIDTHS[index % META_WIDTHS.length]} />
        </div>
      ))}
    </div>
  );
}

export function PullRequestConversationGhost({
  rows = 3,
  terminology,
}: {
  rows?: number;
  terminology: ChangeRequestTerminology;
}) {
  return (
    <div
      role="status"
      aria-label={`Loading ${terminology.singular} conversation`}
      className="motion-safe:animate-skeleton space-y-4 py-2"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-start gap-2">
          <GhostBar className="size-5 shrink-0 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <GhostBar className={META_WIDTHS[index % META_WIDTHS.length]} />
            <GhostBar className="w-full" />
            <GhostBar className="w-3/4" />
          </div>
        </div>
      ))}
    </div>
  );
}
