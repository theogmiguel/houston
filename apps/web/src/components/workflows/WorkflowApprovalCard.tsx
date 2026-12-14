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
import { shortHash } from "./workflowPresentation";

/**
 * An agent's request to run a workflow, in the thread that made it. One click approves the exact
 * file the agent read, and the run then starts as this thread's child.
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
  // The file changed after the agent read it: the server would refuse this approval, so the card
  // says what to do instead of offering a button that fails.
  const stale = detail.data !== null && detail.data.approval.hash !== request.hash;
  const [busy, setBusy] = useState(false);
  const fail = (title: string, result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: String(squashAtomCommandFailure(result)),
      }),
    );
  const onApprove = async () => {
    setBusy(true);
    const result = await approve({
      environmentId,
      input: { name: approval.name, hash: request.hash },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) fail("Could not approve the workflow", result);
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
    const result = await deny({ environmentId, input: { name: approval.name } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      fail("Could not deny the workflow", result);
    }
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
      <WorkflowApprovalWarning />
      {detail.data === null ? (
        <Text variant="callout" tone={detail.error === null ? "muted" : "danger"}>
          {detail.error === null
            ? "Loading the file…"
            : `Could not read ${approval.name}: ${detail.error}`}
        </Text>
      ) : stale ? (
        <Text variant="callout" tone="danger">
          {approval.name} changed after the agent read it. Ask it to request the approval again.
        </Text>
      ) : (
        <>
          <WorkflowApprovalBody detail={detail.data} />
          <WorkflowApprovalActions
            detail={detail.data}
            approveLabel={run === null ? "Approve" : `Approve and run ${run.workflow}`}
            busy={busy}
            canApprove={canApprove}
            onApprove={() => void onApprove()}
            onDeny={() => void onDeny()}
          />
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
