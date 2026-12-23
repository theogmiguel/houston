import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import type { PullRequestDetail } from "@houston-app/contracts";
import { ArrowLeftIcon, ArrowRightIcon, ArrowUpRightIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";

import { PullRequestMetaLink } from "../ui/pull-request-page-buttons";
import { Button } from "../ui/button";
import {
  PR_META_CLS,
  PR_META_DOT_CLS,
  PR_META_MONO_CLS,
  PR_STATE_OPEN_CLS,
  PR_SR_ONLY_CLS,
} from "../ui/pull-request-page-recipes";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { openOnHostLabel, showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";
import { PullRequestActorLabel, resolvePullRequestState } from "./pullRequestPresentation";

export function PullRequestPageBackButton({ onBack }: { onBack: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            onClick={onBack}
            className="-ms-1.5 shrink-0 max-phone:-ms-3.5 max-phone:size-11"
            aria-label="Back to this thread's pull requests"
          >
            <ArrowLeftIcon aria-hidden className="size-4" />
          </Button>
        }
      />
      <TooltipPopup side="top">Back to pull requests</TooltipPopup>
    </Tooltip>
  );
}

/** On a phone the way back is a bar of its own, so the title keeps the page's gutter. */
export function PullRequestPageTitleRow({
  onBack,
  end,
  children,
}: {
  onBack?: (() => void) | undefined;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2",
        onBack && "max-phone:-mt-3 max-phone:flex-wrap max-phone:justify-between max-phone:gap-y-3",
      )}
    >
      {onBack ? <PullRequestPageBackButton onBack={onBack} /> : null}
      <div className={cn("min-w-0 flex-1", onBack && "max-phone:order-last max-phone:basis-full")}>
        {children}
      </div>
      {end}
    </div>
  );
}

function openExternal(url: string) {
  void readLocalApi()?.shell.openExternal(url);
}

function Dot() {
  return (
    <span aria-hidden className={PR_META_DOT_CLS}>
      ·
    </span>
  );
}

/** The title, then one line saying which pull request this is and where it goes. */
export function PullRequestPageHeader({
  detail,
  title,
  repositoryUrl,
  authorProfileUrl,
  base,
  head,
  onBack,
  end,
}: {
  detail: PullRequestDetail;
  title: ReactNode;
  repositoryUrl: string | null;
  authorProfileUrl: string | null;
  base: ReactNode;
  head: ReactNode;
  onBack?: (() => void) | undefined;
  /** The control that closes the panel. */
  end?: ReactNode;
}) {
  const client = sourceControlClients.get(detail.provider);
  const openOnHostText = openOnHostLabel(client);
  const state = resolvePullRequestState({ state: detail.state, isDraft: detail.isDraft });
  const repositoryName = detail.repository.slice(detail.repository.lastIndexOf("/") + 1);
  const openContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void showPullRequestLinkContextMenu({
      url: detail.url,
      openLabel: openOnHostText,
      position: { x: event.clientX, y: event.clientY },
    });
  };
  const isOpen = detail.state === "open" && !detail.isDraft;
  return (
    <header className="flex min-w-0 flex-col gap-1.5">
      <PullRequestPageTitleRow onBack={onBack} end={end}>
        {title}
      </PullRequestPageTitleRow>
      <div className={cn("flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1", PR_META_CLS)}>
        <span
          className={cn(
            "inline-flex items-center gap-1",
            isOpen ? PR_STATE_OPEN_CLS : state.toneClassName,
          )}
        >
          <state.Icon aria-hidden className="size-3.5" />
          {state.label}
        </span>
        <Dot />
        <span className="inline-flex min-w-0 items-center gap-1">
          {repositoryUrl ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <PullRequestMetaLink truncate onClick={() => openExternal(repositoryUrl)}>
                    {repositoryName}
                  </PullRequestMetaLink>
                }
              />
              <TooltipPopup side="top">Open {detail.repository} repository</TooltipPopup>
            </Tooltip>
          ) : (
            <span className="min-w-0 truncate">{repositoryName}</span>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <PullRequestMetaLink
                  aria-label={`Open ${client.changeRequest.singular} #${detail.number} on host`}
                  onClick={() => openExternal(detail.url)}
                  onAuxClick={(event) => {
                    if (event.button === 1) openExternal(detail.url);
                  }}
                  onContextMenu={openContextMenu}
                >
                  #{detail.number}
                  <ArrowUpRightIcon aria-hidden className="size-3" />
                </PullRequestMetaLink>
              }
            />
            <TooltipPopup side="top">{openOnHostText}</TooltipPopup>
          </Tooltip>
        </span>
        <Dot />
        <span className="inline-flex min-w-0 items-center gap-1">
          <PullRequestActorLabel actor={detail.author} profileUrl={authorProfileUrl} />
          <span className={PR_SR_ONLY_CLS}>, updated</span>
          <RelativeTime timestamp={detail.updatedAt} />
        </span>
        <Dot />
        <span className={cn("flex min-w-0 max-w-full items-center gap-1.5", PR_META_MONO_CLS)}>
          {head}
          <ArrowRightIcon aria-label="into" className="size-3 shrink-0" />
          {base}
        </span>
      </div>
    </header>
  );
}
