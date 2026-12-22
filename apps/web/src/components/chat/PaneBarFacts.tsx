import type { ScopedThreadRef } from "@houston-app/contracts";
import { GitBranchIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { useT } from "~/i18n/useT";
import { useQuietThreadShell } from "~/state/entities";
import type { RowPullRequest } from "~/threads/rowPullRequest";
import {
  PULL_REQUEST_PRESENTATION,
  PullRequestGlyph,
  pullRequestChecksStatePresentation,
} from "../pullRequest/pullRequestIcons";
import { describePullRequest, useOpenRowPullRequest } from "../sidebar/ThreadRowPullRequestBadge";
import { useThreadBranch } from "../sidebar/useThreadBranch";
import { Button } from "../ui/button";
import { LayoutBarFactNumber } from "../ui/layout-pane";
import { MiddleTruncate } from "../ui/middle-truncate";
import { PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { PanelLayoutControlsProps } from "./PanelLayoutControls";

type DetailsControls = Pick<
  PanelLayoutControlsProps,
  "threadPanelOpen" | "threadPanelPresentation" | "threadPanelPopoverHandle" | "onToggleThreadPanel"
>;

/**
 * The active chat's branch, pull request and checks at the end of its pane's tab bar. It draws
 * from what the sidebar row already reads; the branch opens thread details.
 */
export function PaneBarFacts({
  threadRef,
  pullRequest,
  pullRequestCount,
  details,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly pullRequest: RowPullRequest | null;
  readonly pullRequestCount: number;
  readonly details: DetailsControls;
}) {
  const shell = useQuietThreadShell(threadRef);
  const { name: branch } = useThreadBranch(shell);
  if (branch === null && pullRequest === null) return null;
  return (
    <span data-pane-bar-facts="" className="flex min-w-0 items-center">
      {branch === null ? null : <BranchFact branch={branch} details={details} />}
      {pullRequest === null ? null : (
        <PullRequestFact
          threadRef={threadRef}
          pullRequest={pullRequest}
          pullRequestCount={pullRequestCount}
        />
      )}
    </span>
  );
}

function BranchFact({ branch, details }: { branch: string; details: DetailsControls }) {
  const t = useT();
  const popover = details.threadPanelPresentation === "popover";
  const button = (
    <Button
      type="button"
      variant="ghost-muted"
      size="compact"
      className="min-w-0 shrink"
      data-pane-bar-branch=""
      aria-label={t("Branch {branch}: show thread details", { branch })}
      {...(popover
        ? {}
        : {
            onClick: () => {
              if (!details.threadPanelOpen) details.onToggleThreadPanel();
            },
          })}
    />
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          popover ? (
            <PopoverTrigger handle={details.threadPanelPopoverHandle} render={button} />
          ) : (
            button
          )
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          <GitBranchIcon aria-hidden />
          <MiddleTruncate
            value={branch}
            showTitle={false}
            className="max-w-56 group-data-[compact-facts]/actions:hidden @max-[1000px]/tabbar:hidden"
          />
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{branch}</TooltipPopup>
    </Tooltip>
  );
}

function PullRequestFact({
  threadRef,
  pullRequest,
  pullRequestCount,
}: {
  threadRef: ScopedThreadRef;
  pullRequest: RowPullRequest;
  pullRequestCount: number;
}) {
  const open = useOpenRowPullRequest({
    threadRef,
    url: pullRequest.url,
    pullRequestCount,
    // The chat drawing this is already in front.
    onOpenThread: () => {},
  });
  const presentation = describePullRequest(pullRequest);
  const tone =
    pullRequest.state === null
      ? { toneClassName: "text-secondary-label", Icon: PullRequestGlyph.pullRequest }
      : PULL_REQUEST_PRESENTATION[pullRequest.state];
  const checks =
    pullRequest.checksState !== null &&
    (pullRequest.state === "open" || pullRequest.state === "draft")
      ? pullRequestChecksStatePresentation(pullRequest.checksState)
      : null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="compact"
            data-pane-bar-pull-request=""
            aria-label={presentation.label}
            onClick={open}
            onAuxClick={(event: MouseEvent<HTMLElement>) => {
              if (event.button === 1) open(event);
            }}
          />
        }
      >
        <span className="flex items-center gap-2">
          <tone.Icon aria-hidden className={tone.toneClassName} />
          <LayoutBarFactNumber>{pullRequest.number}</LayoutBarFactNumber>
          {checks === null ? null : <checks.Icon aria-hidden className={checks.toneClassName} />}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{presentation.label}</TooltipPopup>
    </Tooltip>
  );
}
