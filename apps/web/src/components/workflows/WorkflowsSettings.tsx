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
  WorkflowRun,
} from "@houston-app/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkflowApprovals, useWorkflowRuns, workflowEnvironment } from "../../state/workflows";
import { useSettingsScope } from "../settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";
import { RelativeTime } from "../RelativeTime";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Text } from "../ui/text";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WORKFLOW_RECENT_RUN } from "../ui/workflow-recipes";
import {
  WorkflowApprovalActions,
  WorkflowApprovalBody,
  WorkflowApprovalStart,
  WorkflowApprovalWarning,
  warnStartProblem,
} from "./WorkflowApprovalReview";
import { resolveApprovalDetail } from "./workflowApprovalDetail.logic";
import { WorkflowRunDialog } from "./WorkflowRunDialog";
import {
  approvalFailureText,
  describeRuntimeMode,
  failureMessage,
  runStatusWord,
} from "./workflowPresentation";
import {
  fileBadge,
  fileDescription,
  fileTriggers,
  hasApproval,
  needsReview,
  recentRunsOfFile,
  type WorkflowsSettingsSearch,
} from "./workflowsSettings.logic";

const MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
/** The select's value for no raise: a workflow's agents are held to each project's own default mode. */
const NO_CEILING = "none";
/** Runs listed under a file: enough to find the last one, few enough to keep the row a row. */
const RECENT_RUNS_PER_FILE = 3;

function WorkflowSwitches() {
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const ceiling = settings.workflowMaxRuntimeMode;
  return (
    <>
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
        description="Agents a workflow starts run in their project's default mode. This raises the most a workflow may ask for above it. A mode below a project's default changes nothing for that project."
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
                {ceiling === null ? "Project default" : describeRuntimeMode(ceiling)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={NO_CEILING}>Project default</SelectItem>
              {MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {describeRuntimeMode(mode)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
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
  const [error, setError] = useState<string | null>(null);
  // A request the file has left asks for a version that is gone: approving the file as it is now
  // starts nothing, and the dialog says so.
  const live = request !== null && !request.stale ? request : null;
  // The query keeps the file as it was last read: with a request, only the version it covers is shown.
  const view = resolveApprovalDetail(detail, name ?? "the file", live?.hash ?? null);
  const decide = async (kind: "approve" | "deny") => {
    if (name === null) return;
    const shown = view.kind === "ready" ? view.detail.approval.hash : null;
    if (kind === "approve" && shown === null) return;
    setBusy(true);
    setError(null);
    const result =
      shown !== null && kind === "approve"
        ? await approve({
            environmentId,
            // The request and file this dialog showed: one replaced or changed meanwhile is refused.
            input: { name, hash: shown, ...(live === null ? {} : { code: live.code }) },
          })
        : await deny({
            environmentId,
            input: { name, ...(request === null ? {} : { code: request.code }) },
          });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setError(approvalFailureText(failureMessage(squashAtomCommandFailure(result))));
      }
      return;
    }
    if (kind === "approve") warnStartProblem(result.value.startProblem);
    onClose();
  };
  return (
    <Dialog
      open={name !== null}
      onOpenChange={(open) => {
        if (open) return;
        setError(null);
        onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review {name}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-w-0 flex-col gap-3">
            {live === null ? null : <WorkflowApprovalStart request={live} />}
            {request?.stale === true ? (
              <Alert variant="warning">
                <AlertDescription>
                  An agent asked for an earlier version of this file. Approving it as it is now does
                  not start that agent's run.
                </AlertDescription>
              </Alert>
            ) : null}
            <WorkflowApprovalWarning />
            {view.kind === "ready" ? (
              <>
                <WorkflowApprovalBody detail={view.detail} />
                <WorkflowApprovalActions
                  detail={view.detail}
                  approveLabel={
                    live?.thenStart ? `Approve and run ${live.thenStart.workflow}` : "Approve"
                  }
                  busy={busy}
                  canApprove={canApprove}
                  error={error}
                  onApprove={() => void decide("approve")}
                  onDeny={request !== null ? () => void decide("deny") : undefined}
                  denyLabel={request?.stale === true ? "Dismiss the request" : "Deny"}
                />
              </>
            ) : (
              <Text variant="callout" tone={view.kind === "loading" ? "muted" : "danger"}>
                {view.kind === "loading" ? "Loading the file…" : view.message}
              </Text>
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
  recentRuns,
  onReview,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly file: HoustonWorkflowFileApproval;
  readonly triggers: ReadonlyArray<string>;
  readonly recentRuns: ReadonlyArray<WorkflowRun>;
  readonly onReview: () => void;
  readonly onOpenRun: (runId: string) => void;
}) {
  const revoke = useAtomCommand(workflowEnvironment.revoke, {
    label: "workflow revoke",
    reportFailure: false,
  });
  const setEnabled = useAtomCommand(workflowEnvironment.setEnabled, {
    label: "workflow set enabled",
    reportFailure: false,
  });
  const canChange = useAtomValue(workflowEnvironment.revoke.permissionAtom(environmentId));
  const report = (title: string, result: Parameters<typeof isAtomCommandInterrupted>[0]) => {
    if (isAtomCommandInterrupted(result) || result._tag !== "Failure") return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: failureMessage(squashAtomCommandFailure(result)),
      }),
    );
  };
  const onRevoke = async () => {
    const confirmed =
      (await requestConfirmDialog(
        `Revoke approval of ${file.name}?\nRuns that already started keep going until they end. No new run or trigger starts until you approve it again.`,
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
  const badge = fileBadge(file);
  return (
    <SettingsRow
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Text as="span" variant="body" mono truncate>
            {file.name}
          </Text>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </span>
      }
      description={fileDescription(file, triggers)}
      control={
        <div className="flex items-center gap-2">
          {needsReview(file.state) ? (
            <Button size="sm" variant="primary" onClick={onReview}>
              Review…
            </Button>
          ) : null}
          {hasApproval(file.state) ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={!canChange}
                onClick={() => void onRevoke()}
              >
                Revoke
              </Button>
              <Switch
                checked={file.enabled}
                disabled={!canChange}
                onCheckedChange={(checked) => void onToggle(checked)}
                aria-label={`Run ${file.name}`}
              />
            </>
          ) : null}
        </div>
      }
    >
      {recentRuns.length === 0 ? null : (
        <ul aria-label={`Recent runs of ${file.name}`} className="flex flex-col gap-0.5 pt-1">
          {recentRuns.map((run) => (
            <li key={run.runId} className="min-w-0">
              <button
                type="button"
                onClick={() => onOpenRun(run.runId)}
                className={WORKFLOW_RECENT_RUN}
              >
                <Text as="span" variant="callout" truncate className="min-w-0">
                  {run.title}
                </Text>
                <Text as="span" variant="caption" tone="muted" className="shrink-0">
                  {runStatusWord(run)} · <RelativeTime timestamp={run.startedAt} />
                </Text>
              </button>
            </li>
          ))}
        </ul>
      )}
    </SettingsRow>
  );
}

function WorkflowFiles({
  environmentId,
  review,
  openRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly review: string | undefined;
  readonly openRun: string | undefined;
}) {
  const approvals = useWorkflowApprovals(environmentId);
  const { snapshot } = useWorkflowRuns(environmentId);
  const definition = useEnvironmentQuery(
    workflowEnvironment.definition({ environmentId, input: {} }),
  );
  const navigate = useNavigate({ from: "/settings/automations" });
  // Both dialogs live in the address, so a reload or a shared link opens the same one.
  const setSearch = (patch: {
    workflowFile?: string | undefined;
    workflowRun?: string | undefined;
  }) =>
    void navigate({
      to: "/settings/automations",
      search: (previous) => {
        const { workflowFile, workflowRun, ...rest } = previous;
        const next = { workflowFile, workflowRun, ...patch };
        return {
          ...rest,
          ...(next.workflowFile === undefined ? {} : { workflowFile: next.workflowFile }),
          ...(next.workflowRun === undefined ? {} : { workflowRun: next.workflowRun }),
        };
      },
      replace: true,
    });
  const files = approvals?.files ?? null;
  const definedBy = (name: string) =>
    definition.data?.files.find((entry) => entry.name === name)?.workflows ?? [];
  return (
    <>
      <div className="px-4 pt-4 pb-1">
        <Text as="h3" variant="callout" weight="medium">
          Workflow files
        </Text>
      </div>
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
            triggers={fileTriggers(definedBy(file.name), snapshot.workflows)}
            recentRuns={recentRunsOfFile(definedBy(file.name), snapshot.runs, RECENT_RUNS_PER_FILE)}
            onReview={() => setSearch({ workflowFile: file.name })}
            onOpenRun={(runId) => setSearch({ workflowRun: runId })}
          />
        ))
      )}
      <ReviewDialog
        environmentId={environmentId}
        name={review ?? null}
        request={files?.find((file) => file.name === review)?.pendingRequest ?? null}
        onClose={() => setSearch({ workflowFile: undefined })}
      />
      <WorkflowRunDialog
        environmentId={environmentId}
        runId={openRun ?? null}
        onClose={() => setSearch({ workflowRun: undefined })}
      />
    </>
  );
}

/**
 * The Workflows section of Settings → Automations: what workflows may do on this machine, and the
 * files that define them with the state each is in.
 */
export function WorkflowsSection({ workflowFile, workflowRun }: WorkflowsSettingsSearch) {
  const { environment, connectedEnvironments } = useSettingsScope();
  const environmentId = (environment ?? connectedEnvironments[0])?.environmentId ?? null;
  return (
    <SettingsSection title="Workflows" variant="plain">
      <WorkflowSwitches />
      {environmentId === null ? null : (
        <WorkflowFiles environmentId={environmentId} review={workflowFile} openRun={workflowRun} />
      )}
    </SettingsSection>
  );
}
