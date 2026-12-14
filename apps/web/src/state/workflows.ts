import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@houston-app/client-runtime/state/runtime";
import {
  deriveWorkflowNeeds,
  type WorkflowNeed,
} from "@houston-app/client-runtime/workflow-thread";
import {
  applyWorkflowRunsUpdate,
  type EnvironmentId,
  type HoustonWorkflowApprovals,
  type WorkflowRunsSnapshot,
  WS_METHODS,
} from "@houston-app/contracts";
import * as Stream from "effect/Stream";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useNowMinuteMs } from "../hooks/useNowMinute";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useEnvironmentQuery } from "./query";

const scheduler = createAtomCommandScheduler();
/** One approval decision at a time per machine, so a double click cannot approve and deny. */
const serialPerEnvironment = {
  mode: "serial",
  key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
} as const;

const EMPTY_RUNS: WorkflowRunsSnapshot = { workflows: [], runs: [], questions: [] };

const workflowRunsAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:workflows:runs",
  tag: WS_METHODS.workflowsSubscribe,
  transform: (stream) =>
    stream.pipe(
      Stream.scan(
        () => EMPTY_RUNS,
        (snapshot, update) => applyWorkflowRunsUpdate(snapshot, update),
      ),
    ),
});

const runUpdatedAtAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const separator = key.indexOf("\u0000");
    const environmentId = key.slice(0, separator) as EnvironmentId;
    const runId = key.slice(separator + 1);
    const result = get(workflowRunsAtom({ environmentId, input: { changes: true } }));
    return result._tag === "Success"
      ? (result.value.runs.find((run) => run.runId === runId)?.updatedAt ?? null)
      : null;
  }).pipe(Atom.withLabel(`web-workflows-run-updated-at:${key}`)),
);

const workflowApprovalsAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:workflows:approvals",
  tag: WS_METHODS.houstonWorkflowApprovalsSubscribe,
});

/**
 * Workflows live on the server, so every reader sees the same two streams: the runs and the
 * questions they ask, and the approval of each workflow file with the requests waiting on a person.
 */
export const workflowEnvironment = {
  runs: workflowRunsAtom,
  approvals: workflowApprovalsAtom,
  /** A run with its steps. It reads again when the run's `updatedAt` in the live list moves. */
  run: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:workflows:run",
    tag: WS_METHODS.workflowsGet,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
    refreshTrigger: ({ environmentId, input }) =>
      runUpdatedAtAtom(`${environmentId}\u0000${input.runId}`),
  }),
  /** One file as a person reads it: the source, and the version they approved to compare it with. */
  approvalDetail: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:workflows:approval-detail",
    tag: WS_METHODS.houstonWorkflowApprovalDetail,
    staleTimeMs: 0,
    idleTtlMs: 30_000,
  }),
  /** The files that define this machine's workflows, and the workflows each defines. */
  definition: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:workflows:definition",
    tag: WS_METHODS.workflowsGetDefinition,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
    // A file added or changed shows up in the approval list, and may define other workflows.
    refreshTrigger: ({ environmentId }) => workflowApprovalsAtom({ environmentId, input: {} }),
  }),
  approve: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:approve",
    tag: WS_METHODS.houstonWorkflowApprove,
    scheduler,
    concurrency: serialPerEnvironment,
  }),
  deny: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:deny",
    tag: WS_METHODS.houstonWorkflowDeny,
    scheduler,
    concurrency: serialPerEnvironment,
  }),
  revoke: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:revoke",
    tag: WS_METHODS.houstonWorkflowRevoke,
    scheduler,
    concurrency: serialPerEnvironment,
  }),
  setEnabled: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:set-enabled",
    tag: WS_METHODS.houstonWorkflowSetEnabled,
    scheduler,
    concurrency: serialPerEnvironment,
  }),
  resume: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:resume",
    tag: WS_METHODS.workflowsResume,
    scheduler,
  }),
  cancel: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:cancel",
    tag: WS_METHODS.workflowsCancel,
    scheduler,
  }),
  answer: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:workflows:answer",
    tag: WS_METHODS.workflowsAnswer,
    scheduler,
  }),
};

/** The live runs and questions of one environment; empty until the first list arrives. */
export function useWorkflowRuns(environmentId: EnvironmentId | null): {
  readonly snapshot: WorkflowRunsSnapshot;
  readonly loaded: boolean;
  readonly error: string | null;
} {
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : workflowEnvironment.runs({ environmentId, input: { changes: true } }),
  );
  return { snapshot: query.data ?? EMPTY_RUNS, loaded: query.data !== null, error: query.error };
}

/** The live approval list of one environment; null until it arrives. */
export function useWorkflowApprovals(
  environmentId: EnvironmentId | null,
): HoustonWorkflowApprovals | null {
  return useEnvironmentQuery(
    environmentId === null ? null : workflowEnvironment.approvals({ environmentId, input: {} }),
  ).data;
}

const workflowStateAtom = environmentAtomList("web-workflow-state", (environmentId) =>
  Atom.make((get) => {
    const approvals = get(workflowEnvironment.approvals({ environmentId, input: {} }));
    const runs = get(workflowEnvironment.runs({ environmentId, input: { changes: true } }));
    return {
      environmentId,
      approvals: approvals._tag === "Success" ? approvals.value : null,
      snapshot: runs._tag === "Success" ? runs.value : null,
    };
  }),
);

export interface EnvironmentWorkflowNeed {
  readonly environmentId: EnvironmentId;
  readonly need: WorkflowNeed;
}

/** What workflows on these environments wait on a person for, oldest first. */
export function useWorkflowNeeds(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<EnvironmentWorkflowNeed> {
  const states = useAtomValue(workflowStateAtom(environmentIdsKey(environmentIds)));
  const nowMs = useNowMinuteMs();
  return states
    .flatMap((state) =>
      deriveWorkflowNeeds({ approvals: state.approvals, snapshot: state.snapshot, nowMs }).map(
        (need) => ({ environmentId: state.environmentId, need }),
      ),
    )
    .toSorted((a, b) => needTime(a.need).localeCompare(needTime(b.need)));
}

function needTime(need: WorkflowNeed): string {
  return need.kind === "approval"
    ? need.request.requestedAt
    : need.kind === "question"
      ? need.question.askedAt
      : need.run.updatedAt;
}
