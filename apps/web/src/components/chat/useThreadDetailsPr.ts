import { resolvePullRequestDetailChecks } from "@houston-app/client-runtime/pull-request-checks";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { selectEnvironmentQueryData } from "@houston-app/client-runtime/state/runtime";
import type { EnvironmentProject } from "@houston-app/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, PullRequestRef } from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { usePullRequestChecksRefresh } from "~/hooks/usePullRequestChecksRefresh";
import { useServerConfigs } from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import {
  useEnvironmentQueryIsNewer,
  useEnvironmentQueryRefresh,
  useEnvironmentQuerySelector,
} from "~/state/query";
import { useUiStateStore } from "~/uiStateStore";

import {
  allowedPullRequestMergeMethods,
  buildFixFindingsHandoff,
  buildResolveConflictsPrompt,
  classifyPullRequestChecks,
  isPullRequestConflicting,
  resolvePullRequestMergeMethod,
  resolveThreadPanelPullRequestAction,
} from "../pullRequest/pullRequestDetail.logic";
import { pullRequestChecksState } from "../pullRequest/pullRequestPresentation";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
  usePullRequestHandoffs,
} from "../pullRequest/usePullRequestActions";
import type { ThreadPr } from "../ThreadStatusIndicators";

/**
 * The host's own words for what it needs, when the detail read failed because the host cannot
 * be read without it. Null for any other outcome, including a stale-but-readable PR.
 */
const selectUnreadablePullRequestRequirement = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
): string | null => {
  if (result._tag !== "Failure") return null;
  const error = Option.getOrNull(Cause.findErrorOption(result.cause));
  if (typeof error !== "object" || error === null || !("_tag" in error)) return null;
  if (error._tag !== "PullRequestUnavailableError") return null;
  const requirement = "requirement" in error ? error.requirement : null;
  if (typeof requirement === "string" && requirement.trim().length > 0) return requirement;
  const message = "message" in error ? error.message : null;
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "Houston cannot read this pull request.";
};

// A null checks response is settled; polling cannot find checks.
const isSettledWithoutChecks = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  result._tag === "Success" && result.value === null;

/** The live state of one linked pull request and every action the details card can run on it. */
export function useThreadDetailsPr({
  environmentId,
  pr,
  number,
  reference: linkedReference,
  project,
  onActed,
}: {
  environmentId: EnvironmentId;
  pr: ThreadPr;
  number: number;
  reference?: Pick<PullRequestRef, "host" | "repository" | "number"> | null | undefined;
  project: EnvironmentProject | null;
  onActed?: (() => void) | undefined;
}) {
  const serverConfigs = useServerConfigs();
  const supportsPullRequests = serverConfigs.get(environmentId) !== undefined;
  const repository = sourceControlClients.repositorySelector(project?.repositoryIdentity);
  const reference: PullRequestRef | null =
    supportsPullRequests && project !== null
      ? linkedReference
        ? { ...linkedReference, projectId: project.id as ProjectId }
        : repository !== null
          ? { projectId: project.id as ProjectId, repository, number }
          : null
      : null;
  const detailAtom =
    reference === null
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: { ...reference, allowStale: false },
        });
  // Select query parts because polling rebuilds unchanged results.
  const detailData = useEnvironmentQuerySelector(detailAtom, selectEnvironmentQueryData);
  const unreadableRequirement = useEnvironmentQuerySelector(
    detailAtom,
    selectUnreadablePullRequestRequirement,
  );
  const detailQuery = useEnvironmentQueryRefresh(detailAtom);
  const supportsChecks =
    serverConfigs.get(environmentId)?.environment.capabilities.pullRequestChecks === true;
  const checksAtom =
    supportsChecks && reference !== null && detailData !== null
      ? pullRequestEnvironment.checks({ environmentId, input: reference })
      : null;
  const checksData = useEnvironmentQuerySelector(checksAtom, selectEnvironmentQueryData);
  const checksSettledEmpty = useEnvironmentQuerySelector(checksAtom, isSettledWithoutChecks);
  const checksQuery = useEnvironmentQueryRefresh(checksAtom);
  const checksAreNewer = useEnvironmentQueryIsNewer(checksAtom, detailAtom);
  const detail = resolvePullRequestDetailChecks(detailData, checksData, checksAreNewer);
  const terminology = sourceControlClients.get(
    detail?.provider ?? project?.repositoryIdentity?.provider,
  ).changeRequest;
  const open = reference !== null && (detail?.state ?? pr?.state) === "open";
  const refreshKey = `${environmentId}:${project?.id}:${reference?.host}:${reference?.repository}:${number}`;
  useLiveRefresh(
    () => {
      if (!detailQuery.isPending()) detailQuery.refresh();
    },
    { enabled: open, key: `workspace-pr:${refreshKey}`, intervalMs: 10 * 60_000 },
  );
  usePullRequestChecksRefresh({
    refresh: () => {
      if (!checksQuery.isPending() && !detailQuery.isPending()) checksQuery.refresh();
    },
    enabled: open && supportsChecks && !checksSettledEmpty,
    key: `workspace-pr-checks:${refreshKey}`,
    checks: detail?.checks ?? [],
  });

  const { actionPending, perform } = usePullRequestActionRunner({
    environmentId,
    reference,
    terminology,
    seen: detail,
    // A refused merge usually means the card is behind the host.
    onFailure: (action) => {
      if (action === "merge" || action === "enable-auto-merge") detailQuery.refresh();
    },
    onSuccess: () => {
      checksQuery.refresh();
      onActed?.();
    },
  });
  const { handoff, startHandoff } = usePullRequestHandoffs({ environmentId, detail });
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    (project?.id as ProjectId | undefined) ?? null,
  );
  const [confirmingMerge, setConfirmingMerge] = useState(false);

  const rowAction = resolveThreadPanelPullRequestAction(detail);
  if (confirmingMerge && rowAction !== "merge") {
    setConfirmingMerge(false);
  }
  const conflicting = isPullRequestConflicting(detail);
  const checksState = detail === null ? "none" : classifyPullRequestChecks(detail.checks);
  const checksRollup = detail === null ? null : pullRequestChecksState(detail.checks);
  const selectedMergeMethod = resolvePullRequestMergeMethod(
    allowedPullRequestMergeMethods(detail),
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );

  const startResolveConflicts = () => {
    if (detail === null) return;
    void startHandoff("conflicts", {
      prompt: buildResolveConflictsPrompt({
        number: detail.number,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
      }),
    });
  };

  const startFixChecks = () => {
    const task = fixFindingsTask();
    if (task !== null) void startHandoff("findings", task);
  };
  const fixFindingsTask = () =>
    detail === null
      ? null
      : buildFixFindingsHandoff({
          number: detail.number,
          title: detail.title,
          url: detail.url,
          headBranch: detail.headBranch,
          baseBranch: detail.baseBranch,
          state: detail.state,
          isDraft: detail.isDraft,
          reviewThreads: [],
          comments: [],
          checks: detail.checks,
          commentsTruncated: false,
        });

  return {
    reference,
    detail,
    terminology,
    unreadableRequirement,
    actionPending,
    perform,
    handoff,
    rowAction,
    confirmingMerge,
    setConfirmingMerge,
    conflicting,
    checksState,
    checksRollup,
    mergeMethod: selectedMergeMethod,
    startResolveConflicts,
    startFixChecks,
    fixFindingsTask,
  };
}
