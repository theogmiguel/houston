import type { PullRequestCheck, ScopedThreadRef } from "@houston-app/contracts";
import { WrenchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";

import { PullRequestCheckRowButton } from "../ui/pull-request-page-buttons";
import { Button } from "../ui/button";
import {
  PR_ACTIVITY_META_CLS,
  PR_ACTIVITY_STRONG_CLS,
  PR_BODY_CLS,
  PR_CHECK_CARD_CLS,
  PR_MUTED_CLS,
} from "../ui/pull-request-page-recipes";
import { toastManager } from "../ui/toast";
import { pullRequestFindingKey, type PullRequestFinding } from "./pullRequestDetail.logic";
import { pullRequestCheckDuration } from "./pullRequestNextStep.logic";
import { pullRequestCheckStatusLabel, PullRequestCheckStatusIcon } from "./pullRequestPresentation";

function isFailing(check: PullRequestCheck) {
  return check.status === "failure" || check.status === "cancelled";
}

/** A run that did not finish on its own terms is told by its status, the rest by how long it took. */
function checkEnd(check: PullRequestCheck) {
  return check.status === "pending" ||
    check.status === "skipped" ||
    check.status === "action-required"
    ? pullRequestCheckStatusLabel(check)
    : (pullRequestCheckDuration(check) ?? pullRequestCheckStatusLabel(check));
}

export function PullRequestChecksTab({
  checks,
  threadRef,
  stale,
  onRefresh,
  approve,
  pendingFinding,
  fixLabel,
  onFixFinding,
}: {
  checks: ReadonlyArray<PullRequestCheck>;
  threadRef: ScopedThreadRef | null;
  /** The list rollup moved on from these rows. */
  stale: boolean;
  onRefresh: () => void;
  approve?: ReactNode;
  pendingFinding: string | null;
  fixLabel: string;
  onFixFinding?: ((finding: PullRequestFinding) => void) | undefined;
}) {
  const openLink = useOpenLink(threadRef);
  const open = (url: string) => {
    void openLink(url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: "Unable to open check details" });
    });
  };
  const failing = checks.filter(isFailing);
  const rest = checks.filter((check) => !isFailing(check));

  if (stale) {
    return (
      <div className={cn("flex items-center gap-2", PR_MUTED_CLS)}>
        <span>Check details are out of date.</span>
        <Button size="xs" variant="ghost" onClick={onRefresh}>
          Refresh
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {approve ? <div className="mb-2 flex">{approve}</div> : null}
      {checks.length === 0 ? <p className={PR_MUTED_CLS}>No checks reported.</p> : null}
      {failing.map((check, index) => {
        const finding = { kind: "check", check } as const;
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- Check names and URLs can repeat; these rows have no local state.
            key={`${index}:${check.name}:${check.url ?? ""}`}
            className={cn("mb-2 flex min-w-0 flex-col gap-2 p-3", PR_CHECK_CARD_CLS)}
          >
            <div className={cn("flex min-w-0 items-center gap-2 [&>svg]:size-4", PR_BODY_CLS)}>
              <PullRequestCheckStatusIcon status={check.status} />
              <span className={cn("min-w-0 flex-1 wrap-anywhere", PR_ACTIVITY_STRONG_CLS)}>
                {check.name}
              </span>
              <span className={cn("shrink-0", PR_ACTIVITY_META_CLS)}>{checkEnd(check)}</span>
            </div>
            {check.description ? (
              <p className={cn("ps-6 wrap-anywhere", PR_MUTED_CLS)}>{check.description}</p>
            ) : null}
            <div className="flex flex-wrap gap-1.5 ps-6">
              {onFixFinding ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pendingFinding !== null}
                  onClick={() => onFixFinding(finding)}
                >
                  <WrenchIcon className="size-3" />
                  {pendingFinding === pullRequestFindingKey(finding) ? "Preparing…" : fixLabel}
                </Button>
              ) : null}
              {check.url ? (
                <Button size="xs" variant="ghost" onClick={() => open(check.url ?? "")}>
                  Open log
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
      {rest.map((check, index) => (
        <PullRequestCheckRowButton
          // oxlint-disable-next-line react/no-array-index-key -- Check names and URLs can repeat; these rows have no local state.
          key={`${index}:${check.name}:${check.url ?? ""}`}
          disabled={!check.url}
          onClick={() => open(check.url ?? "")}
        >
          <PullRequestCheckStatusIcon status={check.status} />
          <span className="min-w-0 flex-1 truncate">{check.name}</span>
          <span className={cn("shrink-0", PR_ACTIVITY_META_CLS)}>{checkEnd(check)}</span>
        </PullRequestCheckRowButton>
      ))}
    </div>
  );
}
