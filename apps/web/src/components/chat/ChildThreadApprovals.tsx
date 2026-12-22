import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@houston-app/contracts";
import type { ChildThreadApproval } from "@houston-app/client-runtime/state/thread-requests";
import { fullAccessOverrideExplanation } from "@houston-app/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerRequestCard, ComposerRequestDetail } from "../ui/composer-request-card";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { useT } from "~/i18n/useT";

function ChildApproval({ entry }: { entry: ChildThreadApproval }) {
  const t = useT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  return (
    <ComposerRequestCard
      aria-label={t("Approval from {title}", { title: entry.title })}
      icon={<TriangleAlertIcon aria-hidden className="text-warning" />}
      title={t("Approval needed from {title}", { title: entry.title })}
      wrapTitle
      className="shrink-0"
      actions={
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error
                  ? failure.message
                  : t("Failed to submit approval decision."),
              );
            }
            setResponding(false);
            return result;
          }}
        />
      }
    >
      <ComposerRequestDetail>{approval.detail || approval.requestKind}</ComposerRequestDetail>
      <div className="flex min-w-0 flex-col gap-2 text-xs empty:hidden">
        {approval.appName ? <p className="text-muted-foreground">{approval.appName}</p> : null}
        {approval.responseCapability !== "live" ? (
          <p className="text-warning">
            {t("Provider process is gone. Interrupt or restart the child thread to respond.")}
          </p>
        ) : null}
        {approval.reason ? <p className="text-muted-foreground">{approval.reason}</p> : null}
        {approval.fullAccessOverride ? (
          <p className="text-muted-foreground">
            {fullAccessOverrideExplanation(approval.fullAccessOverride)}
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </ComposerRequestCard>
  );
}

export function ChildThreadApprovals({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  if (approvals.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-96 flex-col gap-2 overflow-auto">
      {approvals.map((entry) => (
        <ChildApproval
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
        />
      ))}
    </div>
  );
}
