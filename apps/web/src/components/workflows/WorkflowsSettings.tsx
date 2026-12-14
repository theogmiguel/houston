import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import type {
  EnvironmentId,
  HoustonWorkflowApprovalRequest,
  HoustonWorkflowFileApproval,
  RuntimeMode,
} from "@houston-app/contracts";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkflowApprovals, useWorkflowRuns, workflowEnvironment } from "../../state/workflows";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Text } from "../ui/text";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  WorkflowApprovalActions,
  WorkflowApprovalBody,
  WorkflowApprovalStart,
  WorkflowApprovalWarning,
} from "./WorkflowApprovalReview";
import { describeRuntimeMode } from "./workflowPresentation";
import {
  fileTriggers,
  needsReview,
  WORKFLOW_FILE_STATE_LABEL,
  type WorkflowFileState,
  type WorkflowsSettingsSearch,
} from "./workflowsSettings.logic";

const MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
/** The select's value for "no ceiling": a workflow's agents run in whatever mode their step asks for. */
const NO_CEILING = "none";

const STATE_VARIANT: Record<WorkflowFileState, "success" | "warning" | "outline" | "error"> = {
  approved: "success",
  changed: "warning",
  pending: "outline",
  revoked: "error",
};

function GlobalSwitches() {
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const ceiling = settings.workflowMaxRuntimeMode;
  return (
    <SettingsSection title="Workflows" variant="plain">
      <SettingsRow
        title="Run workflows"
        description="Approved workflow files start on their triggers."
        settingKeys={["workflowsEnabled"]}
        serverScoped
        control={
          <Switch
            checked={settings.workflowsEnabled}
            onCheckedChange={(checked) => update({ workflowsEnabled: checked })}
            aria-label="Run workflows"
          />
        }
      />
      <SettingsRow
        title="Webhook triggers"
        description="Lets GitHub and other services start runs. Their requests reach this machine."
        settingKeys={["workflowWebhooksEnabled"]}
        serverScoped
        control={
          <Switch
            checked={settings.workflowWebhooksEnabled}
            onCheckedChange={(checked) => update({ workflowWebhooksEnabled: checked })}
            aria-label="Webhook triggers"
          />
        }
      />
      <SettingsRow
        title="Watch GitHub"
        description="Asks GitHub about once a minute while a run waits on an issue or pull request."
        settingKeys={["workflowForgePollingEnabled"]}
        serverScoped
        control={
          <Switch
            checked={settings.workflowForgePollingEnabled}
            onCheckedChange={(checked) => update({ workflowForgePollingEnabled: checked })}
            aria-label="Watch GitHub"
          />
        }
      />
      <SettingsRow
        title="Highest agent mode"
        description="Agents a workflow starts never run above this, whatever its file asks for."
        settingKeys={["workflowMaxRuntimeMode"]}
        serverScoped
        control={
          <Select
            value={ceiling ?? NO_CEILING}
            onValueChange={(value) =>
              update({
                workflowMaxRuntimeMode: MODES.find((mode) => mode === value) ?? null,
              })
            }
          >
            <SelectTrigger aria-label="Highest agent mode" className="w-52">
              <SelectValue>
                {ceiling === null ? "No limit" : describeRuntimeMode(ceiling)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={NO_CEILING}>No limit</SelectItem>
              {MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {describeRuntimeMode(mode)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

function ReviewDialog({
  environmentId,
  name,
  request,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string | null;
  /** The request waiting on this file: it can be refused as well as approved, and approving starts its run. */
  readonly request: HoustonWorkflowApprovalRequest | null;
  readonly onClose: () => void;
}) {
  const detail = useEnvironmentQuery(
    name === null ? null : workflowEnvironment.approvalDetail({ environmentId, input: { name } }),
  );
  const canApprove = useAtomValue(workflowEnvironment.approve.permissionAtom(environmentId));
  const approve = useAtomCommand(workflowEnvironment.approve, {
    label: "workflow approve",
    reportFailure: false,
  });
  const deny = useAtomCommand(workflowEnvironment.deny, {
    label: "workflow deny",
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const fail = (title: string, result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: String(squashAtomCommandFailure(result)),
      }),
    );
  const decide = async (kind: "approve" | "deny") => {
    if (name === null || detail.data === null) return;
    setBusy(true);
    const result =
      kind === "approve"
        ? await approve({ environmentId, input: { name, hash: detail.data.approval.hash } })
        : await deny({ environmentId, input: { name } });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        fail(
          kind === "approve" ? "Could not approve the workflow" : "Could not deny the workflow",
          result,
        );
      }
      return;
    }
    onClose();
  };
  return (
    <Dialog open={name !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review {name}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-w-0 flex-col gap-3">
            {request === null ? null : <WorkflowApprovalStart request={request} />}
            <WorkflowApprovalWarning />
            {detail.data === null ? (
              <Text variant="callout" tone={detail.error === null ? "muted" : "danger"}>
                {detail.error === null
                  ? "Loading the file…"
                  : `Could not read ${name ?? "the file"}: ${detail.error}`}
              </Text>
            ) : (
              <>
                <WorkflowApprovalBody detail={detail.data} />
                <WorkflowApprovalActions
                  detail={detail.data}
                  approveLabel={
                    request?.thenStart ? `Approve and run ${request.thenStart.workflow}` : "Approve"
                  }
                  busy={busy}
                  canApprove={canApprove}
                  onApprove={() => void decide("approve")}
                  onDeny={request !== null ? () => void decide("deny") : undefined}
                />
              </>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function FileRow({
  environmentId,
  file,
  triggers,
  onReview,
}: {
  readonly environmentId: EnvironmentId;
  readonly file: HoustonWorkflowFileApproval;
  readonly triggers: ReadonlyArray<string>;
  readonly onReview: () => void;
}) {
  const revoke = useAtomCommand(workflowEnvironment.revoke, {
    label: "workflow revoke",
    reportFailure: false,
  });
  const setEnabled = useAtomCommand(workflowEnvironment.setEnabled, {
    label: "workflow set enabled",
    reportFailure: false,
  });
  const report = (title: string, result: Parameters<typeof isAtomCommandInterrupted>[0]) => {
    if (isAtomCommandInterrupted(result) || result._tag !== "Failure") return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: String(squashAtomCommandFailure(result)),
      }),
    );
  };
  const onRevoke = async () => {
    const confirmed =
      (await requestConfirmDialog(
        `Revoke approval of ${file.name}?\nIt stops running until you approve it again.`,
        { variant: "destructive", confirmLabel: "Revoke" },
      )) ?? window.confirm(`Revoke approval of ${file.name}?`);
    if (!confirmed) return;
    const result = await revoke({ environmentId, input: { name: file.name } });
    if (result._tag === "Failure") report("Could not revoke the workflow", result);
  };
  const onToggle = async (enabled: boolean) => {
    const result = await setEnabled({ environmentId, input: { name: file.name, enabled } });
    if (result._tag === "Failure") report("Could not change the workflow", result);
  };
  return (
    <SettingsRow
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Text as="span" variant="body" mono truncate>
            {file.name}
          </Text>
          <Badge variant={STATE_VARIANT[file.state]}>{WORKFLOW_FILE_STATE_LABEL[file.state]}</Badge>
        </span>
      }
      description={triggers.length === 0 ? "Started by hand or by an agent." : triggers.join(" · ")}
      control={
        <div className="flex items-center gap-2">
          {needsReview(file.state) ? (
            <Button size="sm" variant="primary" onClick={onReview}>
              Review…
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={() => void onRevoke()}>
                Revoke
              </Button>
              <Switch
                checked={file.enabled}
                onCheckedChange={(checked) => void onToggle(checked)}
                aria-label={`Run ${file.name}`}
              />
            </>
          )}
        </div>
      }
    />
  );
}

function FileList({
  environmentId,
  review,
}: {
  readonly environmentId: EnvironmentId;
  readonly review: string | undefined;
}) {
  const approvals = useWorkflowApprovals(environmentId);
  const { snapshot } = useWorkflowRuns(environmentId);
  const definition = useEnvironmentQuery(
    workflowEnvironment.definition({ environmentId, input: {} }),
  );
  // A link's file opens once; a dialog closed by hand stays closed until the link changes.
  const [chosen, setChosen] = useState<{
    readonly link: string | undefined;
    readonly name: string | null;
  }>({
    link: review,
    name: review ?? null,
  });
  const reviewing = chosen.link === review ? chosen.name : (review ?? null);
  const setReviewing = (name: string | null) => setChosen({ link: review, name });
  const files = approvals?.files ?? null;
  return (
    <SettingsSection title="Workflow files" variant="plain">
      {files === null ? (
        <div className="px-4 py-3">
          <Text variant="callout" tone="muted">
            Loading workflow files…
          </Text>
        </div>
      ) : files.length === 0 ? (
        <div className="px-4 py-3">
          <Text variant="callout" tone="muted">
            No workflow files yet. Ask an agent to write one, or add a file to{" "}
            <Text as="span" variant="callout" mono>
              {approvals?.directory}
            </Text>
            .
          </Text>
        </div>
      ) : (
        files.map((file) => (
          <FileRow
            key={file.name}
            environmentId={environmentId}
            file={file}
            triggers={fileTriggers(
              definition.data?.files.find((entry) => entry.name === file.name)?.workflows ?? [],
              snapshot.workflows,
            )}
            onReview={() => setReviewing(file.name)}
          />
        ))
      )}
      <ReviewDialog
        environmentId={environmentId}
        name={reviewing}
        request={files?.find((file) => file.name === reviewing)?.pendingRequest ?? null}
        onClose={() => setReviewing(null)}
      />
    </SettingsSection>
  );
}

/** Settings → Workflows: what workflows may do on this machine, and the files that define them. */
export function WorkflowsSettings({ workflowFile }: WorkflowsSettingsSearch) {
  const { environment, connectedEnvironments } = useSettingsScope();
  const environmentId = (environment ?? connectedEnvironments[0])?.environmentId ?? null;
  return (
    <SettingsPageContainer>
      <GlobalSwitches />
      {environmentId === null ? null : (
        <FileList environmentId={environmentId} review={workflowFile} />
      )}
    </SettingsPageContainer>
  );
}
