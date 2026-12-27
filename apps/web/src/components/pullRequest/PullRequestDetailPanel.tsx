import { projectChangeRequestUrl } from "@houston-app/client-runtime/change-request-links";
import { normalizeThreadPullRequestKey } from "@houston-app/client-runtime/thread-pull-requests";
import { useAtomValue } from "@effect/atom-react";
import { usePullRequestStack } from "~/state/usePullRequestStack";
import { scopeProjectRef, scopeThreadRef } from "@houston-app/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type EnvironmentId,
  type PullRequestAction,
  type PullRequestDetail,
  type PullRequestMergeMethod,
  type PullRequestListEntry,
  type PullRequestUpdateMethod,
  type PullRequestRef,
  type PullRequestReviewGuideStop,
  type PullRequestSummary,
  resolveEnvironmentMachineKind,
  type ScopedThreadRef,
} from "@houston-app/contracts";
import { PanelRightIcon, WrenchIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { type PullRequestDetailTab, useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import {
  usePullRequestDefaultMergeMethodResolver,
  writeHandoffToComposer,
} from "./usePullRequestActions";
import { offHeadPullRequestCheckoutToast } from "./pullRequestCheckoutToast";
import { usePreparePullRequestThreadAction } from "~/state/sourceControlActions";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { useProjects, useServerConfigs } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useMergeQueueEntry } from "~/state/mergeQueue";
import { pullRequestEnvironment, usePullRequestTurnRefresh } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { PullRequestStackMenu } from "./PullRequestStackMenu";
import { pullRequestCompletionScope } from "./PullRequestMarkdownTextarea";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@houston-app/client-runtime/source-control-clients";
import { PullRequestThreadLinks } from "./PullRequestThreadLinks";
import { vcsEnvironment } from "~/state/vcs";
import { useUiStateStore } from "~/uiStateStore";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import { PullRequestPageBackButton, PullRequestPageHeader } from "./PullRequestPageHeader";
import { PullRequestPageTabs, type PullRequestPageTab } from "./PullRequestPageTabs";
import {
  PullRequestNextStepCard,
  PullRequestNextStepStatus,
  PullRequestNextStepRows,
} from "./PullRequestNextStepCard";
import { pullRequestNextStep } from "./pullRequestNextStep.logic";
import { pullRequestReadiness } from "./pullRequestReadiness.logic";
import { PullRequestDetailGhost } from "./PullRequestGhosts";
import { PullRequestCopyableCode } from "./PullRequestCopyableCode";
import { pullRequestRefKey, usePullRequestDetail } from "./usePullRequestDetail";
import { PullRequestActionsMenu } from "./PullRequestActionsMenu";
import {
  PullRequestApproveWorkflowsButton,
  PullRequestCheckoutMenu,
  PullRequestPrimaryAction,
  PullRequestResolveConflictsButton,
} from "./PullRequestDetailActions";
import { PullRequestBaseBranch } from "./PullRequestBaseBranch";
import { PullRequestTitleEditor } from "./PullRequestTitleEditor";
import { SourceControlAppAccessNotice } from "../SourceControlAppAccessNotice";
import { DiffPanelLoadingState } from "../DiffPanelShell";
import { PullRequestsUnavailableState } from "./PullRequestsUnavailableState";
import type { PullRequestAgentSelectionInput } from "./PullRequestCodeTab";
import { openOnHostLabel } from "./pullRequestLinkContextMenu";
import { PullRequestMarkdownContext } from "./PullRequestMarkdown";
import { pullRequestMarkdownPlugins } from "./pullRequestMarkdown.logic";
import { PullRequestComposer } from "./PullRequestComposer";
import { MERGE_QUEUE_ROW_HIDDEN } from "../ui/merge-queue-recipes";
import { PR_HAIRLINE_CLS, PR_PAGE_CLS } from "../ui/pull-request-page-recipes";
import { MenuCheckboxItem, MenuGroup, MenuGroupLabel } from "../ui/menu";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { MergeQueueEntryPanel } from "./MergeQueueEntryPanel";
import { PullRequestConversation } from "./PullRequestConversation";
import { PullRequestChecksGlyph } from "./pullRequestIcons";
import {
  buildAddSelectionToAgentHandoff,
  buildAskAboutGuideStopHandoff,
  buildAskAboutPullRequestHandoff,
  buildExplainPullRequestHandoff,
  buildFixFindingHandoff,
  buildFixFindingsHandoff,
  buildPullRequestCommentContext,
  buildPullRequestContext,
  buildResolveConflictsPrompt,
  loadingPullRequestCheckoutCommand,
  isPullRequestNotFound,
  isStackedPullRequestBase,
  pullRequestActionNeedsHostRefresh,
  pullRequestCheckoutCommand,
  pullRequestFindingKey,
  pullRequestHandoffLabels,
  PULL_REQUEST_MERGE_METHOD_LABELS,
  checkoutFailureDescription,
  readableFailure,
  resolvePullRequestPrimaryControl,
  allowedPullRequestMergeMethods,
  allowsSinglePullRequestMerge,
  canDeletePullRequestBranch,
  isPullRequestConflicting,
  resolveBaseFreshness,
  resolvePullRequestMergeMethod,
  type PullRequestChatSubject,
  type PullRequestFinding,
  shouldRefreshPullRequestActivity,
} from "./pullRequestDetail.logic";
import { resolvePullRequestReferenceHost } from "./pullRequestDetailSnapshot";
import { resolvePickableEnvironments } from "./pullRequestProjectAssignment.logic";
import { PullRequestChecksTab } from "./PullRequestChecksTab";
import {
  pullRequestChecksState,
  pullRequestChecksStatePresentation,
  resolvePullRequestState,
  summarizePullRequestChecks,
} from "./pullRequestPresentation";
import { PullRequestGuideTab } from "./PullRequestGuideTab";
import { guideRunKey, useGuideRunStore } from "./guide/guideRunStore";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";

const actionFailureLabels = (term: string): Record<PullRequestAction, string> => ({
  merge: `Could not merge this ${term}`,
  ready: "Could not mark this ready for review",
  draft: "Could not convert this to a draft",
  close: `Could not close this ${term}`,
  reopen: `Could not reopen this ${term}`,
  "update-branch": "Could not update this branch",
  "enable-auto-merge": "Could not turn on auto-merge",
  "disable-auto-merge": "Could not turn off auto-merge",
  revert: `Could not open a revert ${term}`,
  "delete-branch": "Could not delete this branch",
  "approve-workflows": "Could not approve workflows",
});

const actionFailureHints = (term: string): Record<PullRequestAction, string> => ({
  merge:
    "The host refused the merge. Check that you have write access, that the checks it requires have passed, and that the branch is not conflicting.",
  ready: "The host refused it. Check that you have write access to this repository.",
  draft: "The host refused it. Check that you have write access to this repository.",
  close: "The host refused it. Check that you have write access, or that you opened it.",
  reopen:
    "The host refused it. Check that you have write access, and that the branch still exists.",
  "update-branch":
    "The host refused it. Check that you have write access to the branch (a fork branch also needs its author to allow edits from maintainers), and that it does not conflict with the base.",
  "enable-auto-merge":
    "The host refused it. Check that this repository allows auto-merge, that you have write access, and that there is something left for it to wait on.",
  "disable-auto-merge":
    "The host refused it. Check that you have write access, and that the merge has not already happened.",
  revert: `The host refused it. Check that you have write access and that this ${term} was merged on the host.`,
  "delete-branch":
    "The host refused it. Check that you have write access to the source repository and that the branch has not moved since this page loaded.",
  "approve-workflows":
    "The host refused it. Check that you have Actions write access and that these workflow runs are still awaiting approval.",
});

const UPDATE_BRANCH_REBASE_FAILURE_HINT =
  "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.";

// Checks is a local view; the persisted tab set stays in the right-panel store.
type DetailTab = PullRequestDetailTab | "checks";

// The pane width from which the next-step card fits beside the text column.
const CARD_BESIDE_MIN_WIDTH_PX = 880;

const COMMENT_FILTER_STORAGE_KEY = "houston:pull-request-comment-filter:v2";
const CommentFilterSchema = Schema.Struct({ bots: Schema.Boolean, resolved: Schema.Boolean });
// Resolved conversations fold to a line, so they are worth listing; bots mostly are not.
const DEFAULT_COMMENT_FILTER: typeof CommentFilterSchema.Type = { bots: false, resolved: true };

// Defer the diff viewer's worker pool until Code is approached.
const loadCodeTab = () => import("./PullRequestCodeTab");
const PullRequestCodeTab = lazy(loadCodeTab);

function reportCheckoutCommandError(error: Error) {
  toastManager.add({
    type: "error",
    title: "Could not copy checkout command",
    description: error.message,
  });
}

function resolvePullRequestReference(
  requestedReference: PullRequestRef,
  repositoryIdentity: Parameters<typeof resolvePullRequestReferenceHost>[1],
  supportsThreadPullRequests: boolean,
): PullRequestRef {
  return supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(requestedReference, repositoryIdentity)
    : {
        projectId: requestedReference.projectId,
        repository: requestedReference.repository,
        number: requestedReference.number,
      };
}

function pullRequestMarkdownContext(
  detail: Pick<PullRequestDetail, "provider" | "url" | "repository"> | null,
  threadRef: ScopedThreadRef | null,
) {
  return {
    remarkPlugins: pullRequestMarkdownPlugins(detail),
    lineBreaks: sourceControlClients.find(detail?.provider ?? "")?.hardLineBreaks ?? false,
    threadRef,
    repository: detail?.repository ?? null,
  };
}

function pullRequestStackReference(
  detail: Pick<PullRequestDetail, "url" | "capabilities"> | null,
  reference: PullRequestRef,
  supportsThreadPullRequests: boolean,
) {
  return detail === null || detail.capabilities.stacks !== true || !supportsThreadPullRequests
    ? null
    : {
        ...reference,
        host: reference.host ?? sourceControlClients.parseChangeRequestUrl(detail.url)?.link.host,
      };
}

export function PullRequestDetailPanel({
  environmentId,
  shortcutsEnabled,
  getShortcutContext,
  threadRef = null,
  reference: requestedReference,
  listEntry = null,
  refreshToken: forcedRefreshToken = 0,
  tabOnPage = false,
  onActed,
  onClose,
  context = "page",
  composerDraftTarget,
  onBack,
  onSelectPullRequest,
  onGuideShown,
  initialTab = "summary",
  onTabChange,
}: {
  environmentId: EnvironmentId;
  shortcutsEnabled: boolean;
  getShortcutContext: () => ShortcutMatchContext;
  onSelectPullRequest?: ((reference: PullRequestRef) => void) | undefined;
  threadRef?: ScopedThreadRef | null;
  reference: PullRequestRef;
  listEntry?: PullRequestListEntry | null;
  refreshToken?: number;
  /**
   * The pull requests page's panel: its tab lives in the guide run store, where a review guide
   * notification can switch it.
   */
  tabOnPage?: boolean;
  onActed?: (
    action?: PullRequestAction,
    phase?: "sent" | "done" | "failed",
    reply?: PullRequestSummary,
  ) => void;
  onClose?: () => void;
  context?: "page" | "thread";
  composerDraftTarget?: ScopedThreadRef | DraftId;
  onBack?: (() => void) | undefined;
  onGuideShown?: (() => void) | undefined;
  initialTab?: PullRequestDetailTab;
  onTabChange?: ((tab: PullRequestDetailTab) => void) | undefined;
}) {
  const environmentConfigs = useServerConfigs();
  const projects = useProjects();
  const project = projects.find(
    (project) =>
      project.id === requestedReference.projectId && project.environmentId === environmentId,
  );
  const repositoryIdentity = project?.repositoryIdentity;
  const supportsThreadPullRequests = environmentConfigs.get(environmentId) !== undefined;
  const reference = resolvePullRequestReference(
    requestedReference,
    repositoryIdentity,
    supportsThreadPullRequests,
  );
  const loadingCheckoutCommand = loadingPullRequestCheckoutCommand(reference, repositoryIdentity);
  const unavailableHostUrl = projectChangeRequestUrl(
    repositoryIdentity,
    reference.repository,
    reference.number,
  );
  const pullRequestKey = pullRequestRefKey(reference);
  const matchingListEntry =
    listEntry?.projectId === reference.projectId &&
    listEntry.repository.toLowerCase() === reference.repository.toLowerCase() &&
    (reference.host === undefined ||
      listEntry.host.toLowerCase() === reference.host.toLowerCase()) &&
    listEntry.number === reference.number
      ? listEntry
      : null;
  const linkedReference = sourceControlClients.parseChangeRequestUrl(
    matchingListEntry?.url ?? unavailableHostUrl ?? "",
  )?.link;
  useEnvironmentQuery(
    context === "page" &&
      supportsThreadPullRequests &&
      linkedReference &&
      (reference.host === undefined ||
        reference.host.toLowerCase() === linkedReference.host.toLowerCase())
      ? pullRequestEnvironment.linkedThreads({
          environmentId,
          input: { ...reference, ...normalizeThreadPullRequestKey(linkedReference) },
        })
      : null,
  );
  useEnvironmentQuery(pullRequestEnvironment.changeBreakdown({ environmentId, input: reference }));
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const [openReviewRequest, setOpenReviewRequest] = useState(0);
  const {
    canWriteSourceControl,
    detailQuery,
    activityQuery,
    activity,
    sharedSummary,
    coreDetail,
    detail,
  } = usePullRequestDetail(environmentId, reference, matchingListEntry);
  const { entry: queueEntry } = useMergeQueueEntry(
    environmentId,
    reference.projectId,
    reference.number,
  );
  const [selectedTab, setTab] = useState<PullRequestDetailTab>(initialTab);
  const [checksTabOpen, setChecksTabOpen] = useState(false);
  const reviewGuidesEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.reviewGuidesEnabled,
  );
  const guideKey = guideRunKey(environmentId, reference);
  const pageTab = useGuideRunStore((state) =>
    tabOnPage && state.pageDetailTab?.key === guideKey ? state.pageDetailTab.tab : null,
  );
  const storedTab: DetailTab = checksTabOpen
    ? "checks"
    : tabOnPage
      ? (pageTab ?? initialTab)
      : selectedTab;
  // The timeline is part of the conversation; stored ids stay valid.
  const requestedTab: DetailTab = storedTab === "timeline" ? "summary" : storedTab;
  const guideWriter = useReviewGuideWriter({
    environmentId,
    reference,
    title: detail?.title ?? null,
  });
  const isTabAvailable = (value: DetailTab) =>
    (value !== "queue" || queueEntry !== null) &&
    (value !== "code" || detail === null || detail.capabilities.diff) &&
    (value !== "guide" ||
      (reviewGuidesEnabled &&
        (requestedTab === "guide" || guideWriter.running || guideWriter.data?.guide != null))) &&
    (value !== "checks" || detail !== null);
  // An unavailable tab falls back without overwriting the saved selection.
  const tab = isTabAvailable(requestedTab) ? requestedTab : "summary";
  const queueTabHidden = tab === "queue" ? undefined : MERGE_QUEUE_ROW_HIDDEN;
  // These fill the pane and scroll inside themselves; the rest scroll as one page.
  const fills = tab === "code" || tab === "guide" || tab === "queue";
  // A review-guide notification switches the page tab; a local Checks view must yield to it.
  const [seenPageTab, setSeenPageTab] = useState(pageTab);
  if (seenPageTab !== pageTab) {
    setSeenPageTab(pageTab);
    if (tabOnPage && pageTab !== null) setChecksTabOpen(false);
  }
  const pageScrollRef = useRef<HTMLDivElement | null>(null);
  const pageScrollByTab = useRef<Partial<Record<DetailTab, number>>>({});
  const selectTab = (next: DetailTab) => {
    if (!fills && pageScrollRef.current !== null) {
      pageScrollByTab.current[tab] = pageScrollRef.current.scrollTop;
    }
    if (next === "checks") {
      setChecksTabOpen(true);
      return;
    }
    setChecksTabOpen(false);
    if (tabOnPage) useGuideRunStore.getState().showPageDetailTab(guideKey, next);
    else setTab(next);
    onTabChange?.(next);
  };
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- restores the page's scrollTop before paint once the tab's content is shown
  useLayoutEffect(() => {
    if (pageScrollRef.current !== null) {
      pageScrollRef.current.scrollTop = pageScrollByTab.current[tab] ?? 0;
    }
  }, [tab]);
  const [wide, setWide] = useState(true);
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- follows the pane's width, which only layout knows
  useLayoutEffect(() => {
    if (rootNode === null) return;
    const measure = () => setWide(rootNode.clientWidth >= CARD_BESIDE_MIN_WIDTH_PX);
    measure();
    return observeResize(rootNode, measure);
  }, [rootNode]);
  const [commentFilter, setCommentFilter] = useLocalStorage(
    COMMENT_FILTER_STORAGE_KEY,
    DEFAULT_COMMENT_FILTER,
    CommentFilterSchema,
  );
  const [activityOrder, setActivityOrder] = useState<"oldest" | "newest">("oldest");
  const [openCommentsRequest, setOpenCommentsRequest] = useState(0);
  const [codeCommitScope, setCodeCommitScope] = useState<{
    readonly pullRequestKey: string;
    readonly oid: string | null;
  }>(() => ({ pullRequestKey, oid: null }));
  const selectedCodeCommitOid =
    codeCommitScope.pullRequestKey === pullRequestKey ? codeCommitScope.oid : null;
  const selectCodeCommit = (oid: string | null) => {
    setCodeCommitScope({ pullRequestKey, oid });
  };
  const openCommit = (oid: string) => {
    selectCodeCommit(oid);
    selectTab("code");
  };
  const [codeRevealRequest, setCodeRevealRequest] = useState<{
    readonly path: string;
    readonly nonce: number;
  } | null>(null);
  const openFileInCode = (path: string) => {
    selectCodeCommit(null);
    setCodeRevealRequest((previous) => ({ path, nonce: (previous?.nonce ?? 0) + 1 }));
    void loadCodeTab();
    selectTab("code");
  };
  const tabScopeKey = `${environmentId}:${pullRequestKey}`;
  const [tabMountState, setTabMountState] = useState(() => ({
    key: tabScopeKey,
    tabs: new Set<DetailTab>([tab]),
  }));
  // Hidden Code tabs must not fetch later pull requests' diffs.
  const mountedTabs =
    tabMountState.key === tabScopeKey ? tabMountState.tabs : new Set<DetailTab>([tab]);
  if (tabMountState.key !== tabScopeKey) {
    setTabMountState({ key: tabScopeKey, tabs: new Set([tab]) });
  } else if (!tabMountState.tabs.has(tab)) {
    setTabMountState({ key: tabScopeKey, tabs: new Set(tabMountState.tabs).add(tab) });
  }
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const setLastSelectedMergeMethod = useUiStateStore((state) => state.setPullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    reference.projectId,
  );
  const projectDefaultMergeMethod = resolveProjectDefaultMergeMethod();
  const [mergeMethodSelection, setMergeMethodSelection] = useState<{
    readonly pullRequestKey: string;
    readonly method: PullRequestMergeMethod;
  } | null>(null);
  const setMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethodSelection({ pullRequestKey, method });
  };
  const [handoff, setHandoff] = useState<string | null>(null);
  const turnRefresh = usePullRequestTurnRefresh(environmentId);
  const handoffSummary = detail ?? sharedSummary;
  const terminology = sourceControlClients.get(
    handoffSummary?.provider ?? listEntry?.provider ?? repositoryIdentity?.provider,
  ).changeRequest;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { copyToClipboard: copyReference } = useCopyToClipboard<string>({
    target: `${terminology.singular} reference`,
    onCopy: (label) => toastManager.add({ type: "success", title: `${label} copied` }),
    onError: (error, label) =>
      toastManager.add({
        type: "error",
        title: `Failed to copy ${label}`,
        description: error.message,
      }),
  });
  const copyFromShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!shortcutsEnabled || event.defaultPrevented || isCommandPaletteOpen()) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (command !== "pullRequest.copyNumber") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) copyReference(`#${reference.number}`, `${terminology.shortLabel} number`);
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window keydown capture listener for the copy-number shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => copyFromShortcut(event);
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  const autoMergeKey = `${pullRequestKey}:${detail?.autoMergeMethod ?? ""}`;
  const [seenAutoMergeKey, setSeenAutoMergeKey] = useState<string | null>(null);
  if (seenAutoMergeKey !== autoMergeKey) {
    setSeenAutoMergeKey(autoMergeKey);
    if (detail?.autoMergeMethod !== undefined) setMergeMethod(detail.autoMergeMethod);
  }
  const repositoryUrl =
    detail === null
      ? null
      : (sourceControlClients.parseChangeRequestUrl(detail.url)?.link.repositoryUrl ?? null);
  const hostClient = sourceControlClients.get(detail?.provider);
  const openOnHostText = openOnHostLabel(hostClient);
  const markdownContext = pullRequestMarkdownContext(detail, threadRef);
  const authorProfileUrl =
    detail?.author && repositoryUrl !== null
      ? hostClient.authorProfileUrl(detail.author.login, repositoryUrl)
      : null;
  const checkoutCommand = handoffSummary
    ? pullRequestCheckoutCommand(
        handoffSummary.provider,
        handoffSummary.number,
        handoffSummary.headBranch,
        detail?.headRepositoryNameWithOwner,
        sourceControlClients.parseChangeRequestUrl(handoffSummary.url)?.link.repositoryUrl ?? null,
      )
    : loadingCheckoutCommand;
  const branchRefsQuery = useEnvironmentQuery(
    detail === null
      ? null
      : vcsEnvironment.listRefs({
          environmentId,
          input: {
            cwd: detail.workspaceRoot,
            includeMatchingRemoteRefs: true,
            limit: 2,
          },
        }),
  );
  const isStackedPullRequest =
    detail !== null &&
    isStackedPullRequestBase(detail.baseBranch, branchRefsQuery.data?.refs ?? []);
  const stackReference = pullRequestStackReference(detail, reference, supportsThreadPullRequests);
  const nativeStackQuery = usePullRequestStack(environmentId, stackReference);
  const nativeStack = nativeStackQuery.data;
  const supportsStackActions =
    supportsThreadPullRequests &&
    detail?.capabilities.stacks === true &&
    detail.capabilities.stackActions === true;
  const canMergeSinglePullRequest = allowsSinglePullRequestMerge({
    supportsStackActions,
    hasStack: nativeStack !== null,
    stackPending: !nativeStackQuery.isFresh,
    stackError: nativeStackQuery.error,
  });
  const stackOwnsMerge = supportsStackActions && nativeStack !== null;
  const mergeBlockedReason = canMergeSinglePullRequest
    ? null
    : nativeStackQuery.error
      ? "Couldn't check stack membership"
      : "Checking stack membership…";
  const activityPending = activityQuery.isPending && activity === null;
  const activityError = activity === null ? activityQuery.error : null;
  const refreshDetail = () => {
    detailQuery.refresh();
    activityQuery.refresh();
    nativeStackQuery.refresh();
  };
  const [refreshToken, setRefreshToken] = useState(0);
  const [activityRevision, setActivityRevision] = useState<{
    readonly key: string;
    readonly updatedAt: string;
  } | null>(null);
  const [activityRevalidations, setActivityRevalidations] = useState(0);
  const coreUpdatedAt = coreDetail?.updatedAt ?? null;
  if (
    coreUpdatedAt !== null &&
    (activityRevision?.key !== tabScopeKey || activityRevision.updatedAt !== coreUpdatedAt)
  ) {
    const next = { key: tabScopeKey, updatedAt: coreUpdatedAt };
    if (!shouldRefreshPullRequestActivity(activityRevision, next)) {
      setActivityRevision(next);
    } else if (!activityQuery.isPending) {
      // Interrupting a mutation's activity refresh can leave SWR displaying stale data.
      setActivityRevision(next);
      setActivityRevalidations((count) => count + 1);
      setRefreshToken((token) => token + 1);
    }
  }
  const revalidateActivity = useEffectEvent(() => activityQuery.refresh());
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- refreshes the activity query after commit when render counts a new detail revision
  useEffect(() => {
    if (activityRevalidations > 0) revalidateActivity();
  }, [activityRevalidations]);
  useLiveRefresh(
    () => {
      detailQuery.refresh();
    },
    { key: `pull-request:${environmentId}:${pullRequestKey}` },
  );
  const invalidate = useAtomCommand(pullRequestEnvironment.invalidate, { reportFailure: false });
  const [isInvalidating, setIsInvalidating] = useState(false);
  const refreshing = isInvalidating || detailQuery.isPending;
  const refreshFromHost = async () => {
    setIsInvalidating(true);
    // Atom commands settle without throwing, so reset always runs.
    await invalidate({ environmentId, input: { reference } });
    refreshDetail();
    setRefreshToken((token) => token + 1);
    setIsInvalidating(false);
  };
  const refreshFromHostOnRequest = useEffectEvent(() => void refreshFromHost());
  const appliedForcedToken = useRef(forcedRefreshToken);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- a new forced refresh token invalidates the host cache and refetches
  useEffect(() => {
    if (appliedForcedToken.current === forcedRefreshToken) return;
    appliedForcedToken.current = forcedRefreshToken;
    refreshFromHostOnRequest();
  }, [forcedRefreshToken]);
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, {
    reportFailure: false,
  });
  const postComment = useAtomCommand(pullRequestEnvironment.comment, {
    reportFailure: false,
  });
  const [pendingAction, setPendingAction] = useState<PullRequestAction | null>(null);
  const actionPending = pendingAction !== null;
  const newThread = useNewThreadHandler();
  const { environments } = useEnvironments();
  const pickableEnvironments =
    context === "page"
      ? resolvePickableEnvironments(
          { environmentId, projectId: reference.projectId },
          projects,
          environments.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
            machine: resolveEnvironmentMachineKind(environment.serverConfig),
          })),
        )
      : [];
  const [actingScope, setActingScope] = useState<{
    readonly pullRequestKey: string;
    readonly environmentId: EnvironmentId;
  } | null>(null);
  const chosenEnvironmentId =
    actingScope?.pullRequestKey === pullRequestKey ? actingScope.environmentId : environmentId;
  const acting =
    pickableEnvironments.find((entry) => entry.environmentId === chosenEnvironmentId) ?? null;
  const actingEnvironmentId = acting?.environmentId ?? environmentId;
  const checkoutRoot =
    acting?.workspaceRoot ?? detail?.workspaceRoot ?? project?.workspaceRoot ?? null;
  const canOperateThread = useEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope);
  const prepareThread = usePreparePullRequestThreadAction({
    environmentId: actingEnvironmentId,
    cwd: checkoutRoot,
  });

  const finishAction = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    onActed?.(action, "sent");
    const result = await runAction({
      environmentId,
      input: {
        ...reference,
        action,
        ...(method ? { mergeMethod: method } : {}),
        ...(updateMethod ? { updateMethod } : {}),
        // What this page shows, so nothing newer merges unseen.
        ...((action === "merge" || action === "enable-auto-merge") && detail
          ? {
              ...(detail.headSha ? { expectedHeadSha: detail.headSha } : {}),
              expectedBaseBranch: detail.baseBranch,
            }
          : {}),
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      // Azure DevOps provides no strategy availability; explain policy failures after the attempt.
      const failure = squashAtomCommandFailure(result);
      const hint =
        updateMethod === "rebase"
          ? UPDATE_BRANCH_REBASE_FAILURE_HINT
          : actionFailureHints(terminology.singular)[action];
      toastManager.add({
        type: "error",
        title: actionFailureLabels(terminology.singular)[action],
        description: readableFailure(failure, hint),
      });
      // A refused merge usually means the page is behind the host.
      if (action === "merge" || action === "enable-auto-merge") void refreshFromHost();
      onActed?.(action, "failed");
      return false;
    }
    if (action === "revert") {
      toastManager.add({ type: "success", title: `Revert ${terminology.singular} opened` });
    }
    if (action === "delete-branch") {
      toastManager.add({ type: "success", title: "Branch deleted" });
    }
    if (pullRequestActionNeedsHostRefresh(action)) {
      void refreshFromHost();
    } else {
      // The action command already showed the reply in the detail or re-read it.
      activityQuery.refresh();
      nativeStackQuery.refresh();
    }
    onActed?.(action, "done", result.value);
    return true;
  };

  const perform = async (
    action: PullRequestAction,
    method?: PullRequestMergeMethod,
    updateMethod?: PullRequestUpdateMethod,
  ) => {
    if (!canWriteSourceControl || pendingAction !== null) return false;
    setPendingAction(action);
    return finishAction(action, method, updateMethod);
  };

  const performCommentAction = async (body: string, action: "close" | "reopen") => {
    if (!canWriteSourceControl || pendingAction !== null) return { commentPosted: false };
    setPendingAction(action);
    const commentResult = await postComment({
      environmentId,
      input: { ...reference, body },
    });
    if (commentResult._tag === "Failure") {
      setPendingAction(null);
      toastManager.add({ type: "error", title: "Could not post the comment" });
      return { commentPosted: false };
    }
    const actionSucceeded = await finishAction(action);
    // Refresh the posted comment even if the subsequent state change fails.
    if (!actionSucceeded) refreshDetail();
    return { commentPosted: true };
  };

  type ThreadTask = {
    prompt: string;
    reviewComments?: ReadonlyArray<ReviewCommentContext>;
  };

  const attachTarget = composerDraftTarget ?? null;
  const canPrepareWorktree = prepareThread.isAllowed && canOperateThread;
  const canFixFindings = attachTarget !== null || canPrepareWorktree;
  const handoffLabels = pullRequestHandoffLabels(attachTarget !== null);
  const writeGuide = () => {
    void guideWriter.write();
    if (guideWriter.data?.guide == null) selectTab("guide");
  };

  const openThreadWithTask = async (
    projectRef: ReturnType<typeof scopeProjectRef>,
    task: ThreadTask | null,
    opened?: { draftId: DraftId },
  ): Promise<{ draftId: DraftId } | null> => {
    const session =
      opened ??
      (await newThread(projectRef).then(
        (result) => result,
        () => null,
      ));
    if (session === null) return null;
    if (task === null) return session;
    writeHandoffToComposer(session.draftId, task);
    return session;
  };

  const startAsk = async (
    kind: string,
    task: ThreadTask,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail || handoff !== null) return;
    if (attachTarget !== null) {
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: "Added to the composer",
        description:
          task.prompt.length > 0
            ? "The question is in the composer. Read it over, then send."
            : `The ${terminology.singular} is in the composer. Type your question, then send.`,
      });
      return;
    }
    setHandoff(kind);
    const projectRef = scopeProjectRef(actingEnvironmentId, acting?.projectId ?? detail.projectId);
    const opened = await openThreadWithTask(projectRef, task);
    setHandoff(null);
    if (opened !== null && options?.keepGuide === true) {
      const draft = useComposerDraftStore.getState().getDraftSession(opened.draftId);
      if (draft !== null) {
        useRightPanelStore
          .getState()
          .openPullRequest(scopeThreadRef(draft.environmentId, draft.threadId), {
            environmentId,
            projectId: reference.projectId,
            ...(reference.host === undefined ? {} : { host: reference.host }),
            repository: reference.repository,
            number: reference.number,
            url: detail.url,
            detailTab: "guide",
          });
      }
    }
    if (opened === null) {
      toastManager.add({
        type: "error",
        title: "Could not open a thread",
        description: "Try again from the project, or open a thread first.",
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: "Asked in a thread",
      description:
        task.prompt.length > 0
          ? "The question is in the composer. Read it over, then send."
          : `The ${terminology.singular} is in the composer. Type your question, then send.`,
    });
  };

  const startHandoff = async (
    kind: string,
    task: { prompt: string; reviewComments?: ReadonlyArray<ReviewCommentContext> } | null,
    mode: "worktree" | "local" = "worktree",
  ) => {
    if (!handoffSummary || handoff !== null) return;
    if (attachTarget !== null && task !== null) {
      writeHandoffToComposer(attachTarget, task);
      toastManager.add({
        type: "success",
        title: "Added to the composer",
        description: "The task is in the composer. Read it over, then send.",
      });
      return;
    }
    if (checkoutRoot === null) return;
    if (
      !prepareThread.isAllowed ||
      !readEnvironmentScope(actingEnvironmentId, AuthSourceControlWriteScope)
    ) {
      return;
    }
    if (
      mode === "worktree" &&
      !readEnvironmentScope(actingEnvironmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setHandoff(kind);
    const toastId = toastManager.add({
      type: "loading",
      title: `Preparing the ${terminology.singular} checkout...`,
    });
    const projectRef = scopeProjectRef(
      actingEnvironmentId,
      acting?.projectId ?? handoffSummary.projectId,
    );
    // Checkout setup requires the thread to exist first.
    const opened = await newThread(projectRef).then(
      (session) => session,
      () => null,
    );
    if (opened === null) {
      setHandoff(null);
      toastManager.update(toastId, {
        type: "error",
        title: "Could not open a thread for the checkout",
        description: "Try again from the project, or open a thread first.",
      });
      return;
    }
    const prepared = await prepareThread.run({
      reference: handoffSummary.url,
      mode,
      threadId: opened.threadId,
    });
    if (prepared._tag === "Failure") {
      setHandoff(null);
      toastManager.update(toastId, {
        type: "error",
        title: `Could not prepare the ${terminology.singular} checkout`,
        description: checkoutFailureDescription(
          isAtomCommandInterrupted(prepared) ? undefined : squashAtomCommandFailure(prepared),
        ),
      });
      return;
    }
    const pointed = await newThread(projectRef, {
      branch: prepared.value.branch,
      worktreePath: prepared.value.worktreePath,
      envMode: prepared.value.worktreePath === null ? "local" : "worktree",
    }).then(
      (session) => session !== null,
      () => false,
    );
    if (!pointed) {
      setHandoff(null);
      // Sending after failed rebinding would use the previous checkout.
      toastManager.update(toastId, {
        type: "error",
        title: "Checked out, but the thread stayed where it was",
        description: `The checkout is ready on \`${prepared.value.branch}\`. Point a thread at it from the branch picker, then ask again.`,
      });
      return;
    }
    setHandoff(null);
    if (task === null) {
      toastManager.update(
        toastId,
        prepared.value.isOnPullRequestHead
          ? {
              type: "success",
              title: mode === "local" ? "Checked out here" : "Checked out",
              description:
                mode === "local"
                  ? `This repository is on the ${terminology.singular}'s branch, with a thread open on it.`
                  : `The ${terminology.singular} is in its own worktree, with a thread open on it.`,
            }
          : offHeadPullRequestCheckoutToast(terminology),
      );
      return;
    }
    await openThreadWithTask(projectRef, task, opened);
    toastManager.update(
      toastId,
      prepared.value.isOnPullRequestHead
        ? {
            type: "success",
            title: "Checkout ready",
            description: "The task is in the composer. Read it over, then send.",
          }
        : offHeadPullRequestCheckoutToast(terminology),
    );
  };

  const askAboutPullRequest = () => {
    if (!detail) return;
    void startAsk("ask", {
      ...buildAskAboutPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const explainPullRequest = () => {
    if (!detail) return;
    void startAsk("explain", {
      ...buildExplainPullRequestHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
      }),
    });
  };

  const askAboutGuideStop = (stop: PullRequestReviewGuideStop, index: number, question: string) => {
    if (!detail) return;
    void startAsk(
      `guide-stop:${index}`,
      buildAskAboutGuideStopHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        stop: {
          index,
          title: stop.title,
          summary: stop.summary,
          attention: stop.attention?.note ?? null,
          excerpts: stop.excerpts,
        },
        question,
      }),
      { keepGuide: true },
    );
  };

  const addSelectionToAgent = (
    selection: PullRequestAgentSelectionInput,
    options?: { readonly keepGuide?: boolean },
  ) => {
    if (!detail) return;
    void startAsk(
      `selection:${selection.comment.id}`,
      buildAddSelectionToAgentHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        comment: selection.comment,
        request: selection.request,
      }),
      options,
    );
  };

  /**
   * Brings a remark into the composer beside this panel, with the pull request it belongs to,
   * and nothing else: what to ask about it is the reader's to write. A remark on a line travels
   * as its whole conversation, the way fixing one does.
   */
  const addCommentToChat = (subject: PullRequestChatSubject) => {
    if (!detail || attachTarget === null) return;
    const thread =
      subject.kind === "comment"
        ? detail.reviewThreads.find((candidate) =>
            candidate.comments.some((comment) => comment.id === subject.comment.id),
          )
        : undefined;
    const comment = buildPullRequestCommentContext(
      detail,
      thread === undefined ? subject : { kind: "thread", thread },
    );
    if (comment === null) return;
    const store = useComposerDraftStore.getState();
    const reference = buildPullRequestContext({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
    });
    const hasReference = (store.getComposerDraft(attachTarget)?.reviewComments ?? []).some(
      (existing) => existing.pullRequest?.url === detail.url,
    );
    // The active editor may be answering a provider question rather than editing this draft.
    if (!hasReference) store.addReviewComment(attachTarget, reference, { insertAtCaret: false });
    store.addReviewComment(attachTarget, comment, { insertAtCaret: false });
    toastManager.add({ type: "success", title: "Added to the composer" });
  };

  const startCheckout = (mode: "worktree" | "local") => {
    if (!handoffSummary) return;
    void startHandoff(`checkout:${mode}`, null, mode);
  };

  const startFixFinding = (finding: PullRequestFinding) => {
    if (!detail) return;
    void startHandoff(
      pullRequestFindingKey(finding),
      buildFixFindingHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        finding,
      }),
    );
  };

  const startFixFindings = () => {
    if (!detail) return;
    void startHandoff(
      "findings",
      buildFixFindingsHandoff({
        number: detail.number,
        title: detail.title,
        url: detail.url,
        headBranch: detail.headBranch,
        baseBranch: detail.baseBranch,
        state: detail.state,
        isDraft: detail.isDraft,
        reviewThreads: detail.reviewThreads,
        comments: detail.comments,
        checks: checksStale ? [] : detail.checks,
        commentsTruncated: detail.commentsTruncated,
      }),
    );
  };

  const startResolveConflicts = () => {
    if (!handoffSummary) return;
    void startHandoff("conflicts", {
      prompt: buildResolveConflictsPrompt({
        number: handoffSummary.number,
        url: handoffSummary.url,
        headBranch: handoffSummary.headBranch,
        baseBranch: handoffSummary.baseBranch,
      }),
    });
  };

  const selectMergeMethod = (method: PullRequestMergeMethod) => {
    setMergeMethod(method);
    setLastSelectedMergeMethod(method);
  };
  const selectActingEnvironment = (next: EnvironmentId) =>
    setActingScope({ pullRequestKey, environmentId: next });
  const allowedMergeMethods = allowedPullRequestMergeMethods(detail);
  const currentMergeMethod =
    mergeMethodSelection?.pullRequestKey === pullRequestKey ? mergeMethodSelection.method : null;
  const selectedMergeMethod = resolvePullRequestMergeMethod(
    allowedMergeMethods,
    currentMergeMethod,
    projectDefaultMergeMethod,
    lastSelectedMergeMethod,
  );
  const selectedMergeMethodLabel = PULL_REQUEST_MERGE_METHOD_LABELS[selectedMergeMethod];
  const pendingAutoMergeLabel = `Auto-merge (${selectedMergeMethodLabel.toLowerCase()})`;
  const conflicting = isPullRequestConflicting(detail);
  const autoMergeArmed = detail?.state === "open" && detail.autoMergeEnabled === true;
  const armedMergeMethod = detail?.autoMergeMethod;
  const armedAutoMergeLabel = armedMergeMethod
    ? `Auto-merge (${PULL_REQUEST_MERGE_METHOD_LABELS[armedMergeMethod].toLowerCase()})`
    : "Auto-merge";
  const workflowApprovalsRequired =
    detail?.state === "open" ? (detail.workflowApprovalsRequired ?? 0) : 0;
  const freshness = detail === null ? null : resolveBaseFreshness(detail);
  const can = (action: PullRequestAction) =>
    detail?.capabilities.actions.includes(action) === true &&
    detail.viewerPermissions.actions.includes(action);
  const detailChecksState = detail ? pullRequestChecksState(detail.checks) : null;
  const latestChecksState =
    sharedSummary?.checksState === undefined ? detailChecksState : sharedSummary.checksState;
  // List rollups can omit workflows awaiting approval. Only refreshed detail can clear those.
  const checksState =
    latestChecksState !== "failing" &&
    detail?.checks.some((check) => check.status === "action-required")
      ? "pending"
      : latestChecksState;
  const checksStale = checksState !== detailChecksState;
  const primaryAction = detail
    ? resolvePullRequestPrimaryControl({
        state: detail.state,
        isDraft: detail.isDraft,
        mergeability: detail.mergeability,
        checksState,
        autoMergeEnabled: detail.autoMergeEnabled,
        hasMergeMethod: allowedMergeMethods.length > 0,
        canMerge: !stackOwnsMerge && can("merge"),
        canMarkReady: can("ready"),
        canEnableAutoMerge: !stackOwnsMerge && can("enable-auto-merge"),
      })
    : null;
  const readiness =
    detail === null
      ? null
      : pullRequestReadiness({
          detail,
          activityPending,
          checksState,
          checksStale,
          checksSummary: checksStale
            ? checksState === null
              ? "No checks reported"
              : pullRequestChecksStatePresentation(checksState).label
            : summarizePullRequestChecks(detail.checks),
          freshness,
        });
  const showsApproveWorkflows =
    workflowApprovalsRequired > 0 && !checksStale && can("approve-workflows");
  const nextStep =
    detail === null || readiness === null
      ? null
      : pullRequestNextStep({
          state: detail.state,
          isDraft: detail.isDraft,
          conflicting,
          checksStale,
          approvalsRequired: workflowApprovalsRequired,
          checks: detail.checks,
          changesRequested: readiness.reviewOutcome === "changes-requested",
          queued: queueEntry !== null,
          primaryAction,
        });
  const fixLeads = canFixFindings && (nextStep === "failing" || nextStep === "changes-requested");
  // What the main button stands for; the menu offers whatever it displaced.
  const shownPrimary =
    fixLeads ||
    nextStep === "queued" ||
    nextStep === "stale-checks" ||
    (nextStep === "approval-needed" && showsApproveWorkflows)
      ? null
      : nextStep === "conflicts"
        ? "resolve"
        : primaryAction;
  const visibleTabs: ReadonlyArray<PullRequestPageTab<DetailTab>> = [
    { value: "summary", label: "Conversation" },
    ...(isTabAvailable("code")
      ? [
          {
            value: "code" as const,
            label: "Files",
            ...(detail ? { end: detail.changedFiles.toLocaleString() } : {}),
          },
        ]
      : []),
    ...(detail && detail.checks.length > 0
      ? [
          {
            value: "checks" as const,
            label: "Checks",
            ...(checksState ? { end: <PullRequestChecksGlyph state={checksState} /> } : {}),
          },
        ]
      : []),
    ...(isTabAvailable("guide") ? [{ value: "guide" as const, label: "Guide" }] : []),
    ...(queueEntry === null ? [] : [{ value: "queue" as const, label: "Queue" }]),
  ];
  const showsDraftToggle =
    detail?.state === "open" &&
    can(detail.isDraft ? "ready" : "draft") &&
    !(detail.isDraft && shownPrimary === "ready");
  const showsAutoMerge =
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    ((autoMergeArmed && can("disable-auto-merge")) ||
      (!autoMergeArmed &&
        shownPrimary !== "enable-auto-merge" &&
        !detail.isDraft &&
        !conflicting &&
        can("enable-auto-merge") &&
        allowedMergeMethods.length > 0));
  const showsMergeNow =
    canMergeSinglePullRequest &&
    detail?.state === "open" &&
    (shownPrimary === "enable-auto-merge" ||
      shownPrimary === "auto-merge-armed" ||
      (primaryAction === "merge" && shownPrimary !== "merge")) &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 0;
  const showsMergeMethods =
    detail?.state === "open" &&
    can("merge") &&
    !detail.isDraft &&
    !conflicting &&
    allowedMergeMethods.length > 1;
  const statePresentation = detail
    ? resolvePullRequestState({ state: detail.state, isDraft: detail.isDraft })
    : null;
  const showsDeleteBranch = detail !== null && canDeletePullRequestBranch(detail);
  const environmentConnected = environments.some(
    (environment) =>
      environment.environmentId === environmentId && environment.connection.phase === "connected",
  );
  const confirmDeleteBranch = async () => {
    if (detail === null) return;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        `Delete branch ${detail.headBranch}?`,
        `This deletes ${detail.headBranch} from ${detail.headRepositoryNameWithOwner ?? detail.repository}. Local branches and worktrees are not changed.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (confirmed) void perform("delete-branch");
  };
  const checkoutControl =
    context === "page" ? (
      <PullRequestCheckoutMenu
        term={terminology.singular}
        handoff={handoff}
        checkoutRoot={checkoutRoot}
        canPrepareWorktree={canPrepareWorktree}
        canCheckoutHere={prepareThread.isAllowed}
        onCheckout={startCheckout}
        pickableEnvironments={pickableEnvironments}
        actingEnvironmentId={actingEnvironmentId}
        onActingEnvironmentChange={selectActingEnvironment}
      />
    ) : null;

  const resolveConflictsControl = (
    <PullRequestResolveConflictsButton
      handoff={handoff}
      unavailable={attachTarget === null && (checkoutRoot === null || !canPrepareWorktree)}
      onResolve={startResolveConflicts}
    />
  );

  if (detailQuery.isPending && !detail) {
    return (
      <PullRequestDetailGhost
        seed={matchingListEntry}
        summary={sharedSummary}
        checkoutCommand={checkoutCommand}
        onCheckoutError={reportCheckoutCommandError}
        number={reference.number}
        tabs={visibleTabs}
        activeTab={tab}
        {...(onBack ? { onBack } : {})}
        {...(onClose ? { onClose } : {})}
        actions={
          handoffSummary ? (
            <TooltipProvider delay={150} closeDelay={150} timeout={400}>
              {handoffSummary.state === "open" && handoffSummary.mergeability === "conflicting"
                ? resolveConflictsControl
                : null}
              {checkoutControl}
            </TooltipProvider>
          ) : undefined
        }
      />
    );
  }

  const closeControl = onClose ? (
    <Button
      size="icon-xs"
      variant="ghost"
      className="shrink-0 max-phone:size-11"
      aria-label={`Collapse ${terminology.singular} panel`}
      onClick={onClose}
    >
      <PanelRightIcon className="size-3.5" />
    </Button>
  ) : null;

  const stackControls =
    detail === null ? null : nativeStack ? (
      <PullRequestStackMenu
        hostLabel={hostClient.label}
        terminology={terminology}
        stack={nativeStack}
        notice={nativeStackQuery.notice}
        onRetry={nativeStackQuery.error ? nativeStackQuery.refresh : undefined}
        reference={reference}
        environmentId={environmentId}
        onSelect={onSelectPullRequest}
        mergeMethod={selectedMergeMethod}
        stale={!nativeStackQuery.isFresh}
        canMerge={supportsStackActions && can("merge") && allowedMergeMethods.length > 0}
        canRebase={supportsStackActions && detail.viewerPermissions.stackRebase === true}
        onActed={() => {
          refreshDetail();
          onActed?.();
        }}
      />
    ) : supportsStackActions && nativeStackQuery.error ? (
      <Button variant="ghost" size="xs" onClick={nativeStackQuery.refresh}>
        Retry stack lookup
      </Button>
    ) : null;

  const nextStepControl = (inCard: boolean) => {
    if (nextStep === "conflicts") {
      return (
        <PullRequestResolveConflictsButton
          wide={inCard}
          handoff={handoff}
          unavailable={attachTarget === null && (checkoutRoot === null || !canPrepareWorktree)}
          onResolve={startResolveConflicts}
        />
      );
    }
    const size = inCard ? "sm" : "xs";
    const fill = inCard ? "w-full max-phone:h-11" : "max-phone:h-11";
    if (fixLeads) {
      return (
        <Button size={size} className={fill} disabled={handoff !== null} onClick={startFixFindings}>
          <WrenchIcon aria-hidden className="size-3.5" />
          {handoff === "findings"
            ? "Preparing…"
            : attachTarget === null
              ? "Fix in thread"
              : "Fix in this thread"}
        </Button>
      );
    }
    if (nextStep === "approval-needed" && showsApproveWorkflows) {
      return (
        <PullRequestApproveWorkflowsButton
          wide={inCard}
          pullRequestKey={pullRequestKey}
          pendingAction={pendingAction}
          perform={perform}
        />
      );
    }
    if (nextStep === "stale-checks") {
      return (
        <Button size={size} className={fill} onClick={() => void refreshFromHost()}>
          Refresh
        </Button>
      );
    }
    if (nextStep === "queued") {
      return (
        <Button size={size} variant="outline" className={fill} onClick={() => selectTab("queue")}>
          View queue
        </Button>
      );
    }
    if (shownPrimary === null || shownPrimary === "merged" || shownPrimary === "closed") {
      return null;
    }
    return (
      <PullRequestPrimaryAction
        wide={inCard}
        mergeBlockedReason={mergeBlockedReason}
        pullRequestKey={pullRequestKey}
        primaryAction={shownPrimary}
        autoMergeArmed={autoMergeArmed}
        armedAutoMergeLabel={armedAutoMergeLabel}
        pendingAutoMergeLabel={pendingAutoMergeLabel}
        selectedMergeMethod={selectedMergeMethod}
        selectedMergeMethodLabel={selectedMergeMethodLabel}
        statePresentation={statePresentation}
        pendingAction={pendingAction}
        perform={perform}
        resolveConflicts={null}
      />
    );
  };

  const viewItems =
    tab === "summary" ? (
      <MenuGroup>
        <MenuGroupLabel>Show</MenuGroupLabel>
        <MenuCheckboxItem
          checked={commentFilter.bots}
          closeOnClick={false}
          onCheckedChange={(bots) => setCommentFilter((value) => ({ ...value, bots }))}
        >
          Bot comments
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={commentFilter.resolved}
          closeOnClick={false}
          onCheckedChange={(resolved) => setCommentFilter((value) => ({ ...value, resolved }))}
        >
          Resolved or dismissed
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={activityOrder === "newest"}
          onCheckedChange={(newest) => setActivityOrder(newest ? "newest" : "oldest")}
        >
          Newest first
        </MenuCheckboxItem>
      </MenuGroup>
    ) : null;

  const actionsMenu =
    detail === null ? null : (
      <PullRequestActionsMenu
        environmentId={environmentId}
        reference={reference}
        pullRequestKey={pullRequestKey}
        detail={detail}
        terminology={terminology}
        linkThreadRef={
          threadRef ?? (typeof composerDraftTarget === "object" ? composerDraftTarget : null)
        }
        onThreadPickerOpenChange={setThreadPickerOpen}
        refreshing={refreshing}
        refreshFromHost={refreshFromHost}
        handoff={handoff}
        attachesToComposer={attachTarget !== null}
        askAboutPullRequest={askAboutPullRequest}
        explainPullRequest={explainPullRequest}
        canFixFindings={canFixFindings}
        startFixFindings={startFixFindings}
        handoffLabels={handoffLabels}
        canWriteGuide={reviewGuidesEnabled && guideWriter.canWrite}
        guideRunning={guideWriter.running}
        guideWritten={guideWriter.data?.guide != null}
        writeGuide={writeGuide}
        pickableEnvironments={pickableEnvironments}
        actingEnvironmentId={actingEnvironmentId}
        onActingEnvironmentChange={selectActingEnvironment}
        can={can}
        autoMergeArmed={autoMergeArmed}
        showsDraftToggle={showsDraftToggle}
        showsMergeNow={showsMergeNow}
        showsAutoMerge={showsAutoMerge}
        showsMergeMethods={showsMergeMethods}
        allowedMergeMethods={allowedMergeMethods}
        selectedMergeMethod={selectedMergeMethod}
        onSelectMergeMethod={selectMergeMethod}
        showsDeleteBranch={showsDeleteBranch}
        environmentConnected={environmentConnected}
        canWriteSourceControl={canWriteSourceControl}
        onMaintainerEditsSaved={refreshDetail}
        confirmDeleteBranch={confirmDeleteBranch}
        pendingAction={pendingAction}
        perform={perform}
        openOnHostText={openOnHostText}
        copyReference={copyReference}
        checkoutCommand={checkoutCommand}
        viewItems={viewItems}
      />
    );

  const cardRows =
    detail === null || readiness === null ? null : (
      <PullRequestNextStepRows
        environmentId={environmentId}
        reference={reference}
        detail={detail}
        readiness={readiness}
        linkedThread={
          context === "page" ? (
            <PullRequestThreadLinks
              display="row"
              environmentId={environmentId}
              reference={reference}
              url={detail.url}
              threadRef={null}
            />
          ) : null
        }
        checkout={
          context === "page" ? (
            <PullRequestCheckoutMenu
              row
              term={terminology.singular}
              handoff={handoff}
              checkoutRoot={checkoutRoot}
              canPrepareWorktree={canPrepareWorktree}
              canCheckoutHere={prepareThread.isAllowed}
              onCheckout={startCheckout}
              pickableEnvironments={pickableEnvironments}
              actingEnvironmentId={actingEnvironmentId}
              onActingEnvironmentChange={selectActingEnvironment}
            />
          ) : null
        }
        stack={stackControls}
      />
    );

  const nextStepCard = (className: string) =>
    detail === null || readiness === null || nextStep === null ? null : (
      <PullRequestNextStepCard
        environmentId={environmentId}
        reference={reference}
        detail={detail}
        readiness={readiness}
        kind={nextStep}
        approvalsRequired={workflowApprovalsRequired}
        primary={nextStepControl(true)}
        menu={actionsMenu}
        onOpenComments={() => {
          setOpenCommentsRequest((count) => count + 1);
          selectTab("summary");
        }}
        onOpenFiles={() => selectTab("code")}
        rows={wide ? cardRows : null}
        className={className}
      />
    );

  const askFromComment = (text: string) => {
    if (!detail) return;
    const handoffTask = buildAskAboutPullRequestHandoff({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
    });
    void startAsk("ask", { ...handoffTask, prompt: text });
  };

  const column = fills ? "max-w-[68rem]" : "max-w-[66.25rem]";
  const beside = wide && !fills;
  const grid = beside ? "grid-cols-[minmax(0,45rem)_17.5rem] justify-center" : undefined;
  const showsComposer = tab === "summary" || tab === "code";

  return (
    <div
      ref={setRootNode}
      className={cn(
        "@container/pr-page relative flex h-full min-h-0 w-full flex-col max-phone:flex-1",
        PR_PAGE_CLS,
      )}
    >
      {threadPickerOpen && detail ? (
        <PullRequestThreadLinks
          key={`${environmentId}:${detail.url}`}
          display="picker"
          environmentId={environmentId}
          reference={reference}
          url={detail.url}
          threadRef={null}
          onPickerOpenChange={setThreadPickerOpen}
        />
      ) : null}
      <SourceControlAppAccessNotice
        environmentId={environmentId}
        provider={detail?.provider ?? repositoryIdentity?.provider}
        host={reference.host}
        repository={reference.repository}
      />
      {detail ? (
        <TooltipProvider delay={150} closeDelay={150} timeout={400}>
          <PullRequestMarkdownContext value={markdownContext}>
            <div
              ref={pageScrollRef}
              data-pull-request-page-scroll
              className={cn(
                "scrollbar-gutter-both",
                fills ? "shrink-0" : "min-h-0 flex-1 overflow-y-auto",
              )}
            >
              <div
                className={cn(
                  "mx-auto grid w-full content-start items-start gap-x-10 px-6 pt-7 max-phone:px-4 max-phone:pt-3",
                  fills ? "pb-3" : "pb-6",
                  column,
                  grid,
                )}
              >
                <div className="flex min-w-0 flex-col gap-5">
                  <PullRequestPageHeader
                    detail={detail}
                    repositoryUrl={repositoryUrl}
                    authorProfileUrl={authorProfileUrl}
                    onBack={onBack}
                    end={closeControl}
                    title={
                      <PullRequestTitleEditor
                        environmentId={environmentId}
                        reference={reference}
                        pullRequestKey={pullRequestKey}
                        detail={detail}
                        canWriteSourceControl={canWriteSourceControl}
                        onSaved={refreshDetail}
                      />
                    }
                    base={
                      <PullRequestBaseBranch
                        baseBranch={detail.baseBranch}
                        freshness={freshness}
                        stacked={isStackedPullRequest}
                        pending={actionPending}
                        onUpdate={(method) => void perform("update-branch", undefined, method)}
                        iconClassName="size-3"
                      />
                    }
                    head={
                      <PullRequestCopyableCode
                        key={detail.headBranch}
                        value={detail.headBranch}
                        target="branch name"
                        copyLabel={`Copy ${terminology.singular} branch`}
                        copiedLabel="Branch name copied"
                        onError={reportCheckoutCommandError}
                      />
                    }
                  />
                  {!wide && !fills ? nextStepCard("") : null}
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <PullRequestPageTabs
                      tabs={visibleTabs}
                      value={tab}
                      onValueChange={selectTab}
                      onTabIntent={(item) => {
                        if (item === "code") void loadCodeTab();
                      }}
                    />
                    {fills ? (
                      <div className="ms-auto flex min-w-0 items-center gap-2">
                        {nextStep === null || readiness === null ? null : (
                          <span className="min-w-0 max-phone:hidden">
                            <PullRequestNextStepStatus
                              compact
                              kind={nextStep}
                              detail={detail}
                              readiness={readiness}
                              approvalsRequired={workflowApprovalsRequired}
                            />
                          </span>
                        )}
                        {stackControls}
                        {/* A phone keeps these in the card on Conversation, so the diff gets the room. */}
                        <span className="flex items-center gap-2 max-phone:hidden">
                          {nextStepControl(false)}
                          {actionsMenu}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  {mountedTabs.has("summary") ? (
                    <div className={tab === "summary" ? "min-w-0" : "hidden"}>
                      <PullRequestConversation
                        environmentId={environmentId}
                        threadRef={threadRef}
                        reference={reference}
                        detail={detail}
                        activityPending={activityPending}
                        activityError={activityError}
                        filter={commentFilter}
                        order={activityOrder}
                        onShowHidden={() => setCommentFilter({ bots: true, resolved: true })}
                        pendingFinding={handoff}
                        fixFindingLabel={handoffLabels.fixFinding}
                        {...(canFixFindings ? { onFixFinding: startFixFinding } : {})}
                        {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
                        onOpenCommit={detail.capabilities.diff ? openCommit : null}
                        onRefresh={refreshDetail}
                        openCommentsRequest={openCommentsRequest}
                        footer={
                          wide || cardRows === null ? null : (
                            <div className="flex flex-col gap-2.5">
                              <div aria-hidden className={PR_HAIRLINE_CLS} />
                              {cardRows}
                            </div>
                          )
                        }
                      />
                    </div>
                  ) : null}
                  {mountedTabs.has("checks") ? (
                    <div className={tab === "checks" ? "min-w-0" : "hidden"}>
                      <PullRequestChecksTab
                        checks={detail.checks}
                        threadRef={threadRef}
                        stale={checksStale}
                        onRefresh={() => void refreshFromHost()}
                        approve={
                          showsApproveWorkflows && nextStep !== "approval-needed" ? (
                            <PullRequestApproveWorkflowsButton
                              pullRequestKey={pullRequestKey}
                              pendingAction={pendingAction}
                              perform={perform}
                            />
                          ) : null
                        }
                        pendingFinding={handoff}
                        fixLabel={attachTarget === null ? "Fix in thread" : "Fix in this thread"}
                        {...(canFixFindings ? { onFixFinding: startFixFinding } : {})}
                      />
                    </div>
                  ) : null}
                </div>
                {beside ? nextStepCard("sticky top-7") : null}
              </div>
            </div>
            <div
              className={
                fills
                  ? "relative mx-auto min-h-0 w-full max-w-[68rem] flex-1 px-6 max-phone:px-0"
                  : "pointer-events-none invisible absolute inset-x-0 bottom-0 mx-auto h-3/4 max-w-[68rem] px-6 max-phone:px-0"
              }
            >
              <div className="relative h-full min-h-0">
                {mountedTabs.has("queue") ? (
                  <div className={cn("absolute inset-0", queueTabHidden)}>
                    <MergeQueueEntryPanel
                      environmentId={environmentId}
                      projectId={reference.projectId}
                      number={reference.number}
                    />
                  </div>
                ) : null}
                {mountedTabs.has("guide") ? (
                  <div
                    className={cn("absolute inset-0", tab !== "guide" && "invisible")}
                    // Read by the guide run notifier, which stays quiet for a guide on screen.
                    data-guide-shown={tab === "guide" ? guideKey : undefined}
                  >
                    <PullRequestGuideTab
                      environmentId={environmentId}
                      reference={reference}
                      active={tab === "guide"}
                      title={detail.title}
                      workspaceRoot={detail.workspaceRoot}
                      canComment={
                        detail.capabilities.review.inlineComment && detail.viewerPermissions.comment
                      }
                      rangeComments={detail.capabilities.review.rangeComment === true}
                      completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
                      onAskAboutLines={(comment, request) =>
                        addSelectionToAgent({ comment, request }, { keepGuide: true })
                      }
                      onAskAboutStop={askAboutGuideStop}
                      onFinishReview={
                        detail.capabilities.review.verdicts.some((verdict) =>
                          detail.viewerPermissions.verdicts.includes(verdict),
                        )
                          ? () => {
                              selectTab("summary");
                              setOpenReviewRequest((count) => count + 1);
                            }
                          : null
                      }
                      onOpenFile={openFileInCode}
                      onTourShown={onGuideShown}
                    />
                  </div>
                ) : null}
                {mountedTabs.has("code") ? (
                  <div className={cn("absolute inset-0", tab !== "code" && "invisible")}>
                    <Suspense
                      fallback={
                        <DiffPanelLoadingState label={`Loading ${terminology.singular} diff...`} />
                      }
                    >
                      <PullRequestCodeTab
                        onAddToAgentSelection={addSelectionToAgent}
                        environmentId={environmentId}
                        reference={reference}
                        detail={detail}
                        selectedCommitOid={selectedCodeCommitOid}
                        onSelectedCommitChange={selectCodeCommit}
                        pendingFinding={handoff}
                        fixFindingLabel={handoffLabels.fixFinding}
                        {...(canFixFindings ? { onFixFinding: startFixFinding } : {})}
                        {...(attachTarget === null ? {} : { onAddToChat: addCommentToChat })}
                        onRefresh={refreshDetail}
                        refreshToken={refreshToken}
                        backgroundRefreshToken={turnRefresh ?? 0}
                        revealRequest={codeRevealRequest}
                      />
                    </Suspense>
                  </div>
                ) : null}
              </div>
            </div>
            <div
              className={
                showsComposer
                  ? cn(
                      "mx-auto grid w-full shrink-0 gap-x-10 px-6 pb-3 pt-2 max-phone:px-2",
                      column,
                      grid,
                    )
                  : "hidden"
              }
            >
              <div className="min-w-0">
                <PullRequestComposer
                  key={JSON.stringify([
                    environmentId,
                    reference.projectId,
                    reference.host,
                    reference.repository,
                    reference.number,
                  ])}
                  active={showsComposer}
                  environmentId={environmentId}
                  reference={reference}
                  detail={detail}
                  actionPending={actionPending}
                  onCommentAction={performCommentAction}
                  onCommented={refreshDetail}
                  onReviewSubmitted={refreshDetail}
                  openReviewRequest={openReviewRequest}
                  onAsk={askFromComment}
                />
              </div>
            </div>
          </PullRequestMarkdownContext>
        </TooltipProvider>
      ) : (
        <>
          <div className="flex min-h-7 shrink-0 items-center justify-between gap-2 px-4">
            {onBack ? <PullRequestPageBackButton onBack={onBack} /> : <span />}
            {closeControl}
          </div>
          {detailQuery.error ? (
            <div className="relative min-h-0 flex-1">
              <PullRequestsUnavailableState
                {...(isPullRequestNotFound(detailQuery.failure)
                  ? {
                      title: `${capitalizeTerm(terminology.singular)} #${reference.number} not found`,
                      error: `It may be an issue rather than a ${terminology.singular}, or this account can't see it.`,
                    }
                  : { error: detailQuery.error })}
                refreshing={detailQuery.isPending}
                onRetry={refreshDetail}
                {...(unavailableHostUrl
                  ? {
                      host: {
                        url: unavailableHostUrl,
                        openLabel: openOnHostLabel(
                          sourceControlClients.get(repositoryIdentity?.provider),
                        ),
                      },
                    }
                  : {})}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
