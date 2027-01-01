import {
  OrchestrationV2SearchThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import { AgentToolsList, AgentToolsListError, AgentToolsListInput } from "./agentTools.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppRequestError,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
} from "./mcpApps.ts";
import {
  PeerLink,
  PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkRemoveInput,
  PeerLinkRemoveResult,
  PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
  PeerLinkSummary,
} from "./peerLink.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  AuthPendingDevice,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  HoustonAccessDecidePendingDeviceInput,
  HoustonAccessListPendingDevicesInput,
  HoustonAccessPendingDeviceDecision,
  HoustonAccessPendingDeviceError,
} from "./houston/access.ts";
import {
  HoustonProjectRepositoriesInput,
  HoustonProjectRepositoriesResult,
  HoustonProjectRepositoryError,
  HoustonProjectRepositoryIgnoreInput,
  HoustonProjectRepositoryTrackInput,
  HoustonProjectRepositoryUntrackInput,
} from "./houston/projects.ts";
import {
  HoustonProjectFolderSearchInput,
  HoustonProjectFolderSearchResult,
} from "./houston/projectFolderSearch.ts";
import { ClientActivityReportInput } from "./background.ts";
import {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsStageFilesInput,
  VcsUnstageFilesInput,
  VcsDiscardFilesInput,
  VcsAmendCommitInput,
  VcsAmendCommitResult,
  VcsFetchInput,
  VcsFetchResult,
  VcsStatusLocalResult,
  VcsRenameRefInput,
  VcsRenameRefResult,
  VcsDeleteRefInput,
  VcsListWorktreesInput,
  VcsListWorktreesResult,
  VcsPruneWorktreesInput,
  VcsPruneWorktreesResult,
  VcsListStashesInput,
  VcsListStashesResult,
  VcsPushStashInput,
  VcsPushStashResult,
  VcsStashRefInput,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusSubscriptionInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import {
  HoustonDatabaseReclaimError,
  HoustonDatabaseReclaimResult,
} from "./houston/databaseReclaim.ts";
import { PeerLinkPairClientInput, PeerLinkPairClientResult } from "./houston/peerLinkPairing.ts";
import { PeerLinkSearchEvent, PeerLinkSearchInput } from "./houston/peerLinkSearch.ts";
import { TerminalShells } from "./houston/terminalShells.ts";
import {
  HoustonSkillBody,
  HoustonSkillBodyError,
  HoustonSkillBodyInput,
} from "./houston/skillBody.ts";
import {
  HoustonAgentToolsDiscoverNativeInput,
  HoustonAgentToolsDiscoverNativeResult,
  HoustonAgentToolsPluginsInput,
  HoustonAgentToolsPluginsResult,
  HoustonAgentToolsProbeInput,
  HoustonAgentToolsProbeResult,
  HoustonAgentToolsRulesInput,
  HoustonAgentToolsRulesResult,
  HoustonAgentToolsStatusInput,
  HoustonAgentToolsStatusResult,
} from "./houston/agentTools.ts";
import {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalDetailInput,
  HoustonWorkflowApprovalError,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowApprovalResult,
  HoustonWorkflowApprovals,
  HoustonWorkflowApprovalsInput,
  HoustonWorkflowApproveInput,
  HoustonWorkflowDenyInput,
  HoustonWorkflowSetEnabledInput,
  HoustonWorkflowRequestApprovalInput,
  HoustonWorkflowRevokeInput,
} from "./houston/workflows.ts";
import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsAbout,
  WorkflowRunsAboutInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
} from "./workflow.ts";
import { HoustonThreadMemoryInput, HoustonThreadMemorySample } from "./houston/threadMemory.ts";
import { HoustonPreviewBrowserHost } from "./houston/previewBrowserHost.ts";
import {
  HoustonMcpSignInCompleteInput,
  HoustonMcpSignInCompleteResult,
  HoustonMcpSignInError,
  HoustonMcpSignInStartInput,
  HoustonMcpSignInStartResult,
} from "./houston/mcpSignIn.ts";
import {
  HoustonMcpOAuthCompleteSignInInput,
  HoustonMcpOAuthCompleteSignInResult,
  HoustonMcpOAuthError,
  HoustonMcpOAuthSignInInput,
  HoustonMcpOAuthSignInResult,
  HoustonMcpOAuthSignOutInput,
  HoustonMcpOAuthSignOutResult,
  HoustonMcpOAuthStatus,
  HoustonMcpOAuthStatusInput,
} from "./houston/mcpOAuth.ts";
import {
  HoustonReviewAnchorLinesInput,
  HoustonReviewAnchorMapResult,
  HoustonReviewAnchorRangeError,
  HoustonReviewFilesViewedInput,
  HoustonReviewFilesViewedResult,
  HoustonReviewMapAnchorsInput,
  HoustonReviewSetFilesViewedInput,
  ReviewLineAnchor,
} from "./houston/reviewState.ts";
import {
  HoustonWorktreeContents,
  HoustonWorktreeContentsError,
  HoustonWorktreeContentsInput,
} from "./houston/worktreeContents.ts";
import {
  HoustonOpenResumeSessionInput,
  HoustonOpenResumeSessionResult,
  HoustonResumeSessionError,
  HoustonResumeSessionsInput,
  HoustonResumeSessionsResult,
} from "./houston/resumeSessions.ts";
import {
  HoustonTask,
  HoustonTaskArchiveInput,
  HoustonTaskCheckInput,
  HoustonTaskCommentInput,
  HoustonTaskDetail,
  HoustonTaskDomain,
  HoustonTaskDomainSaveInput,
  HoustonTaskError,
  HoustonTaskGetInput,
  HoustonTaskImportInput,
  HoustonTaskImportResult,
  HoustonTaskImportStatus,
  HoustonTaskInitiative,
  HoustonTaskInitiativeArchiveInput,
  HoustonTaskInitiativeSaveInput,
  HoustonTaskInitiativesListInput,
  HoustonTaskFromIssueInput,
  HoustonTaskIssueLinkInput,
  HoustonTaskIssueTaskInput,
  HoustonTaskIssueUnlinkInput,
  HoustonTaskSaveInput,
  HoustonTaskSettings,
  HoustonTaskSettingsGetInput,
  HoustonTaskSettingsSetInput,
  HoustonTaskStreamEvent,
  HoustonTaskSummary,
  HoustonTaskSubscribeInput,
  HoustonTaskHandbackInput,
  HoustonTaskPlanAnswerInput,
  HoustonTaskPlanApproveInput,
  HoustonTaskPlanStartInput,
  HoustonTaskReviewStartInput,
  HoustonTaskRun,
  HoustonTaskRunControlInput,
  HoustonTaskStartInput,
  HoustonTaskStartResult,
} from "./houston/tasks.ts";
import {
  HoustonSlackConfigureInput,
  HoustonSlackConnectInput,
  HoustonSlackEmptyInput,
  HoustonSlackError,
  HoustonSlackImportResult,
  HoustonSlackImportStatus,
  HoustonSlackInfo,
  HoustonSlackRequest,
  HoustonSlackRequestsListInput,
  HoustonSlackStreamEvent,
} from "./houston/slack.ts";
import {
  HoustonDatadogKeyInput,
  HoustonDatadogKeyStatus,
  HoustonObservabilityEmptyInput,
  HoustonObservabilityError,
} from "./houston/observability.ts";
import {
  HoustonMergeQueueEmptyResult,
  HoustonMergeQueueEnqueueInput,
  HoustonMergeQueueEntry,
  HoustonMergeQueueEntryInput,
  HoustonMergeQueueError,
  HoustonMergeQueueHandToThreadInput,
  HoustonMergeQueueHandToThreadResult,
  HoustonMergeQueueMergeHeadInput,
  HoustonMergeQueueMergeHeadResult,
  HoustonMergeQueueMessageResult,
  HoustonMergeQueuePauseInput,
  HoustonMergeQueueProjectInput,
  HoustonMergeQueueSettings,
  HoustonMergeQueueSettingsSetInput,
  HoustonMergeQueueSnapshot,
  HoustonMergeQueueSummary,
  HoustonMergeQueueSummaryInput,
} from "./houston/mergeQueue.ts";
import {
  HoustonInferenceError,
  InferenceDiscoveryInput,
  InferenceDiscoveryResult,
  InferenceImageCheckInput,
  InferenceImageCheckResult,
  InferenceServerRefreshInput,
  InferenceServerRemoveInput,
  InferenceServerSaveInput,
  InferenceServersResult,
  InferenceThreadLastRequest,
  InferenceThreadRequestInput,
  InferenceThreadStop,
  InferenceThreadStopInput,
  InferenceUsageInput,
  InferenceUsageSummary,
} from "./houston/inference.ts";
import {
  HoustonAttentionActResult,
  HoustonAttentionDismissInput,
  HoustonAttentionError,
  HoustonAttentionSnapshot,
  HoustonAttentionSnoozeInput,
  HoustonAttentionSubscribeInput,
} from "./houston/attention.ts";
import {
  HoustonLayoutFocusInput,
  HoustonLayoutThreadAssignInput,
  HoustonLayoutThreadMembership,
  HoustonLayoutThreadMembershipList,
  HoustonLayoutThreadMoveInput,
  HoustonLayoutThreadMoveResult,
  HoustonLayoutThreadReorderInput,
  HoustonLayoutWorkspaceDeleteInput,
  HoustonLayoutWorkspaceDeleteResult,
  HoustonLayoutWorkspaceEmptyInput,
  HoustonLayoutWorkspaceError,
  HoustonLayoutWorkspacePutInput,
  HoustonLayoutWorkspacePutResult,
  HoustonLayoutWorkspaceRecordList,
  HoustonLayoutWorkspaceReorderInput,
  HoustonLayoutWorkspaceStreamEvent,
} from "./houston/layoutWorkspaces.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import {
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId, ProviderInstanceMutation } from "./providerInstance.ts";
import { PullRequestReviewGuideResult } from "./pullRequestReviewGuide.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestChangeBreakdown,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestInvalidateInput,
  PullRequestReportStateInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerCandidatesInput,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  IssueCandidates,
  IssueCommentInput,
  IssueCommentsPage,
  IssueCommentsPageInput,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueListInput,
  IssueListResult,
  IssueOperationError,
  IssueReactionInput,
  IssueRef,
  IssueScopeRef,
  IssueSetStateInput,
  IssueTemplateList,
  IssueTrackerBindProjectInput,
  IssueTrackerConnectInput,
  IssueTrackerConnection,
  IssueTrackerConnectionError,
  IssueImportInput,
  IssueImportResult,
  IssueImportStatus,
  IssueTrackerConnectionList,
  IssueTrackerPropertiesInput,
  IssueTrackerPropertyList,
  IssueUnavailableError,
  IssueUpdateInput,
} from "./issue.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadLaunchError,
} from "./orchestrationV2.ts";
import {
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectCreateFromThreadInput,
  ProjectCreateEntryInput,
  ProjectCreateEntryResult,
  ProjectCreateFromThreadResult,
  ProjectDeleteEntryInput,
  ProjectDeleteEntryResult,
  ProjectEnsureScratchResult,
  ProjectFileMutationError,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectListIgnoredFilesInput,
  ProjectListIgnoredFilesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectRenameEntryInput,
  ProjectRenameEntryResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceEasAccount,
  DeviceEasAccountError,
  DeviceEasAccountInput,
  DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  DeviceSimlockIdentityInput,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ServerPrepareTriageError,
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  OtlpEndpointCheckResult,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerSelfUpdateError,
  ServerNpmRelease,
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import {
  StorageCleanupReport,
  DatabaseStorageStatus,
  ServerSettings,
  ServerSettingsError,
  ClientServerSettingsPatch,
} from "./settings.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import { SecretRequestAnswerInput, SecretRequestError } from "./secretRequest.ts";
import {
  HoustonProjectRequestAnswerInput,
  HoustonProjectRequestError,
} from "./houston/projectRequest.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlAppAccess,
  SourceControlAppAccessInput,
  SourceControlStarredInput,
  SourceControlSignInError,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";

export const WS_METHODS = {
  projectsListEntries: "projects.listEntries",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsCreateEntry: "projects.createEntry",
  projectsRenameEntry: "projects.renameEntry",
  projectsDeleteEntry: "projects.deleteEntry",
  projectsMutate: "projects.mutate",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateNew: "projects.createNew",
  projectsCreateFromThread: "projects.createFromThread",

  shellOpenInEditor: "shell.openInEditor",

  filesystemBrowse: "filesystem.browse",
  filesystemGetMetadata: "filesystem.getMetadata",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",

  providerUploadFeedback: "provider.uploadFeedback",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  vcsPull: "vcs.pull",
  vcsStageFiles: "vcs.stageFiles",
  vcsUnstageFiles: "vcs.unstageFiles",
  vcsDiscardFiles: "vcs.discardFiles",
  vcsAmendCommit: "vcs.amendCommit",
  vcsFetch: "vcs.fetch",
  vcsRenameRef: "vcs.renameRef",
  vcsDeleteRef: "vcs.deleteRef",
  vcsListWorktrees: "vcs.listWorktrees",
  vcsPruneWorktrees: "vcs.pruneWorktrees",
  vcsListStashes: "vcs.listStashes",
  vcsPushStash: "vcs.pushStash",
  vcsPopStash: "vcs.popStash",
  vcsDropStash: "vcs.dropStash",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  reviewGetBranchCommits: "review.getBranchCommits",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",
  houstonReviewFilesViewed: "houston.review.filesViewed",
  houstonWorktreeContents: "houston.worktrees.contents",
  houstonReviewSetFilesViewed: "houston.review.setFilesViewed",
  houstonReviewAnchorLines: "houston.review.anchorLines",
  houstonReviewMapAnchors: "houston.review.mapAnchors",
  houstonResumeSessionsList: "houston.resume.sessions.list",
  houstonResumeSessionOpen: "houston.resume.session.open",
  houstonTasksSubscribe: "houston.tasks.subscribe",
  houstonTasksGet: "houston.tasks.get",
  houstonTasksSave: "houston.tasks.save",
  houstonTasksComment: "houston.tasks.comment",
  houstonTasksCheck: "houston.tasks.check",
  houstonTasksArchive: "houston.tasks.archive",
  houstonTasksInitiativesList: "houston.tasks.initiatives.list",
  houstonTasksInitiativesSave: "houston.tasks.initiatives.save",
  houstonTasksInitiativesArchive: "houston.tasks.initiatives.archive",
  houstonTasksDomainSave: "houston.tasks.domain.save",
  houstonTasksSettingsGet: "houston.tasks.settings.get",
  houstonTasksSettingsSet: "houston.tasks.settings.set",
  houstonDatabaseReclaim: "houston.database.reclaim",
  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAbout: "workflows.about",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",
  houstonWorkflowApprovals: "houston.workflow.approvals",
  houstonWorkflowApprovalDetail: "houston.workflow.approvalDetail",
  houstonWorkflowRequestApproval: "houston.workflow.requestApproval",
  houstonWorkflowApprove: "houston.workflow.approve",
  houstonWorkflowRevoke: "houston.workflow.revoke",
  houstonWorkflowDeny: "houston.workflow.deny",
  houstonWorkflowSetEnabled: "houston.workflow.setEnabled",
  houstonWorkflowApprovalsSubscribe: "houston.workflow.approvalsSubscribe",
  houstonTerminalShells: "houston.terminal.shells",
  houstonSkillBody: "houston.skills.body",
  houstonAgentToolsDiscoverNative: "houston.agentTools.discoverNative",
  houstonAgentToolsRules: "houston.agentTools.rules",
  houstonAgentToolsPlugins: "houston.agentTools.plugins",
  houstonAgentToolsProbe: "houston.agentTools.probe",
  houstonAgentToolsStatus: "houston.agentTools.status",
  houstonThreadMemorySubscribe: "houston.threadMemory.subscribe",
  houstonPreviewBrowserHost: "houston.preview.browserHost",
  houstonMcpSignInStart: "houston.mcpSignIn.start",
  houstonMcpSignInComplete: "houston.mcpSignIn.complete",
  houstonMcpOAuthStatus: "houston.mcpOAuth.status",
  houstonMcpOAuthSignIn: "houston.mcpOAuth.signIn",
  houstonMcpOAuthCompleteSignIn: "houston.mcpOAuth.completeSignIn",
  houstonMcpOAuthSignOut: "houston.mcpOAuth.signOut",
  houstonTasksImportV1Status: "houston.tasks.importV1.status",
  houstonTasksImportV1Run: "houston.tasks.importV1.run",
  houstonTasksStart: "houston.tasks.start",
  houstonTasksRunControl: "houston.tasks.runControl",
  houstonTasksHandback: "houston.tasks.handback",
  houstonTasksPlanStart: "houston.tasks.plan.start",
  houstonTasksPlanAnswer: "houston.tasks.plan.answer",
  houstonTasksPlanApprove: "houston.tasks.plan.approve",
  houstonTasksReviewStart: "houston.tasks.review.start",
  houstonTasksIssueCreate: "houston.tasks.issue.create",
  houstonTasksIssueLink: "houston.tasks.issue.link",
  houstonTasksIssueUnlink: "houston.tasks.issue.unlink",
  houstonTasksIssueTask: "houston.tasks.issue.task",
  houstonAttentionSubscribe: "houston.attention.subscribe",
  houstonAttentionSnooze: "houston.attention.snooze",
  houstonAttentionDismiss: "houston.attention.dismiss",
  houstonLayoutWorkspacesList: "houston.layoutWorkspaces.list",
  houstonLayoutWorkspacesPut: "houston.layoutWorkspaces.put",
  houstonLayoutWorkspacesReorder: "houston.layoutWorkspaces.reorder",
  houstonLayoutWorkspacesReorderThreads: "houston.layoutWorkspaces.reorderThreads",
  houstonLayoutWorkspacesDelete: "houston.layoutWorkspaces.delete",
  houstonLayoutWorkspacesSubscribe: "houston.layoutWorkspaces.subscribe",
  houstonLayoutWorkspacesAssignThread: "houston.layoutWorkspaces.assignThread",
  houstonLayoutWorkspacesMoveThread: "houston.layoutWorkspaces.moveThread",
  houstonLayoutWorkspacesSetFocus: "houston.layoutWorkspaces.setFocus",
  houstonSlackGet: "houston.slack.get",
  houstonSlackConnect: "houston.slack.connect",
  houstonSlackDisconnect: "houston.slack.disconnect",
  houstonSlackConfigure: "houston.slack.configure",
  houstonSlackRequestsList: "houston.slack.requests.list",
  houstonSlackSubscribe: "houston.slack.subscribe",
  houstonSlackImportV1Status: "houston.slack.importV1.status",
  houstonSlackImportV1Run: "houston.slack.importV1.run",
  houstonObservabilitySetDatadogKey: "houston.observability.setDatadogKey",
  houstonObservabilityClearDatadogKey: "houston.observability.clearDatadogKey",
  houstonObservabilityGetDatadogKeyStatus: "houston.observability.getDatadogKeyStatus",
  houstonMergeQueueGet: "houston.mergeQueue.get",
  houstonMergeQueueSubscribe: "houston.mergeQueue.subscribe",
  houstonMergeQueueSubscribeSummary: "houston.mergeQueue.subscribeSummary",
  houstonMergeQueueEnqueue: "houston.mergeQueue.enqueue",
  houstonMergeQueueDequeue: "houston.mergeQueue.dequeue",
  houstonMergeQueueMergeHead: "houston.mergeQueue.mergeHead",
  houstonMergeQueueSettingsSet: "houston.mergeQueue.settings.set",
  houstonMergeQueuePause: "houston.mergeQueue.pause",
  houstonMergeQueueRetry: "houston.mergeQueue.retry",
  houstonMergeQueueHandToThread: "houston.mergeQueue.handToThread",
  houstonMergeQueueRevert: "houston.mergeQueue.revert",
  houstonMergeQueueAcknowledge: "houston.mergeQueue.acknowledge",
  houstonProjectsRepositoriesList: "houston.projects.repositories.list",
  houstonProjectsRepositoriesTrack: "houston.projects.repositories.track",
  houstonProjectsRepositoriesUntrack: "houston.projects.repositories.untrack",
  houstonProjectsRepositoriesIgnore: "houston.projects.repositories.ignore",
  houstonProjectsSearchFolders: "houston.projects.searchFolders",
  houstonInferenceSubscribe: "houston.inference.subscribe",
  houstonInferenceRefresh: "houston.inference.refresh",
  houstonInferenceSave: "houston.inference.save",
  houstonInferenceRemove: "houston.inference.remove",
  houstonInferenceDiscover: "houston.inference.discover",
  houstonInferenceUsage: "houston.inference.usage",
  houstonInferenceThreadRequest: "houston.inference.threadRequest",
  houstonInferenceThreadStop: "houston.inference.threadStop",
  houstonInferenceCheckImages: "houston.inference.checkImages",

  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalClose: "terminal.close",

  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceEasAccount: "device.easAccount",
  deviceSimlockIdentity: "device.simlockIdentity",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetNpmRelease: "server.getNpmRelease",
  serverRefreshProviders: "server.refreshProviders",
  toolsList: "tools.list",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  peerLinksList: "peerLinks.list",
  peerLinksLink: "peerLinks.link",
  peerLinksUnlink: "peerLinks.unlink",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  houstonPeerLinksSearch: "houston.peerLinks.search",
  houstonPeerLinksPairClient: "houston.peerLinks.pairClient",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverPrepareTriage: "server.prepareTriage",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",

  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  secretsAnswerRequest: "secrets.answerRequest",
  houstonProjectRequestAnswer: "houston.projectRequest.answer",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",

  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Issue tracking methods
  issuesList: "issues.list",
  issuesDetail: "issues.detail",
  issuesComments: "issues.comments",
  issuesTemplates: "issues.templates",
  issuesCandidates: "issues.candidates",
  issuesCreate: "issues.create",
  issuesComment: "issues.comment",
  issuesUpdate: "issues.update",
  issuesSetState: "issues.setState",
  issuesReact: "issues.react",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",
  issueTrackersProperties: "houston.issueTrackers.properties",
  issueTrackersImportV1Status: "houston.issueTrackers.importV1.status",
  issueTrackersImportV1Run: "houston.issueTrackers.importV1.run",

  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlStarred: "sourceControl.starred",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  houstonAccessListPendingDevices: "houston.access.listPendingDevices",
  houstonAccessApprovePendingDevice: "houston.access.approvePendingDevice",
  houstonAccessDenyPendingDevice: "houston.access.denyPendingDevice",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    fresh: Schema.optional(Schema.Boolean),
    /** Bypass model caches; explicit rediscovery may open sessions, background refreshes must not. */
    refreshModels: Schema.optional(Schema.Boolean),
    /**
     * A model picker opened: refetch a model manifest older than a few minutes and probe providers
     * only when it changed. The other fields are ignored and the config stream carries the result.
     */
    modelCatalogOnly: Schema.optional(Schema.Boolean),
    /** Read secret references again; unlocking a vault can prompt on the host, so only explicit user refreshes ask. */
    reloadSecrets: Schema.optional(Schema.Boolean),
    /**
     * Reply without snapshots, or with only the requested instance's cwd snapshot. Snapshots then
     * reach the client only through these replies, so another client's scan shows on its next
     * refresh, at most one TTL later.
     */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: add /usage-limits to the replied snapshot. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: a failed cwd scan replies with the machine catalog as a pending snapshot. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsToolsListRpc = Rpc.make(WS_METHODS.toolsList, {
  payload: AgentToolsListInput,
  success: AgentToolsList,
  error: Schema.Union([AgentToolsListError, ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerGetNpmReleaseRpc = Rpc.make(WS_METHODS.serverGetNpmRelease, {
  payload: ServerNpmReleaseInput,
  success: Schema.NullOr(ServerNpmRelease),
  error: Schema.Union([ServerNpmReleaseError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});
const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsHoustonDatabaseReclaimRpc = Rpc.make(WS_METHODS.houstonDatabaseReclaim, {
  payload: Schema.Struct({}),
  success: HoustonDatabaseReclaimResult,
  error: Schema.Union([HoustonDatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAboutRpc = Rpc.make(WS_METHODS.workflowsAbout, {
  payload: WorkflowRunsAboutInput,
  success: WorkflowRunsAbout,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsHoustonWorkflowApprovalsRpc = Rpc.make(WS_METHODS.houstonWorkflowApprovals, {
  payload: HoustonWorkflowApprovalsInput,
  success: HoustonWorkflowApprovals,
  error: EnvironmentAuthorizationError,
});

const WsHoustonWorkflowApprovalDetailRpc = Rpc.make(WS_METHODS.houstonWorkflowApprovalDetail, {
  payload: HoustonWorkflowApprovalDetailInput,
  success: HoustonWorkflowApprovalDetail,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

const WsHoustonWorkflowRequestApprovalRpc = Rpc.make(WS_METHODS.houstonWorkflowRequestApproval, {
  payload: HoustonWorkflowRequestApprovalInput,
  success: HoustonWorkflowApprovalRequested,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

const WsHoustonWorkflowApproveRpc = Rpc.make(WS_METHODS.houstonWorkflowApprove, {
  payload: HoustonWorkflowApproveInput,
  success: HoustonWorkflowApprovalResult,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

const WsHoustonWorkflowRevokeRpc = Rpc.make(WS_METHODS.houstonWorkflowRevoke, {
  payload: HoustonWorkflowRevokeInput,
  success: HoustonWorkflowApprovalResult,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

const WsHoustonWorkflowDenyRpc = Rpc.make(WS_METHODS.houstonWorkflowDeny, {
  payload: HoustonWorkflowDenyInput,
  success: HoustonWorkflowApprovalResult,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

const WsHoustonWorkflowSetEnabledRpc = Rpc.make(WS_METHODS.houstonWorkflowSetEnabled, {
  payload: HoustonWorkflowSetEnabledInput,
  success: HoustonWorkflowApprovalResult,
  error: Schema.Union([HoustonWorkflowApprovalError, EnvironmentAuthorizationError]),
});

/** Where every workflow file stands now, and again whenever a file, an approval or a request changes. */
const WsHoustonWorkflowApprovalsSubscribeRpc = Rpc.make(
  WS_METHODS.houstonWorkflowApprovalsSubscribe,
  {
    payload: HoustonWorkflowApprovalsInput,
    success: HoustonWorkflowApprovals,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsHoustonTerminalShellsRpc = Rpc.make(WS_METHODS.houstonTerminalShells, {
  payload: Schema.Struct({}),
  success: TerminalShells,
  error: EnvironmentAuthorizationError,
});

/** The text of a skill the provider lists, read on the machine the thread runs on. */
const WsHoustonSkillBodyRpc = Rpc.make(WS_METHODS.houstonSkillBody, {
  payload: HoustonSkillBodyInput,
  success: HoustonSkillBody,
  error: Schema.Union([HoustonSkillBodyError, EnvironmentAuthorizationError]),
});

const WsHoustonAgentToolsDiscoverNativeRpc = Rpc.make(WS_METHODS.houstonAgentToolsDiscoverNative, {
  payload: HoustonAgentToolsDiscoverNativeInput,
  success: HoustonAgentToolsDiscoverNativeResult,
  error: EnvironmentAuthorizationError,
});

const WsHoustonAgentToolsRulesRpc = Rpc.make(WS_METHODS.houstonAgentToolsRules, {
  payload: HoustonAgentToolsRulesInput,
  success: HoustonAgentToolsRulesResult,
  error: EnvironmentAuthorizationError,
});

const WsHoustonAgentToolsPluginsRpc = Rpc.make(WS_METHODS.houstonAgentToolsPlugins, {
  payload: HoustonAgentToolsPluginsInput,
  success: HoustonAgentToolsPluginsResult,
  error: EnvironmentAuthorizationError,
});

// A probe spawns the server's command, so it needs the same grant as saving a server.
const WsHoustonAgentToolsProbeRpc = Rpc.make(WS_METHODS.houstonAgentToolsProbe, {
  payload: HoustonAgentToolsProbeInput,
  success: HoustonAgentToolsProbeResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

// Status may probe servers it has no cached result for, so it carries the probe's grant.
const WsHoustonAgentToolsStatusRpc = Rpc.make(WS_METHODS.houstonAgentToolsStatus, {
  payload: HoustonAgentToolsStatusInput,
  success: HoustonAgentToolsStatusResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsHoustonThreadMemorySubscribeRpc = Rpc.make(WS_METHODS.houstonThreadMemorySubscribe, {
  payload: HoustonThreadMemoryInput,
  success: HoustonThreadMemorySample,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsHoustonPreviewBrowserHostRpc = Rpc.make(WS_METHODS.houstonPreviewBrowserHost, {
  payload: Schema.Struct({}),
  success: HoustonPreviewBrowserHost,
  error: EnvironmentAuthorizationError,
});

const WsHoustonMcpSignInStartRpc = Rpc.make(WS_METHODS.houstonMcpSignInStart, {
  payload: HoustonMcpSignInStartInput,
  success: HoustonMcpSignInStartResult,
  error: Schema.Union([HoustonMcpSignInError, EnvironmentAuthorizationError]),
});

const WsHoustonMcpSignInCompleteRpc = Rpc.make(WS_METHODS.houstonMcpSignInComplete, {
  payload: HoustonMcpSignInCompleteInput,
  success: HoustonMcpSignInCompleteResult,
  error: Schema.Union([HoustonMcpSignInError, EnvironmentAuthorizationError]),
});

const WsHoustonMcpOAuthStatusRpc = Rpc.make(WS_METHODS.houstonMcpOAuthStatus, {
  payload: HoustonMcpOAuthStatusInput,
  success: HoustonMcpOAuthStatus,
  error: Schema.Union([HoustonMcpOAuthError, EnvironmentAuthorizationError]),
});

const WsHoustonMcpOAuthSignInRpc = Rpc.make(WS_METHODS.houstonMcpOAuthSignIn, {
  payload: HoustonMcpOAuthSignInInput,
  success: HoustonMcpOAuthSignInResult,
  error: Schema.Union([HoustonMcpOAuthError, EnvironmentAuthorizationError]),
});

const WsHoustonMcpOAuthCompleteSignInRpc = Rpc.make(WS_METHODS.houstonMcpOAuthCompleteSignIn, {
  payload: HoustonMcpOAuthCompleteSignInInput,
  success: HoustonMcpOAuthCompleteSignInResult,
  error: Schema.Union([HoustonMcpOAuthError, EnvironmentAuthorizationError]),
});

const WsHoustonMcpOAuthSignOutRpc = Rpc.make(WS_METHODS.houstonMcpOAuthSignOut, {
  payload: HoustonMcpOAuthSignOutInput,
  success: HoustonMcpOAuthSignOutResult,
  error: Schema.Union([HoustonMcpOAuthError, EnvironmentAuthorizationError]),
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsPeerLinksListRpc = Rpc.make(WS_METHODS.peerLinksList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkSummary) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksLinkRpc = Rpc.make(WS_METHODS.peerLinksLink, {
  payload: PeerLinkCreateInput,
  success: PeerLink,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksUnlinkRpc = Rpc.make(WS_METHODS.peerLinksUnlink, {
  payload: PeerLinkRemoveInput,
  success: PeerLinkRemoveResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksAnswerRequestRpc = Rpc.make(WS_METHODS.peerLinksAnswerRequest, {
  payload: PeerLinkRequestAnswerInput,
  error: Schema.Union([PeerLinkRequestError, EnvironmentAuthorizationError]),
});

const WsHoustonPeerLinksPairClientRpc = Rpc.make(WS_METHODS.houstonPeerLinksPairClient, {
  payload: PeerLinkPairClientInput,
  success: PeerLinkPairClientResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsHoustonPeerLinksSearchRpc = Rpc.make(WS_METHODS.houstonPeerLinksSearch, {
  payload: PeerLinkSearchInput,
  success: PeerLinkSearchEvent,
  stream: true,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ClientServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
  }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: ServerPrepareTriageInput,
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

// GitHub line counts cost 40-60% of the listing read; fetch separately so rows arrive first.
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  // Undefined unless asked for with replyWithSummary, or when the host's reply lacked it.
  success: Schema.UndefinedOr(PullRequestSummary),
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});

// Fetch reviewer candidates only when the menu opens to avoid unused host requests.
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestReviewerCandidatesInput,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const IssueRpcError = Schema.Union([
  IssueUnavailableError,
  IssueOperationError,
  EnvironmentAuthorizationError,
]);

const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssueListInput,
  success: IssueListResult,
  error: IssueRpcError,
});

const WsIssuesDetailRpc = Rpc.make(WS_METHODS.issuesDetail, {
  payload: IssueRef,
  success: IssueDetail,
  error: IssueRpcError,
});

/** Older comments, one page at a time, past the cursor the detail handed over. */
const WsIssuesCommentsRpc = Rpc.make(WS_METHODS.issuesComments, {
  payload: IssueCommentsPageInput,
  success: IssueCommentsPage,
  error: IssueRpcError,
});

const WsIssuesTemplatesRpc = Rpc.make(WS_METHODS.issuesTemplates, {
  payload: IssueScopeRef,
  success: IssueTemplateList,
  error: IssueRpcError,
});

/** Read when a label or assignee picker opens, not with every issue. */
const WsIssuesCandidatesRpc = Rpc.make(WS_METHODS.issuesCandidates, {
  payload: IssueScopeRef,
  success: IssueCandidates,
  error: IssueRpcError,
});

const WsIssuesCreateRpc = Rpc.make(WS_METHODS.issuesCreate, {
  payload: IssueCreateInput,
  success: IssueCreateResult,
  error: IssueRpcError,
});

const WsIssuesCommentRpc = Rpc.make(WS_METHODS.issuesComment, {
  payload: IssueCommentInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesUpdateRpc = Rpc.make(WS_METHODS.issuesUpdate, {
  payload: IssueUpdateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesSetStateRpc = Rpc.make(WS_METHODS.issuesSetState, {
  payload: IssueSetStateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesReactRpc = Rpc.make(WS_METHODS.issuesReact, {
  payload: IssueReactionInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const IssueTrackerRpcError = Schema.Union([
  IssueTrackerConnectionError,
  EnvironmentAuthorizationError,
]);

/** Every standalone tracker this server ships, each with its connection probed afresh. */
const WsIssueTrackersListRpc = Rpc.make(WS_METHODS.issueTrackersList, {
  payload: Schema.Struct({}),
  success: IssueTrackerConnectionList,
  error: IssueTrackerRpcError,
});

/**
 * Verifies the credential against the tracker before storing it; the result is the new status.
 * A null token disconnects, which also unbinds every project that pointed at the tracker.
 */
const WsIssueTrackersConnectRpc = Rpc.make(WS_METHODS.issueTrackersConnect, {
  payload: IssueTrackerConnectInput,
  success: IssueTrackerConnection,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersBindProjectRpc = Rpc.make(WS_METHODS.issueTrackersBindProject, {
  payload: IssueTrackerBindProjectInput,
  success: Schema.Void,
  error: IssueTrackerRpcError,
});

/** The properties a tracker's scope offers, read when a project's binding is edited. */
const WsIssueTrackersPropertiesRpc = Rpc.make(WS_METHODS.issueTrackersProperties, {
  payload: IssueTrackerPropertiesInput,
  success: IssueTrackerPropertyList,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersImportV1StatusRpc = Rpc.make(WS_METHODS.issueTrackersImportV1Status, {
  payload: IssueImportInput,
  success: IssueImportStatus,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersImportV1RunRpc = Rpc.make(WS_METHODS.issueTrackersImportV1Run, {
  payload: IssueImportInput,
  success: IssueImportResult,
  error: IssueTrackerRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Starts a device-flow sign-in the server finishes on its own, so a client can leave meanwhile.
const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Resolves when the sign-in `signInStart` began ends, however long the user takes.
const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInResult,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Ends the sign-in `signInStart` began, so approving the code afterwards signs nothing in.
const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlAppAccessInput,
  success: SourceControlAppAccess,
  error: EnvironmentAuthorizationError,
});

// False when the server's forge account has not starred the repository or the forge cannot say.
const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Returns when the project exists and cloning starts; progress uses the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectListIgnoredFilesInput,
  success: ProjectListIgnoredFilesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateEntryRpc = Rpc.make(WS_METHODS.projectsCreateEntry, {
  payload: ProjectCreateEntryInput,
  success: ProjectCreateEntryResult,
  error: Schema.Union([ProjectFileMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsRenameEntryRpc = Rpc.make(WS_METHODS.projectsRenameEntry, {
  payload: ProjectRenameEntryInput,
  success: ProjectRenameEntryResult,
  error: Schema.Union([ProjectFileMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsDeleteEntryRpc = Rpc.make(WS_METHODS.projectsDeleteEntry, {
  payload: ProjectDeleteEntryInput,
  success: ProjectDeleteEntryResult,
  error: Schema.Union([ProjectFileMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {
  payload: ProjectCreateFromThreadInput,
  success: ProjectCreateFromThreadResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsMcpAppsCallToolRpc = Rpc.make(WS_METHODS.mcpAppsCallTool, {
  payload: McpAppCallToolInput,
  success: McpAppCallToolResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsToolInfoRpc = Rpc.make(WS_METHODS.mcpAppsToolInfo, {
  payload: McpAppToolInfoInput,
  success: McpAppToolInfo,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsUpdateModelContextRpc = Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
  payload: McpAppUpdateModelContextInput,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsReadResourceRpc = Rpc.make(WS_METHODS.mcpAppsReadResource, {
  payload: McpAppReadResourceInput,
  success: McpAppReadResourceResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsStageFilesRpc = Rpc.make(WS_METHODS.vcsStageFiles, {
  payload: VcsStageFilesInput,
  success: VcsStatusLocalResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsUnstageFilesRpc = Rpc.make(WS_METHODS.vcsUnstageFiles, {
  payload: VcsUnstageFilesInput,
  success: VcsStatusLocalResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsDiscardFilesRpc = Rpc.make(WS_METHODS.vcsDiscardFiles, {
  payload: VcsDiscardFilesInput,
  success: VcsStatusLocalResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsAmendCommitRpc = Rpc.make(WS_METHODS.vcsAmendCommit, {
  payload: VcsAmendCommitInput,
  success: VcsAmendCommitResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsFetchRpc = Rpc.make(WS_METHODS.vcsFetch, {
  payload: VcsFetchInput,
  success: VcsFetchResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsRenameRefRpc = Rpc.make(WS_METHODS.vcsRenameRef, {
  payload: VcsRenameRefInput,
  success: VcsRenameRefResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsDeleteRefRpc = Rpc.make(WS_METHODS.vcsDeleteRef, {
  payload: VcsDeleteRefInput,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListWorktreesRpc = Rpc.make(WS_METHODS.vcsListWorktrees, {
  payload: VcsListWorktreesInput,
  success: VcsListWorktreesResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsPruneWorktreesRpc = Rpc.make(WS_METHODS.vcsPruneWorktrees, {
  payload: VcsPruneWorktreesInput,
  success: VcsPruneWorktreesResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsListStashesRpc = Rpc.make(WS_METHODS.vcsListStashes, {
  payload: VcsListStashesInput,
  success: VcsListStashesResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsPushStashRpc = Rpc.make(WS_METHODS.vcsPushStash, {
  payload: VcsPushStashInput,
  success: VcsPushStashResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsPopStashRpc = Rpc.make(WS_METHODS.vcsPopStash, {
  payload: VcsStashRefInput,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsDropStashRpc = Rpc.make(WS_METHODS.vcsDropStash, {
  payload: VcsStashRefInput,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: Schema.Struct({
    ...VcsStatusInput.fields,
    localOnly: Schema.optional(Schema.Boolean),
  }),
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  // Worktrees use the managed folder; required null path preserves compatibility with older servers.
  payload: Schema.Struct({ ...VcsCreateWorktreeInput.fields, path: Schema.Null }),
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsHoustonWorktreeContentsRpc = Rpc.make(WS_METHODS.houstonWorktreeContents, {
  payload: HoustonWorktreeContentsInput,
  success: HoustonWorktreeContents,
  error: Schema.Union([HoustonWorktreeContentsError, EnvironmentAuthorizationError]),
});

const WsHoustonReviewFilesViewedRpc = Rpc.make(WS_METHODS.houstonReviewFilesViewed, {
  payload: HoustonReviewFilesViewedInput,
  success: HoustonReviewFilesViewedResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsHoustonReviewSetFilesViewedRpc = Rpc.make(WS_METHODS.houstonReviewSetFilesViewed, {
  payload: HoustonReviewSetFilesViewedInput,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsHoustonReviewAnchorLinesRpc = Rpc.make(WS_METHODS.houstonReviewAnchorLines, {
  payload: HoustonReviewAnchorLinesInput,
  success: ReviewLineAnchor,
  error: Schema.Union([
    ReviewDiffPreviewError,
    HoustonReviewAnchorRangeError,
    EnvironmentAuthorizationError,
  ]),
});

const WsHoustonReviewMapAnchorsRpc = Rpc.make(WS_METHODS.houstonReviewMapAnchors, {
  payload: HoustonReviewMapAnchorsInput,
  success: HoustonReviewAnchorMapResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsHoustonResumeSessionsListRpc = Rpc.make(WS_METHODS.houstonResumeSessionsList, {
  payload: HoustonResumeSessionsInput,
  success: HoustonResumeSessionsResult,
  error: Schema.Union([HoustonResumeSessionError, EnvironmentAuthorizationError]),
});

const WsHoustonResumeSessionOpenRpc = Rpc.make(WS_METHODS.houstonResumeSessionOpen, {
  payload: HoustonOpenResumeSessionInput,
  success: HoustonOpenResumeSessionResult,
  error: Schema.Union([HoustonResumeSessionError, EnvironmentAuthorizationError]),
});

const HoustonTaskRpcError = Schema.Union([HoustonTaskError, EnvironmentAuthorizationError]);

const WsHoustonTasksSubscribeRpc = Rpc.make(WS_METHODS.houstonTasksSubscribe, {
  payload: HoustonTaskSubscribeInput,
  success: HoustonTaskStreamEvent,
  error: HoustonTaskRpcError,
  stream: true,
});

const HoustonProjectRepositoryRpcError = Schema.Union([
  HoustonProjectRepositoryError,
  EnvironmentAuthorizationError,
]);

const WsHoustonProjectsRepositoriesListRpc = Rpc.make(WS_METHODS.houstonProjectsRepositoriesList, {
  payload: HoustonProjectRepositoriesInput,
  success: HoustonProjectRepositoriesResult,
  error: HoustonProjectRepositoryRpcError,
});

const WsHoustonProjectsRepositoriesTrackRpc = Rpc.make(
  WS_METHODS.houstonProjectsRepositoriesTrack,
  {
    payload: HoustonProjectRepositoryTrackInput,
    success: HoustonProjectRepositoriesResult,
    error: HoustonProjectRepositoryRpcError,
  },
);

const WsHoustonProjectsRepositoriesUntrackRpc = Rpc.make(
  WS_METHODS.houstonProjectsRepositoriesUntrack,
  {
    payload: HoustonProjectRepositoryUntrackInput,
    success: HoustonProjectRepositoriesResult,
    error: HoustonProjectRepositoryRpcError,
  },
);

const WsHoustonProjectsRepositoriesIgnoreRpc = Rpc.make(
  WS_METHODS.houstonProjectsRepositoriesIgnore,
  {
    payload: HoustonProjectRepositoryIgnoreInput,
    success: HoustonProjectRepositoriesResult,
    error: HoustonProjectRepositoryRpcError,
  },
);

const WsHoustonProjectsSearchFoldersRpc = Rpc.make(WS_METHODS.houstonProjectsSearchFolders, {
  payload: HoustonProjectFolderSearchInput,
  success: HoustonProjectFolderSearchResult,
  error: EnvironmentAuthorizationError,
});

const WsHoustonTasksGetRpc = Rpc.make(WS_METHODS.houstonTasksGet, {
  payload: HoustonTaskGetInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksSaveRpc = Rpc.make(WS_METHODS.houstonTasksSave, {
  payload: HoustonTaskSaveInput,
  success: HoustonTask,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksCommentRpc = Rpc.make(WS_METHODS.houstonTasksComment, {
  payload: HoustonTaskCommentInput,
  success: HoustonTask,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksCheckRpc = Rpc.make(WS_METHODS.houstonTasksCheck, {
  payload: HoustonTaskCheckInput,
  success: HoustonTask,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksArchiveRpc = Rpc.make(WS_METHODS.houstonTasksArchive, {
  payload: HoustonTaskArchiveInput,
  success: HoustonTask,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksInitiativesListRpc = Rpc.make(WS_METHODS.houstonTasksInitiativesList, {
  payload: HoustonTaskInitiativesListInput,
  success: Schema.Array(HoustonTaskInitiative),
  error: HoustonTaskRpcError,
});

const WsHoustonTasksInitiativesSaveRpc = Rpc.make(WS_METHODS.houstonTasksInitiativesSave, {
  payload: HoustonTaskInitiativeSaveInput,
  success: HoustonTaskInitiative,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksInitiativesArchiveRpc = Rpc.make(WS_METHODS.houstonTasksInitiativesArchive, {
  payload: HoustonTaskInitiativeArchiveInput,
  success: HoustonTaskInitiative,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksDomainSaveRpc = Rpc.make(WS_METHODS.houstonTasksDomainSave, {
  payload: HoustonTaskDomainSaveInput,
  success: HoustonTaskDomain,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksSettingsGetRpc = Rpc.make(WS_METHODS.houstonTasksSettingsGet, {
  payload: HoustonTaskSettingsGetInput,
  success: HoustonTaskSettings,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksSettingsSetRpc = Rpc.make(WS_METHODS.houstonTasksSettingsSet, {
  payload: HoustonTaskSettingsSetInput,
  success: HoustonTaskSettings,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksImportV1StatusRpc = Rpc.make(WS_METHODS.houstonTasksImportV1Status, {
  payload: HoustonTaskImportInput,
  success: HoustonTaskImportStatus,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksImportV1RunRpc = Rpc.make(WS_METHODS.houstonTasksImportV1Run, {
  payload: HoustonTaskImportInput,
  success: HoustonTaskImportResult,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksStartRpc = Rpc.make(WS_METHODS.houstonTasksStart, {
  payload: HoustonTaskStartInput,
  success: HoustonTaskStartResult,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksRunControlRpc = Rpc.make(WS_METHODS.houstonTasksRunControl, {
  payload: HoustonTaskRunControlInput,
  success: HoustonTaskRun,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksHandbackRpc = Rpc.make(WS_METHODS.houstonTasksHandback, {
  payload: HoustonTaskHandbackInput,
  success: HoustonTaskRun,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksPlanStartRpc = Rpc.make(WS_METHODS.houstonTasksPlanStart, {
  payload: HoustonTaskPlanStartInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksPlanAnswerRpc = Rpc.make(WS_METHODS.houstonTasksPlanAnswer, {
  payload: HoustonTaskPlanAnswerInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksPlanApproveRpc = Rpc.make(WS_METHODS.houstonTasksPlanApprove, {
  payload: HoustonTaskPlanApproveInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksReviewStartRpc = Rpc.make(WS_METHODS.houstonTasksReviewStart, {
  payload: HoustonTaskReviewStartInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksIssueCreateRpc = Rpc.make(WS_METHODS.houstonTasksIssueCreate, {
  payload: HoustonTaskFromIssueInput,
  success: HoustonTask,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksIssueLinkRpc = Rpc.make(WS_METHODS.houstonTasksIssueLink, {
  payload: HoustonTaskIssueLinkInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksIssueUnlinkRpc = Rpc.make(WS_METHODS.houstonTasksIssueUnlink, {
  payload: HoustonTaskIssueUnlinkInput,
  success: HoustonTaskDetail,
  error: HoustonTaskRpcError,
});

const WsHoustonTasksIssueTaskRpc = Rpc.make(WS_METHODS.houstonTasksIssueTask, {
  payload: HoustonTaskIssueTaskInput,
  success: Schema.NullOr(HoustonTaskSummary),
  error: HoustonTaskRpcError,
});

const HoustonAttentionRpcError = Schema.Union([
  HoustonAttentionError,
  EnvironmentAuthorizationError,
]);

const WsHoustonAttentionSubscribeRpc = Rpc.make(WS_METHODS.houstonAttentionSubscribe, {
  payload: HoustonAttentionSubscribeInput,
  success: HoustonAttentionSnapshot,
  error: HoustonAttentionRpcError,
  stream: true,
});

const WsHoustonAttentionSnoozeRpc = Rpc.make(WS_METHODS.houstonAttentionSnooze, {
  payload: HoustonAttentionSnoozeInput,
  success: HoustonAttentionActResult,
  error: HoustonAttentionRpcError,
});

const WsHoustonAttentionDismissRpc = Rpc.make(WS_METHODS.houstonAttentionDismiss, {
  payload: HoustonAttentionDismissInput,
  success: HoustonAttentionActResult,
  error: HoustonAttentionRpcError,
});

const HoustonLayoutWorkspacesRpcError = Schema.Union([
  HoustonLayoutWorkspaceError,
  EnvironmentAuthorizationError,
]);

const WsHoustonLayoutWorkspacesListRpc = Rpc.make(WS_METHODS.houstonLayoutWorkspacesList, {
  payload: HoustonLayoutWorkspaceEmptyInput,
  success: HoustonLayoutWorkspaceRecordList,
  error: HoustonLayoutWorkspacesRpcError,
});

const WsHoustonLayoutWorkspacesPutRpc = Rpc.make(WS_METHODS.houstonLayoutWorkspacesPut, {
  payload: HoustonLayoutWorkspacePutInput,
  success: HoustonLayoutWorkspacePutResult,
  error: HoustonLayoutWorkspacesRpcError,
});

const WsHoustonLayoutWorkspacesReorderRpc = Rpc.make(WS_METHODS.houstonLayoutWorkspacesReorder, {
  payload: HoustonLayoutWorkspaceReorderInput,
  success: HoustonLayoutWorkspaceRecordList,
  error: HoustonLayoutWorkspacesRpcError,
});

const WsHoustonLayoutWorkspacesReorderThreadsRpc = Rpc.make(
  WS_METHODS.houstonLayoutWorkspacesReorderThreads,
  {
    payload: HoustonLayoutThreadReorderInput,
    success: HoustonLayoutThreadMembershipList,
    error: HoustonLayoutWorkspacesRpcError,
  },
);

const WsHoustonLayoutWorkspacesDeleteRpc = Rpc.make(WS_METHODS.houstonLayoutWorkspacesDelete, {
  payload: HoustonLayoutWorkspaceDeleteInput,
  success: HoustonLayoutWorkspaceDeleteResult,
  error: HoustonLayoutWorkspacesRpcError,
});

const WsHoustonLayoutWorkspacesAssignThreadRpc = Rpc.make(
  WS_METHODS.houstonLayoutWorkspacesAssignThread,
  {
    payload: HoustonLayoutThreadAssignInput,
    success: HoustonLayoutThreadMembership,
    error: HoustonLayoutWorkspacesRpcError,
  },
);

const WsHoustonLayoutWorkspacesMoveThreadRpc = Rpc.make(
  WS_METHODS.houstonLayoutWorkspacesMoveThread,
  {
    payload: HoustonLayoutThreadMoveInput,
    success: HoustonLayoutThreadMoveResult,
    error: HoustonLayoutWorkspacesRpcError,
  },
);

const WsHoustonLayoutWorkspacesSetFocusRpc = Rpc.make(WS_METHODS.houstonLayoutWorkspacesSetFocus, {
  payload: HoustonLayoutFocusInput,
  success: HoustonLayoutWorkspaceEmptyInput,
  error: HoustonLayoutWorkspacesRpcError,
});

const WsHoustonLayoutWorkspacesSubscribeRpc = Rpc.make(
  WS_METHODS.houstonLayoutWorkspacesSubscribe,
  {
    payload: HoustonLayoutWorkspaceEmptyInput,
    success: HoustonLayoutWorkspaceStreamEvent,
    error: HoustonLayoutWorkspacesRpcError,
    stream: true,
  },
);

const HoustonSlackRpcError = Schema.Union([HoustonSlackError, EnvironmentAuthorizationError]);

const WsHoustonSlackGetRpc = Rpc.make(WS_METHODS.houstonSlackGet, {
  payload: HoustonSlackEmptyInput,
  success: HoustonSlackInfo,
  error: HoustonSlackRpcError,
});

const WsHoustonSlackConnectRpc = Rpc.make(WS_METHODS.houstonSlackConnect, {
  payload: HoustonSlackConnectInput,
  success: HoustonSlackInfo,
  error: HoustonSlackRpcError,
});

const WsHoustonSlackDisconnectRpc = Rpc.make(WS_METHODS.houstonSlackDisconnect, {
  payload: HoustonSlackEmptyInput,
  success: HoustonSlackInfo,
  error: HoustonSlackRpcError,
});

const WsHoustonSlackConfigureRpc = Rpc.make(WS_METHODS.houstonSlackConfigure, {
  payload: HoustonSlackConfigureInput,
  success: HoustonSlackInfo,
  error: HoustonSlackRpcError,
});

const WsHoustonSlackRequestsListRpc = Rpc.make(WS_METHODS.houstonSlackRequestsList, {
  payload: HoustonSlackRequestsListInput,
  success: Schema.Array(HoustonSlackRequest),
  error: HoustonSlackRpcError,
});

const WsHoustonSlackSubscribeRpc = Rpc.make(WS_METHODS.houstonSlackSubscribe, {
  payload: HoustonSlackEmptyInput,
  success: HoustonSlackStreamEvent,
  error: HoustonSlackRpcError,
  stream: true,
});

const WsHoustonSlackImportV1StatusRpc = Rpc.make(WS_METHODS.houstonSlackImportV1Status, {
  payload: HoustonSlackEmptyInput,
  success: HoustonSlackImportStatus,
  error: HoustonSlackRpcError,
});

const WsHoustonSlackImportV1RunRpc = Rpc.make(WS_METHODS.houstonSlackImportV1Run, {
  payload: HoustonSlackEmptyInput,
  success: HoustonSlackImportResult,
  error: HoustonSlackRpcError,
});

const HoustonObservabilityRpcError = Schema.Union([
  HoustonObservabilityError,
  EnvironmentAuthorizationError,
]);

const WsHoustonObservabilitySetDatadogKeyRpc = Rpc.make(
  WS_METHODS.houstonObservabilitySetDatadogKey,
  {
    payload: HoustonDatadogKeyInput,
    success: HoustonDatadogKeyStatus,
    error: HoustonObservabilityRpcError,
  },
);

const WsHoustonObservabilityClearDatadogKeyRpc = Rpc.make(
  WS_METHODS.houstonObservabilityClearDatadogKey,
  {
    payload: HoustonObservabilityEmptyInput,
    success: HoustonDatadogKeyStatus,
    error: HoustonObservabilityRpcError,
  },
);

const WsHoustonObservabilityGetDatadogKeyStatusRpc = Rpc.make(
  WS_METHODS.houstonObservabilityGetDatadogKeyStatus,
  {
    payload: HoustonObservabilityEmptyInput,
    success: HoustonDatadogKeyStatus,
    error: HoustonObservabilityRpcError,
  },
);

const HoustonMergeQueueRpcError = Schema.Union([
  HoustonMergeQueueError,
  EnvironmentAuthorizationError,
]);

const WsHoustonMergeQueueGetRpc = Rpc.make(WS_METHODS.houstonMergeQueueGet, {
  payload: HoustonMergeQueueProjectInput,
  success: HoustonMergeQueueSnapshot,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueSubscribeRpc = Rpc.make(WS_METHODS.houstonMergeQueueSubscribe, {
  payload: HoustonMergeQueueProjectInput,
  success: HoustonMergeQueueSnapshot,
  error: HoustonMergeQueueRpcError,
  stream: true,
});

const WsHoustonMergeQueueSubscribeSummaryRpc = Rpc.make(
  WS_METHODS.houstonMergeQueueSubscribeSummary,
  {
    payload: HoustonMergeQueueSummaryInput,
    success: HoustonMergeQueueSummary,
    error: HoustonMergeQueueRpcError,
    stream: true,
  },
);

const WsHoustonMergeQueueEnqueueRpc = Rpc.make(WS_METHODS.houstonMergeQueueEnqueue, {
  payload: HoustonMergeQueueEnqueueInput,
  success: HoustonMergeQueueEntry,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueDequeueRpc = Rpc.make(WS_METHODS.houstonMergeQueueDequeue, {
  payload: HoustonMergeQueueEntryInput,
  success: HoustonMergeQueueEmptyResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueMergeHeadRpc = Rpc.make(WS_METHODS.houstonMergeQueueMergeHead, {
  payload: HoustonMergeQueueMergeHeadInput,
  success: HoustonMergeQueueMergeHeadResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueSettingsSetRpc = Rpc.make(WS_METHODS.houstonMergeQueueSettingsSet, {
  payload: HoustonMergeQueueSettingsSetInput,
  success: HoustonMergeQueueSettings,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueuePauseRpc = Rpc.make(WS_METHODS.houstonMergeQueuePause, {
  payload: HoustonMergeQueuePauseInput,
  success: HoustonMergeQueueMessageResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueRetryRpc = Rpc.make(WS_METHODS.houstonMergeQueueRetry, {
  payload: HoustonMergeQueueEntryInput,
  success: HoustonMergeQueueMessageResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueHandToThreadRpc = Rpc.make(WS_METHODS.houstonMergeQueueHandToThread, {
  payload: HoustonMergeQueueHandToThreadInput,
  success: HoustonMergeQueueHandToThreadResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueRevertRpc = Rpc.make(WS_METHODS.houstonMergeQueueRevert, {
  payload: HoustonMergeQueueEntryInput,
  success: HoustonMergeQueueMessageResult,
  error: HoustonMergeQueueRpcError,
});

const WsHoustonMergeQueueAcknowledgeRpc = Rpc.make(WS_METHODS.houstonMergeQueueAcknowledge, {
  payload: HoustonMergeQueueProjectInput,
  success: HoustonMergeQueueEmptyResult,
  error: HoustonMergeQueueRpcError,
});

const HoustonInferenceRpcError = Schema.Union([
  HoustonInferenceError,
  EnvironmentAuthorizationError,
]);

const WsHoustonInferenceSubscribeRpc = Rpc.make(WS_METHODS.houstonInferenceSubscribe, {
  payload: Schema.Struct({}),
  success: InferenceServersResult,
  error: HoustonInferenceRpcError,
  stream: true,
});

const WsHoustonInferenceRefreshRpc = Rpc.make(WS_METHODS.houstonInferenceRefresh, {
  payload: InferenceServerRefreshInput,
  success: InferenceServersResult,
  error: HoustonInferenceRpcError,
});

const WsHoustonInferenceSaveRpc = Rpc.make(WS_METHODS.houstonInferenceSave, {
  payload: InferenceServerSaveInput,
  success: InferenceServersResult,
  error: HoustonInferenceRpcError,
});

const WsHoustonInferenceRemoveRpc = Rpc.make(WS_METHODS.houstonInferenceRemove, {
  payload: InferenceServerRemoveInput,
  success: InferenceServersResult,
  error: HoustonInferenceRpcError,
});

const WsHoustonInferenceDiscoverRpc = Rpc.make(WS_METHODS.houstonInferenceDiscover, {
  payload: InferenceDiscoveryInput,
  success: InferenceDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsHoustonInferenceUsageRpc = Rpc.make(WS_METHODS.houstonInferenceUsage, {
  payload: InferenceUsageInput,
  success: InferenceUsageSummary,
  error: EnvironmentAuthorizationError,
});

const WsHoustonInferenceThreadRequestRpc = Rpc.make(WS_METHODS.houstonInferenceThreadRequest, {
  payload: InferenceThreadRequestInput,
  success: Schema.Struct({ last: Schema.NullOr(InferenceThreadLastRequest) }),
  error: EnvironmentAuthorizationError,
});

const WsHoustonInferenceThreadStopRpc = Rpc.make(WS_METHODS.houstonInferenceThreadStop, {
  payload: InferenceThreadStopInput,
  success: Schema.Struct({ stop: Schema.NullOr(InferenceThreadStop) }),
  error: EnvironmentAuthorizationError,
});

const WsHoustonInferenceCheckImagesRpc = Rpc.make(WS_METHODS.houstonInferenceCheckImages, {
  payload: InferenceImageCheckInput,
  success: InferenceImageCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceEasAccountRpc = Rpc.make(WS_METHODS.deviceEasAccount, {
  payload: DeviceEasAccountInput,
  success: DeviceEasAccount,
  error: Schema.Union([DeviceEasAccountError, EnvironmentAuthorizationError]),
});

const WsDeviceSimlockIdentityRpc = Rpc.make(WS_METHODS.deviceSimlockIdentity, {
  payload: DeviceSimlockIdentityInput,
  success: DeviceSimlockIdentity,
  error: Schema.Union([DeviceSimlockIdentityError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2SearchThreadInput,
  success: OrchestrationV2SearchThreadResult,
  error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2SearchThreadInput,
    success: OrchestrationV2SearchThreadResult,
    error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationV2SearchThreadsInput,
  success: OrchestrationV2SearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SubscribeShellRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
  payload: OrchestrationV2RpcSchemas.subscribeShell.input,
  success: OrchestrationV2RpcSchemas.subscribeShell.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /** Opt-in protects older clients that reject unknown theme event types. */
    environmentThemes: Schema.optional(Schema.Boolean),
    usageLimitSources: Schema.optional(Schema.Boolean),
    /** Advertise client handling before the server offers /usage-limits, or older clients send it as a prompt. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** Omit per-cwd provider snapshots; the client fetches its cwd through `server.refreshProviders`. */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** With on-demand snapshots, also omit machine slash commands and skills a cwd snapshot replaces. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsHoustonProjectRequestAnswerRpc = Rpc.make(WS_METHODS.houstonProjectRequestAnswer, {
  payload: HoustonProjectRequestAnswerInput,
  error: Schema.Union([HoustonProjectRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsHoustonAccessListPendingDevicesRpc = Rpc.make(WS_METHODS.houstonAccessListPendingDevices, {
  payload: HoustonAccessListPendingDevicesInput,
  success: Schema.Array(AuthPendingDevice),
  error: Schema.Union([HoustonAccessPendingDeviceError, EnvironmentAuthorizationError]),
});

const WsHoustonAccessApprovePendingDeviceRpc = Rpc.make(
  WS_METHODS.houstonAccessApprovePendingDevice,
  {
    payload: HoustonAccessDecidePendingDeviceInput,
    success: HoustonAccessPendingDeviceDecision,
    error: Schema.Union([HoustonAccessPendingDeviceError, EnvironmentAuthorizationError]),
  },
);

const WsHoustonAccessDenyPendingDeviceRpc = Rpc.make(WS_METHODS.houstonAccessDenyPendingDevice, {
  payload: HoustonAccessDecidePendingDeviceInput,
  success: HoustonAccessPendingDeviceDecision,
  error: Schema.Union([HoustonAccessPendingDeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "houston/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const WsRpcGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsToolsListRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerUpdateServerRpc,
  WsServerGetNpmReleaseRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerUpdateSettingsRpc,
  WsPeerLinksListRpc,
  WsPeerLinksLinkRpc,
  WsPeerLinksUnlinkRpc,
  WsPeerLinksAnswerRequestRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerCheckOtlpEndpointRpc,
  WsServerPrepareTriageRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerSignalProcessRpc,
  WsScheduledTasksSubscribeRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsSecretsAnswerRequestRpc,
  WsHoustonProjectRequestAnswerRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsServerReportClientActivityRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsIssuesListRpc,
  WsIssuesDetailRpc,
  WsIssuesCommentsRpc,
  WsIssuesTemplatesRpc,
  WsIssuesCandidatesRpc,
  WsIssuesCreateRpc,
  WsIssuesCommentRpc,
  WsIssuesUpdateRpc,
  WsIssuesSetStateRpc,
  WsIssuesReactRpc,
  WsIssueTrackersListRpc,
  WsIssueTrackersConnectRpc,
  WsIssueTrackersBindProjectRpc,
  WsIssueTrackersPropertiesRpc,
  WsIssueTrackersImportV1StatusRpc,
  WsIssueTrackersImportV1RunRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
  WsSourceControlStarredRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsProjectsCreateFromThreadRpc,
  WsProjectsWriteFileRpc,
  WsProjectsCreateEntryRpc,
  WsProjectsRenameEntryRpc,
  WsProjectsDeleteEntryRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsFilesystemGetMetadataRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsMcpAppsCallToolRpc,
  WsMcpAppsToolInfoRpc,
  WsMcpAppsReadResourceRpc,
  WsMcpAppsUpdateModelContextRpc,
  WsProviderUploadFeedbackRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsStageFilesRpc,
  WsVcsUnstageFilesRpc,
  WsVcsDiscardFilesRpc,
  WsVcsAmendCommitRpc,
  WsVcsFetchRpc,
  WsVcsRenameRefRpc,
  WsVcsDeleteRefRpc,
  WsVcsListWorktreesRpc,
  WsVcsPruneWorktreesRpc,
  WsVcsListStashesRpc,
  WsVcsPushStashRpc,
  WsVcsPopStashRpc,
  WsVcsDropStashRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsHoustonWorktreeContentsRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetBranchCommitsRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsHoustonReviewFilesViewedRpc,
  WsHoustonReviewSetFilesViewedRpc,
  WsHoustonReviewAnchorLinesRpc,
  WsHoustonReviewMapAnchorsRpc,
  WsHoustonResumeSessionsListRpc,
  WsHoustonResumeSessionOpenRpc,
  WsHoustonTasksSubscribeRpc,
  WsHoustonTasksGetRpc,
  WsHoustonTasksSaveRpc,
  WsHoustonTasksCommentRpc,
  WsHoustonTasksCheckRpc,
  WsHoustonTasksArchiveRpc,
  WsHoustonTasksInitiativesListRpc,
  WsHoustonTasksInitiativesSaveRpc,
  WsHoustonTasksInitiativesArchiveRpc,
  WsHoustonTasksDomainSaveRpc,
  WsHoustonTasksSettingsGetRpc,
  WsHoustonTasksSettingsSetRpc,
  WsHoustonDatabaseReclaimRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAboutRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsHoustonWorkflowApprovalsRpc,
  WsHoustonWorkflowApprovalDetailRpc,
  WsHoustonWorkflowRequestApprovalRpc,
  WsHoustonWorkflowApproveRpc,
  WsHoustonWorkflowRevokeRpc,
  WsHoustonWorkflowDenyRpc,
  WsHoustonWorkflowSetEnabledRpc,
  WsHoustonWorkflowApprovalsSubscribeRpc,
  WsHoustonTerminalShellsRpc,
  WsHoustonSkillBodyRpc,
  WsHoustonAgentToolsDiscoverNativeRpc,
  WsHoustonAgentToolsRulesRpc,
  WsHoustonAgentToolsPluginsRpc,
  WsHoustonAgentToolsProbeRpc,
  WsHoustonAgentToolsStatusRpc,
  WsHoustonThreadMemorySubscribeRpc,
  WsHoustonPreviewBrowserHostRpc,
  WsHoustonMcpSignInStartRpc,
  WsHoustonMcpSignInCompleteRpc,
  WsHoustonMcpOAuthStatusRpc,
  WsHoustonMcpOAuthSignInRpc,
  WsHoustonMcpOAuthCompleteSignInRpc,
  WsHoustonMcpOAuthSignOutRpc,
  WsHoustonPeerLinksSearchRpc,
  WsHoustonPeerLinksPairClientRpc,
  WsHoustonTasksImportV1StatusRpc,
  WsHoustonTasksImportV1RunRpc,
  WsHoustonTasksStartRpc,
  WsHoustonTasksRunControlRpc,
  WsHoustonTasksHandbackRpc,
  WsHoustonTasksPlanStartRpc,
  WsHoustonTasksPlanAnswerRpc,
  WsHoustonTasksPlanApproveRpc,
  WsHoustonTasksReviewStartRpc,
  WsHoustonTasksIssueCreateRpc,
  WsHoustonTasksIssueLinkRpc,
  WsHoustonTasksIssueUnlinkRpc,
  WsHoustonTasksIssueTaskRpc,
  WsHoustonLayoutWorkspacesListRpc,
  WsHoustonLayoutWorkspacesPutRpc,
  WsHoustonLayoutWorkspacesReorderRpc,
  WsHoustonLayoutWorkspacesReorderThreadsRpc,
  WsHoustonLayoutWorkspacesDeleteRpc,
  WsHoustonLayoutWorkspacesSubscribeRpc,
  WsHoustonAttentionSubscribeRpc,
  WsHoustonAttentionSnoozeRpc,
  WsHoustonAttentionDismissRpc,
  WsHoustonLayoutWorkspacesAssignThreadRpc,
  WsHoustonLayoutWorkspacesMoveThreadRpc,
  WsHoustonLayoutWorkspacesSetFocusRpc,
  WsHoustonSlackGetRpc,
  WsHoustonSlackConnectRpc,
  WsHoustonSlackDisconnectRpc,
  WsHoustonSlackConfigureRpc,
  WsHoustonSlackRequestsListRpc,
  WsHoustonSlackSubscribeRpc,
  WsHoustonSlackImportV1StatusRpc,
  WsHoustonSlackImportV1RunRpc,
  WsHoustonObservabilitySetDatadogKeyRpc,
  WsHoustonObservabilityClearDatadogKeyRpc,
  WsHoustonObservabilityGetDatadogKeyStatusRpc,
  WsHoustonMergeQueueGetRpc,
  WsHoustonMergeQueueSubscribeRpc,
  WsHoustonMergeQueueSubscribeSummaryRpc,
  WsHoustonMergeQueueEnqueueRpc,
  WsHoustonMergeQueueDequeueRpc,
  WsHoustonMergeQueueMergeHeadRpc,
  WsHoustonMergeQueueSettingsSetRpc,
  WsHoustonMergeQueuePauseRpc,
  WsHoustonMergeQueueRetryRpc,
  WsHoustonMergeQueueHandToThreadRpc,
  WsHoustonMergeQueueRevertRpc,
  WsHoustonMergeQueueAcknowledgeRpc,
  WsHoustonProjectsRepositoriesListRpc,
  WsHoustonProjectsRepositoriesTrackRpc,
  WsHoustonProjectsRepositoriesUntrackRpc,
  WsHoustonProjectsRepositoriesIgnoreRpc,
  WsHoustonProjectsSearchFoldersRpc,
  WsHoustonInferenceSubscribeRpc,
  WsHoustonInferenceRefreshRpc,
  WsHoustonInferenceSaveRpc,
  WsHoustonInferenceRemoveRpc,
  WsHoustonInferenceDiscoverRpc,
  WsHoustonInferenceUsageRpc,
  WsHoustonInferenceThreadRequestRpc,
  WsHoustonInferenceThreadStopRpc,
  WsHoustonInferenceCheckImagesRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalObserveRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewAdjustRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsPreviewStopLocalServerRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceEasAccountRpc,
  WsDeviceSimlockIdentityRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsHoustonAccessListPendingDevicesRpc,
  WsHoustonAccessApprovePendingDeviceRpc,
  WsHoustonAccessDenyPendingDeviceRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2ForceStopThreadRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2SubscribePromptSuggestionRpc,
).middleware(RpcScopeAuthorization);
