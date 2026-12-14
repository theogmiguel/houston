import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import type { ThreadWorkflowApproval } from "@houston-app/client-runtime/workflow-thread";
import type { EnvironmentId } from "@houston-app/contracts";
import { ShieldQuestionIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { workflowEnvironment } from "../../state/workflows";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Text } from "../ui/text";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WORKFLOW_TIMELINE_CARD } from "../ui/workflow-recipes";
import {
  WorkflowApprovalActions,
  WorkflowApprovalBody,
  WorkflowApprovalStart,
  WorkflowApprovalWarning,
} from "./WorkflowApprovalReview";
import { approvalFailureText, failureMessage, shortHash } from "./workflowPresentation";

/**
 * An agent's request to run a workflow, in the thread that made it. One click approves the exact
 * request on this card: it sends the request's code, so a request the agent replaced or let
 * expire since is refused and starts nothing. The run then starts as this thread's child.
 */
export function WorkflowApprovalCard({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: ThreadWorkflowApproval;
}) {
  const { approval, request } = item;
  const detailAtom = workflowEnvironment.approvalDetail({
    environmentId,
    input: { name: approval.name },
  });
  const detail = useEnvironmentQuery(detailAtom);
  const canApprove = useAtomValue(workflowEnvironment.approve.permissionAtom(environmentId));
  const approve = useAtomCommand(workflowEnvironment.approve, {
    label: "workflow approve",
    reportFailure: false,
  });
  const deny = useAtomCommand(workflowEnvironment.deny, {
    label: "workflow deny",
    reportFailure: false,
  });
  const run = request.thenStart;
  // The server keeps a request the file has left and says so: it cannot be confirmed, only asked again.
  const stale = request.stale;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = (result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    setError(approvalFailureText(failureMessage(squashAtomCommandFailure(result))));
  const onApprove = async () => {
    setBusy(true);
    setError(null);
    const result = await approve({
      environmentId,
      input: { name: approval.name, hash: request.hash, code: request.code },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) failed(result);
      return;
    }
    const startProblem = result.value.startProblem;
    if (startProblem !== undefined) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Approved, but the run did not start",
          description: startProblem,
        }),
      );
    }
  };
  const onDeny = async () => {
    setBusy(true);
    setError(null);
    const result = await deny({ environmentId, input: { name: approval.name } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) failed(result);
  };
  return (
    <div data-workflow-approval-card="" className={WORKFLOW_TIMELINE_CARD}>
      <div className="flex min-w-0 items-start gap-2.5">
        <ShieldQuestionIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-(--houston)" />
        <div className="flex min-w-0 flex-1 flex-col">
          <Text variant="body" weight="medium">
            Workflow wants to run
          </Text>
          <Text variant="callout" tone="muted" truncate>
            <Text as="span" variant="callout" mono>
              {approval.name}
            </Text>{" "}
            · {shortHash(request.hash)} · asked <RelativeTime timestamp={request.requestedAt} />
          </Text>
        </div>
      </div>
      <WorkflowApprovalStart request={request} />
      {stale ? (
        <div className="flex min-w-0 flex-col gap-2.5">
          <Text variant="callout" tone="danger" role="status">
            The file changed since the agent asked. Ask it to request the approval again.
          </Text>
          {error === null ? null : (
            <Text variant="callout" tone="danger" role="alert">
              {error}
            </Text>
          )}
          <div>
            <Button variant="ghost" disabled={busy || !canApprove} onClick={() => void onDeny()}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : (
        <>
          <WorkflowApprovalWarning />
          {detail.data === null ? (
            <Text variant="callout" tone={detail.error === null ? "muted" : "danger"}>
              {detail.error === null
                ? "Loading the file…"
                : `Could not read ${approval.name}: ${detail.error}`}
            </Text>
          ) : (
            <>
              <WorkflowApprovalBody detail={detail.data} />
              <WorkflowApprovalActions
                detail={detail.data}
                approveLabel={run === null ? "Approve" : `Approve and run ${run.workflow}`}
                busy={busy}
                canApprove={canApprove}
                error={error}
                onApprove={() => void onApprove()}
                onDeny={() => void onDeny()}
              />
            </>
          )}
        </>
      )}
      {detail.error !== null && detail.data !== null ? (
        <Button size="xs" variant="ghost" onClick={detail.refresh}>
          Reload
        </Button>
      ) : null}
    </div>
  );
}
