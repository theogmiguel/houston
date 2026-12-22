import type { ProviderApprovalDecision, RuntimeRequestId } from "@houston-app/contracts";
import { TriangleAlertIcon } from "lucide-react";
import { memo } from "react";

import type { PaneDensity } from "../../threads/density";
import { type PendingApproval } from "../../session-logic";
import { useT } from "~/i18n/useT";
import {
  ComposerRequestCard,
  ComposerRequestDetail,
  ComposerRequestTitle,
} from "../ui/composer-request-card";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

const APPROVAL_TITLES: Record<PendingApproval["requestKind"], string> = {
  command: "The agent wants to run a command",
  "file-change": "The agent wants to edit files",
  "file-read": "The agent wants to read a file",
  permission: "The agent wants permission",
  "mcp-elicitation": "The agent wants app access",
};

const PROVIDER_APPROVAL_TITLES: Record<PendingApproval["requestKind"], string> = {
  command: "{provider} wants to run a command",
  "file-change": "{provider} wants to edit files",
  "file-read": "{provider} wants to read a file",
  permission: "{provider} wants permission",
  "mcp-elicitation": "{provider} wants app access",
};

export interface ComposerApprovalCardProps {
  readonly approval: PendingApproval;
  readonly density: PaneDensity;
  readonly index: number;
  readonly count: number;
  readonly canOperateThread: boolean;
  readonly isResponding: boolean;
  /** A phone shows the full request and gives each decision a 44px, half-width button. */
  readonly phone?: boolean;
  readonly providerLabel?: string | null;
  readonly onRespond: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

function useApprovalTitle(approval: PendingApproval, providerLabel: string | null) {
  const t = useT();
  const key = approval.requestKind;
  return providerLabel && PROVIDER_APPROVAL_TITLES[key]
    ? t(PROVIDER_APPROVAL_TITLES[key], { provider: providerLabel })
    : t(APPROVAL_TITLES[key] ?? "Approval needed");
}

function ApprovalRequest({ approval, title }: { approval: PendingApproval; title: string }) {
  const t = useT();
  const detail = approval.detail?.trim() || approval.reason?.trim() || "";
  return (
    <>
      <ComposerRequestDetail aria-label={t("Approval detail")}>
        {detail || title}
      </ComposerRequestDetail>
      {approval.appName ? (
        <span className="truncate text-2xs text-muted-foreground">{approval.appName}</span>
      ) : null}
      {approval.reason && approval.reason !== detail ? (
        <span className="text-2xs text-muted-foreground">{approval.reason}</span>
      ) : null}
    </>
  );
}

function approvalPosition(t: ReturnType<typeof useT>, index: number, count: number): string | null {
  return count > 1 ? t("{index} of {count}", { index: index + 1, count }) : null;
}

const WARNING_ICON = <TriangleAlertIcon aria-hidden className="text-warning" />;

/** The request at the top of the composer card, above the text that can answer it instead. */
export const ComposerApprovalContent = memo(function ComposerApprovalContent({
  approval,
  providerLabel = null,
  index,
  count,
}: {
  readonly approval: PendingApproval;
  readonly providerLabel?: string | null;
  readonly index: number;
  readonly count: number;
}) {
  const t = useT();
  const title = useApprovalTitle(approval, providerLabel);
  return (
    <section
      aria-label={t("Approval needed")}
      data-composer-approval-card="composer"
      className="flex min-w-0 flex-col gap-3 px-4 pt-3.5 pb-3"
    >
      <ComposerRequestTitle icon={WARNING_ICON} meta={approvalPosition(t, index, count)}>
        {title}
      </ComposerRequestTitle>
      <div className="flex min-w-0 flex-col gap-1.5">
        <ApprovalRequest approval={approval} title={title} />
      </div>
    </section>
  );
});

/**
 * The approval request that takes the composer's place where the composer cannot stay: a phone
 * shows the whole request; compact and glance keep the title and two decisions.
 */
export const ComposerApprovalCard = memo(function ComposerApprovalCard({
  approval,
  density,
  index,
  count,
  canOperateThread,
  isResponding,
  phone = false,
  providerLabel = null,
  onRespond,
}: ComposerApprovalCardProps) {
  const t = useT();
  const compact = !phone && (density === "compact" || density === "glance");
  const title = useApprovalTitle(approval, providerLabel);
  const detail = approval.detail?.trim() || approval.reason?.trim() || "";
  const primaryOptions = approval.options?.filter(
    (option) => option.decision === "decline" || option.decision === "accept",
  ) ?? [
    { decision: "decline" as const, label: t("Decline") },
    { decision: "accept" as const, label: t("Approve") },
  ];
  const card = (
    <ComposerRequestCard
      aria-label={t("Approval needed")}
      data-composer-approval-card={density}
      lifted
      icon={WARNING_ICON}
      title={title}
      wrapTitle={phone}
      meta={approvalPosition(t, index, count)}
      actions={
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          disabled={!canOperateThread}
          isResponding={isResponding}
          canRespond={approval.responseCapability === "live"}
          {...(phone ? { phone } : {})}
          options={compact ? primaryOptions : approval.options}
          onRespondToApproval={onRespond}
        />
      }
    >
      {compact ? null : <ApprovalRequest approval={approval} title={title} />}
    </ComposerRequestCard>
  );
  return compact ? (
    <Tooltip>
      <TooltipTrigger render={<div className="min-w-0" />}>{card}</TooltipTrigger>
      <TooltipPopup side="top">{detail || title}</TooltipPopup>
    </Tooltip>
  ) : (
    card
  );
});
