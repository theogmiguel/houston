import { parseDiffFromFile, type FileDiffMetadata } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useId, useState } from "react";
import { TriangleAlertIcon } from "lucide-react";
import type {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequest,
} from "@houston-app/contracts";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { DIFF_VIEW_UNSAFE_CSS } from "../diffs/StyledDiffCodeView";
import { RelativeTime } from "../RelativeTime";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Text } from "../ui/text";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  WORKFLOW_CODE_BLOCK,
  WORKFLOW_FLAG_CHIP,
  WORKFLOW_GROUP_CARD,
  WORKFLOW_ROW_DIVIDER,
  WORKFLOW_SOURCE_BLOCK,
  WORKFLOW_SOURCE_FRAME,
} from "../ui/workflow-recipes";
import {
  describeOffMachine,
  describePermission,
  describeRuntimeMode,
  NO_APPROVE_SCOPE_REASON,
  shortHash,
} from "./workflowPresentation";

const ESCAPED_CHARACTER = /(\\u\{[0-9A-Fa-f]{1,6}\})/g;

/**
 * The run an approval starts and the whole input it starts with. The input scrolls rather than
 * being cut: approving is consent to exactly this input.
 */
export function WorkflowApprovalStart({
  request,
}: {
  readonly request: HoustonWorkflowApprovalRequest;
}) {
  const run = request.thenStart;
  if (run === null) return null;
  const input =
    run.input === null || run.input === undefined ? null : JSON.stringify(run.input, null, 2);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Text variant="callout">
        Starts{" "}
        <Text as="span" variant="callout" weight="semibold">
          {run.workflow}
        </Text>{" "}
        once approved
        {input === null ? "." : ", with this input:"}
      </Text>
      {input === null ? null : <pre className={WORKFLOW_CODE_BLOCK}>{input}</pre>}
    </div>
  );
}

/** Says so when an approval was recorded but the run it asked to start did not start. */
export function warnStartProblem(startProblem: string | undefined): void {
  if (startProblem === undefined) return;
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: "Approved, but the run did not start",
      description: startProblem,
    }),
  );
}

/** The statement the review exists for. It appears here and nowhere else. */
export function WorkflowApprovalWarning() {
  return (
    <Alert variant="warning">
      <TriangleAlertIcon aria-hidden />
      <AlertDescription>
        Approving lets this file run any code as you on this machine, with your network and file
        access. There is no sandbox.
      </AlertDescription>
    </Alert>
  );
}

function PermissionRows({ detail }: { readonly detail: HoustonWorkflowApprovalDetail }) {
  const { runtimeModes, permissions, offMachine } = detail.approval;
  const rows = [
    ...runtimeModes.map((mode) => ({ key: `mode:${mode}`, label: describeRuntimeMode(mode) })),
    ...permissions.map((permission) => ({
      key: `permission:${permission}`,
      label: describePermission(permission),
    })),
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <Text as="h3" variant="caption" tone="muted" weight="medium" className="ml-1">
        What it may do
      </Text>
      <div className={WORKFLOW_GROUP_CARD}>
        {rows.length === 0 ? (
          <div className="px-3 py-2">
            <Text variant="callout" tone="muted">
              Declares nothing beyond its own run.
            </Text>
          </div>
        ) : (
          rows.map((row) => (
            <div key={row.key} className={`${WORKFLOW_ROW_DIVIDER} px-3 py-2`}>
              <Text variant="callout">{row.label}</Text>
            </div>
          ))
        )}
        {offMachine.length === 0 ? null : (
          <div className={`${WORKFLOW_ROW_DIVIDER} flex flex-col gap-1 px-3 py-2`}>
            <Text variant="caption" tone="warning" weight="medium">
              Reaches outside this machine
            </Text>
            {offMachine.map((line) => (
              <Text key={line} variant="callout">
                {describeOffMachine(line)}
              </Text>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SourceBlock({ source }: { readonly source: string }) {
  const parts = source.split(ESCAPED_CHARACTER);
  return (
    <pre className={WORKFLOW_SOURCE_BLOCK}>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          // oxlint-disable-next-line react/no-array-index-key -- the parts are one string's pieces: only their position tells them apart
          <mark key={index} className={WORKFLOW_FLAG_CHIP}>
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </pre>
  );
}

function SourceDiff({ diff }: { readonly diff: FileDiffMetadata }) {
  const appearance = useRenderedAppearance();
  return (
    <div className={WORKFLOW_SOURCE_FRAME}>
      <FileDiff
        fileDiff={diff}
        options={{
          diffStyle: "unified",
          lineDiffType: "none",
          overflow: "scroll",
          disableFileHeader: true,
          theme: resolveDiffThemeName(appearance),
          themeType: appearance,
          preferredHighlighter: PREFERRED_HIGHLIGHTER,
          unsafeCSS: DIFF_VIEW_UNSAFE_CSS,
        }}
      />
    </div>
  );
}

function WorkflowApprovalProblems({ warnings }: { readonly warnings: ReadonlyArray<string> }) {
  if (warnings.length === 0) return null;
  return (
    <Alert variant="error">
      <TriangleAlertIcon aria-hidden />
      <AlertDescription>{warnings.join(" ")}</AlertDescription>
    </Alert>
  );
}

/**
 * The review in the order of the decision: what changed, what it may do, the source. The warning
 * and the buttons are separate pieces so a card and a dialog can place them.
 */
export function WorkflowApprovalBody({
  detail,
}: {
  readonly detail: HoustonWorkflowApprovalDetail;
}) {
  const { approval, current, approved, warnings } = detail;
  const [fileIndex, setFileIndex] = useState(0);
  const file = current[fileIndex] ?? current[0];
  // A file that cannot be read as a workflow has no source to show: say why, in its place.
  if (file === undefined) return <WorkflowApprovalProblems warnings={warnings} />;
  const before = approved?.find((candidate) => candidate.path === file.path) ?? null;
  const diff =
    approved === null || before === null
      ? null
      : parseDiffFromFile(
          { name: file.path, contents: before.source },
          { name: file.path, contents: file.source },
        );
  const unchanged = before !== null && before.source === file.source;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <Text variant="callout" tone="muted">
          {approved === null ? (
            <>First approval · {shortHash(approval.hash)}</>
          ) : (
            <>
              Changed since you approved{" "}
              {approval.approvedAt === null ? null : (
                <RelativeTime timestamp={approval.approvedAt} />
              )}{" "}
              · {shortHash(approval.approvedHash ?? "")} → {shortHash(approval.hash)}
            </>
          )}
        </Text>
        {approved === null ? null : (
          <Text variant="caption" tone="muted">
            {approval.enabled
              ? "Until you approve it, the version you approved keeps running."
              : "It is switched off, so none of it runs until you switch it on."}
          </Text>
        )}
      </div>
      <PermissionRows detail={detail} />
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Text as="h3" variant="caption" tone="muted" weight="medium" className="ml-1">
            {approved === null ? "Source" : "Changes"}
          </Text>
          {current.length < 2 ? (
            <Text variant="caption" tone="muted" mono>
              {file.path}
            </Text>
          ) : (
            <ToggleGroup
              value={[String(fileIndex)]}
              onValueChange={(next) => setFileIndex(Number(next[0] ?? 0))}
            >
              {current.map((entry, index) => (
                <Toggle key={entry.path} value={String(index)}>
                  {entry.path}
                  {entry.flags.length === 0 ? "" : ` · ${entry.flags.length}`}
                </Toggle>
              ))}
            </ToggleGroup>
          )}
        </div>
        <WorkflowApprovalProblems warnings={warnings} />
        {unchanged ? (
          <Text variant="callout" tone="muted">
            {file.path} is the same as the version you approved.
          </Text>
        ) : diff === null ? (
          <SourceBlock source={file.source} />
        ) : (
          <SourceDiff diff={diff} />
        )}
      </div>
    </div>
  );
}

/**
 * Approve and deny, one click each. A file holding hidden characters adds one acknowledgement
 * above them; nothing else stands between a person and the decision.
 */
export function WorkflowApprovalActions({
  detail,
  approveLabel,
  busy,
  canApprove,
  onApprove,
  onDeny,
  error,
  denyLabel = "Deny",
}: {
  readonly detail: HoustonWorkflowApprovalDetail;
  readonly approveLabel: string;
  readonly busy: boolean;
  readonly canApprove: boolean;
  readonly onApprove: () => void;
  /** Absent when the request is not one to refuse, such as a file reviewed from the settings. */
  readonly onDeny?: (() => void) | undefined;
  /** What the server said when the last decision failed. */
  readonly error?: string | null | undefined;
  /** The deny button's words; a request the file has left is dismissed rather than denied. */
  readonly denyLabel?: string | undefined;
}) {
  const acknowledgeId = useId();
  const scopeId = useId();
  const scopeProps = canApprove ? {} : { "aria-describedby": scopeId };
  const [acknowledged, setAcknowledged] = useState(false);
  // Only a source that holds hidden characters asks for the acknowledgement: another warning,
  // such as a file that does not parse, has nothing highlighted to read.
  const flagged = [...detail.current, ...(detail.approved ?? [])].some(
    (file) => file.flags.length > 0,
  );
  // Nothing to read means nothing the server will approve: the file does not parse or is over a limit.
  const nothingToApprove = detail.current.length === 0;
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {flagged ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id={acknowledgeId}
            checked={acknowledged}
            onCheckedChange={(next) => setAcknowledged(next === true)}
          />
          <Label htmlFor={acknowledgeId}>I read the highlighted characters</Label>
        </div>
      ) : null}
      {error === null || error === undefined ? null : (
        <Alert variant="error" role="alert">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={busy || !canApprove || nothingToApprove || (flagged && !acknowledged)}
          onClick={onApprove}
          {...scopeProps}
        >
          {approveLabel}
        </Button>
        {onDeny === undefined ? null : (
          <Button variant="ghost" disabled={busy || !canApprove} onClick={onDeny} {...scopeProps}>
            {denyLabel}
          </Button>
        )}
      </div>
      {canApprove ? null : (
        <Text variant="caption" tone="muted" id={scopeId}>
          {NO_APPROVE_SCOPE_REASON}
        </Text>
      )}
    </div>
  );
}
