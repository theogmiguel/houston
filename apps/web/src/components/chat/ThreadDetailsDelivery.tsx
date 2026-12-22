import { resolveThreadCurrentPullRequestLink } from "@houston-app/client-runtime/thread-pull-requests";
import type { EnvironmentProject } from "@houston-app/client-runtime/state/shell";
import type {
  EnvironmentId,
  PullRequestCheck,
  ScopedThreadRef,
  ThreadPullRequestLink,
} from "@houston-app/contracts";
import { AuthOrchestrationOperateScope } from "@houston-app/contracts";
import { CircleXIcon, ChevronDownIcon, UploadIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { useThreadActions } from "~/hooks/useThreadActions";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import type { DraftId } from "~/composerDraftStore";
import { useT } from "~/i18n/useT";

import { latestPullRequestReviewOutcomes } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestChecksPopover } from "../pullRequest/PullRequestChecksPopover";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { writeHandoffToComposer } from "../pullRequest/usePullRequestActions";
import { prStatusIndicator, type ThreadPr } from "../ThreadStatusIndicators";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsTitleButton } from "../ui/thread-details-row";
import {
  ThreadDetailsMergeDialog,
  ThreadDetailsPrTooltip,
  ThreadDetailsPrUnreadable,
  ThreadDetailsPrWatchControl,
} from "./ThreadDetailsPrParts";
import { useThreadDetailsPr } from "./useThreadDetailsPr";

/** The git side of the block, owned by the git actions control so its guards stay in one place. */
export interface DeliveryGit {
  /** Replaces the buttons while an action runs or has just succeeded. */
  readonly activity: ReactNode | null;
  /** The next git action; null when git actions are hidden. */
  readonly action: {
    readonly label: string;
    /** Whether there is local work this button can do now. */
    readonly actionable: boolean;
    /** Whether the checkout holds uncommitted or unpushed work. */
    readonly unsaved: boolean;
    readonly disabledReason: string | null;
    readonly disabled: boolean;
    readonly run: () => void;
  } | null;
  /** The rest of the git actions; null when git actions are hidden. */
  readonly menu: ReactNode | null;
  readonly menuDisabled: boolean;
  readonly onMenuOpen: () => void;
}

interface Primary {
  readonly label: string;
  readonly quiet?: boolean;
  readonly disabled?: boolean;
  readonly disabledReason?: string | null;
  readonly onClick: (event: ReactMouseEvent<HTMLElement>) => void;
}

function gitPrimary(git: DeliveryGit): Primary | null {
  return git.action === null
    ? null
    : {
        label: git.action.label,
        disabled: git.action.disabled,
        disabledReason: git.action.disabledReason,
        onClick: git.action.run,
      };
}

function PrimaryButton({ primary }: { primary: Primary }) {
  const variant = primary.quiet ? "outline" : "default";
  if (primary.disabledReason) {
    return (
      <Popover>
        <PopoverTrigger
          openOnHover
          render={<Button size="sm" variant={variant} className="w-full" aria-disabled="true" />}
        >
          <span className="truncate">{primary.label}</span>
        </PopoverTrigger>
        <PopoverPopup tooltipStyle side="bottom" align="start">
          {primary.disabledReason}
        </PopoverPopup>
      </Popover>
    );
  }
  return (
    <Button
      size="sm"
      variant={variant}
      className="w-full"
      disabled={primary.disabled}
      onClick={primary.onClick}
    >
      <span className="truncate">{primary.label}</span>
    </Button>
  );
}

/** Title, one line of facts and the next step: what is left to deliver. */
export function ThreadDetailsDeliveryFrame({
  glyph,
  title,
  titleEnd,
  line,
  git,
  primary,
  menuExtra,
}: {
  glyph: ReactNode;
  /** Null when pull request details are hidden, leaving only the buttons. */
  title: ReactNode | null;
  titleEnd?: ReactNode;
  line: ReactNode;
  git: DeliveryGit;
  primary: Primary | null;
  menuExtra?: ReactNode;
}) {
  const hasMenu = git.menu !== null || Boolean(menuExtra);
  if (title === null && git.activity === null && primary === null && !hasMenu) return null;
  return (
    <div
      data-thread-details-delivery=""
      className="flex flex-col gap-2.5 px-2 py-0.5 max-phone:px-4"
    >
      {title === null ? null : (
        <div className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 flex shrink-0 [&_svg]:size-4">{glyph}</span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {title}
            <div className="flex min-h-4 min-w-0 items-start gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">
              {line}
            </div>
          </div>
          {titleEnd}
        </div>
      )}
      {git.activity !== null ? (
        git.activity
      ) : primary === null && !hasMenu ? null : (
        <div role="group" aria-label="Git actions" className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            {primary === null ? null : <PrimaryButton primary={primary} />}
          </div>
          {hasMenu ? (
            <Menu onOpenChange={(open) => open && git.onMenuOpen()}>
              <MenuTrigger
                render={<Button size="icon-sm" variant="outline" aria-label="Git action options" />}
                disabled={git.menuDisabled}
              >
                <ChevronDownIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end" className="w-64">
                {menuExtra}
                {git.menu}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** The block for a branch with no pull request. */
export function ThreadDetailsNoPrDelivery({
  showFacts,
  title,
  line,
  git,
}: {
  showFacts: boolean;
  title: string;
  line: ReactNode;
  git: DeliveryGit;
}) {
  return (
    <ThreadDetailsDeliveryFrame
      glyph={<UploadIcon aria-hidden className="text-muted-foreground" />}
      title={
        showFacts ? <span className="text-body font-medium text-foreground">{title}</span> : null
      }
      line={<span className="min-w-0 wrap-break-word">{line}</span>}
      git={git}
      primary={gitPrimary(git)}
    />
  );
}

function checksLine(checks: ReadonlyArray<PullRequestCheck>, t: ReturnType<typeof useT>) {
  if (checks.length === 0) return { text: t("No checks reported"), state: null } as const;
  const failed = checks.filter((c) => c.status === "failure" || c.status === "cancelled");
  if (failed.length > 0) {
    return {
      state: "failing",
      text: t("{failed} of {total} checks fail: {name}", {
        failed: failed.length,
        total: checks.length,
        name: failed[0]!.name,
      }),
    } as const;
  }
  const running = checks.filter((c) => c.status === "pending" || c.status === "action-required");
  if (running.length > 0) {
    return {
      state: "pending",
      text: t("{running} of {total} checks running", {
        running: running.length,
        total: checks.length,
      }),
    } as const;
  }
  return { state: "passing", text: t("{total} checks pass", { total: checks.length }) } as const;
}

export interface ThreadDetailsPrDeliveryProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draftId?: DraftId | undefined;
  readonly shell: { readonly settledOverride: "settled" | "active" | null } | null;
  readonly pr: ThreadPr;
  readonly number: number;
  readonly url: string;
  readonly links: ReadonlyArray<ThreadPullRequestLink>;
  readonly provider: Parameters<typeof prStatusIndicator>[1];
  readonly project: EnvironmentProject | null;
  readonly git: DeliveryGit;
  readonly showActions: boolean;
  readonly onOpen: (event: ReactMouseEvent<HTMLElement>, url: string) => void;
  readonly onActed: () => void;
  readonly onStopWatching?: (() => void) | undefined;
  readonly onComposerFocusRequest?: (() => void) | undefined;
}

export function ThreadDetailsPrDelivery({
  environmentId,
  threadRef,
  draftId,
  shell,
  pr,
  number,
  url,
  links,
  provider,
  project,
  git,
  showActions,
  onOpen,
  onActed,
  onStopWatching,
  onComposerFocusRequest,
}: ThreadDetailsPrDeliveryProps) {
  const t = useT();
  const currentLink = resolveThreadCurrentPullRequestLink(links);
  const model = useThreadDetailsPr({
    environmentId,
    pr,
    number,
    reference: currentLink,
    project,
    onActed,
  });
  const {
    detail,
    reference,
    rowAction,
    conflicting,
    checksState,
    handoff,
    actionPending,
    perform,
    setConfirmingMerge,
    terminology,
    unreadableRequirement,
  } = model;
  const activity = useEnvironmentQuery(
    reference === null || detail?.state !== "open"
      ? null
      : pullRequestEnvironment.activity({ environmentId, input: reference }),
  );
  const { settleThread } = useThreadActions();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const state = detail?.state ?? pr?.state ?? "open";
  const presentation = resolvePullRequestState({ state, isDraft: detail?.isDraft ?? false });
  const busy = actionPending || handoff !== null;

  const fixHere = () => {
    const task = model.fixFindingsTask();
    if (task === null) return;
    writeHandoffToComposer(draftId ?? threadRef, task);
    onComposerFocusRequest?.();
    toastManager.add({
      type: "success",
      title: t("Added to the composer"),
      description: t("The task is in the composer. Read it over, then send."),
    });
  };
  const settle = async () => {
    const result = await settleThread(threadRef);
    if (result._tag === "Success") return;
    toastManager.add(
      stackedThreadToast({ type: "error", title: t("Could not settle the thread") }),
    );
  };

  const open = state === "open" && detail !== null;
  const failing = open && !conflicting && !detail.isDraft && checksState === "failing";
  // A finished pull request's pushed commits still read as "create" to git; only unsaved work
  // outranks its own next step.
  const local =
    git.action?.actionable && (state === "open" || git.action.unsaved) ? gitPrimary(git) : null;
  const mergeable =
    open &&
    !detail.isDraft &&
    !conflicting &&
    detail.capabilities.actions.includes("merge") &&
    detail.viewerPermissions.actions.includes("merge");
  const openPr: Primary = {
    label: t("Open {term}", { term: terminology.singular }),
    quiet: true,
    onClick: (event) => onOpen(event, url),
  };
  let primary: Primary | null = null;
  if (!showActions) primary = null;
  else if (open && conflicting) {
    primary = {
      label: handoff === "conflicts" ? t("Preparing...") : t("Resolve conflicts"),
      disabled: busy,
      onClick: model.startResolveConflicts,
    };
  } else if (failing) primary = { label: t("Fix in this thread"), onClick: fixHere };
  else if (local !== null) primary = local;
  else if (rowAction === "ready") {
    primary = {
      label: actionPending ? t("Marking...") : t("Ready for review"),
      disabled: busy,
      onClick: () => void perform("ready"),
    };
  } else if (rowAction === "merge") {
    primary = {
      label: actionPending ? t("Merging...") : t("Merge"),
      disabled: busy,
      onClick: () => setConfirmingMerge(true),
    };
  } else if (mergeable && checksState === "pending") {
    primary = {
      label: t("Merge"),
      disabledReason: t("Checks are still running."),
      onClick: () => {},
    };
  } else if (state === "merged" && shell !== null && shell.settledOverride !== "settled") {
    primary = {
      label: t("Settle thread"),
      quiet: true,
      disabled: !canOperate,
      onClick: () => void settle(),
    };
  } else if (detail !== null || unreadableRequirement !== null) primary = openPr;

  const menuExtra =
    showActions && open ? (
      <>
        {rowAction === "merge" && primary?.label !== t("Merge") ? (
          <MenuItem disabled={busy} onClick={() => setConfirmingMerge(true)}>
            <PullRequestGlyph.merged />
            <MenuItemLabel>{t("Merge")}</MenuItemLabel>
          </MenuItem>
        ) : null}
        {rowAction === "ready" && local !== null ? (
          <MenuItem disabled={busy} onClick={() => void perform("ready")}>
            <PullRequestGlyph.pullRequest />
            <MenuItemLabel>{t("Ready for review")}</MenuItemLabel>
          </MenuItem>
        ) : null}
        {failing ? (
          <MenuItem disabled={busy} onClick={model.startFixChecks}>
            <PullRequestGlyph.pullRequest />
            <MenuItemLabel>{t("Fix in a new thread")}</MenuItemLabel>
          </MenuItem>
        ) : null}
      </>
    ) : null;

  let line: ReactNode;
  if (detail === null) {
    line =
      unreadableRequirement === null ? (
        <span aria-label={t("Loading")} className="mt-1 h-2 w-32 rounded-full bg-muted" />
      ) : (
        <ThreadDetailsPrUnreadable requirement={unreadableRequirement} className="flex-1" />
      );
  } else if (detail.state !== "open") {
    const at = detail.state === "merged" ? detail.mergedAt : detail.closedAt;
    const when = at === null ? "" : ` ${formatRelativeTimeLabel(at)}`;
    line = (
      <span className="min-w-0 wrap-break-word">
        {detail.state === "merged"
          ? t("Merged into {branch}", { branch: detail.baseBranch })
          : t("Closed without merging")}
        {when}
      </span>
    );
  } else {
    const checks = checksLine(detail.checks, t);
    const reviews = latestPullRequestReviewOutcomes(
      activity.data?.comments ?? [],
      activity.data?.commits ?? [],
    ).filter((entry) => !entry.stale);
    const requested = reviews.find((entry) => entry.outcome === "changes-requested");
    const approved = reviews.find((entry) => entry.outcome === "approved");
    const review = requested
      ? t("changes requested by {login}", { login: requested.actor?.login ?? "ghost" })
      : approved
        ? t("approved by {login}", { login: approved.actor?.login ?? "ghost" })
        : null;
    const facts = conflicting
      ? t("Conflicts with {branch}", { branch: detail.baseBranch })
      : [detail.isDraft ? t("Draft") : null, checks.text, review].filter(Boolean).join(", ");
    const bad = conflicting || checks.state === "failing";
    line = (
      <>
        {conflicting ? (
          <CircleXIcon aria-hidden className="text-destructive-foreground" />
        ) : checks.state === null ? null : (
          <PullRequestChecksPopover
            checksState={checks.state}
            checks={detail.checks}
            threadRef={threadRef}
            className="mt-px"
          />
        )}
        <span className={cn("min-w-0 wrap-break-word", bad && "text-destructive-foreground")}>
          {facts}
        </span>
      </>
    );
  }

  const title = detail?.title ?? (pr?.title.trim() || `#${number}`);
  return (
    <>
      <ThreadDetailsDeliveryFrame
        glyph={
          <presentation.Icon
            aria-label={presentation.label}
            className={presentation.toneClassName}
          />
        }
        title={
          <Tooltip>
            <TooltipTrigger
              render={
                <ThreadDetailsTitleButton
                  aria-label={url}
                  onClick={(event) => onOpen(event, url)}
                  onAuxClick={(event) => onOpen(event, url)}
                />
              }
            >
              {title}
            </TooltipTrigger>
            <ThreadDetailsPrTooltip
              environmentId={environmentId}
              model={model}
              number={number}
              status={prStatusIndicator(pr, provider)}
            />
          </Tooltip>
        }
        titleEnd={
          onStopWatching !== undefined && state === "open" ? (
            <ThreadDetailsPrWatchControl
              number={number}
              onStopWatching={onStopWatching}
              part="icon"
            />
          ) : null
        }
        line={line}
        git={git}
        primary={primary}
        menuExtra={menuExtra}
      />
      <ThreadDetailsMergeDialog model={model} number={number} />
    </>
  );
}
