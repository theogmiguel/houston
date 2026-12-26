import {
  CLIENT_GUARDED_RPC_SCOPES,
  type DeviceListInput,
  clientRpcRequiredScopes,
  authScopeRequiredResponse,
  AssetCreateUrlInput,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  ServerSettingsPatch,
  ProviderInstanceMutation,
  requiredScopesForServerSettingsPatch,
  requiredScopesForProjectMutation,
  ProjectMutation,
  pendingDeviceApprovalMessage,
  type AuthPendingApprovalNotice,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  ORCHESTRATION_V2_WS_METHODS,
  AuthTerminalReadScope,
  type AuthEnvironmentScope,
  EnvironmentAuthorizationError,
  RpcScopeAuthorization,
  WS_METHODS,
  WsRpcGroup,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import type * as RpcGroup from "effect/rpc/RpcGroup";

type WsRpcMethod = RpcGroup.Rpcs<typeof WsRpcGroup>["_tag"];

export const RPC_REQUIRED_SCOPES = {
  ...CLIENT_GUARDED_RPC_SCOPES,
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.launchThread]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: AuthOrchestrationReadScope,
  [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsMutate]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverProbe]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetNpmRelease]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.toolsList]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUpdateProvider]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthStart]: AuthProvidersManageScope,
  [WS_METHODS.providerConsumeResetCredit]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthComplete]: AuthProvidersManageScope,
  [WS_METHODS.chatGptReconnectProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptImportProfile]: AuthProvidersManageScope,
  [WS_METHODS.chatGptHandoffSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthRespond]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthCancel]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthLogout]: AuthProvidersManageScope,
  [WS_METHODS.providerAuthSubscribe]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallStart]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallCancel]: AuthProvidersManageScope,
  [WS_METHODS.providerInstallSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.providerInstallRemove]: AuthProvidersManageScope,
  [WS_METHODS.serverUpdateServer]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpdateServerWithProgress]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCommitDesktopUpdate]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverUpsertKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverRemoveKeybinding]: AuthSettingsWriteScope,
  [WS_METHODS.serverGetStorageCleanupReport]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetDatabaseStorage]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonDatabaseReclaim]: AuthSettingsWriteScope,
  [WS_METHODS.workflowsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsCounts]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsAbout]: AuthOrchestrationReadScope,
  [WS_METHODS.workflowsGetDefinition]: AuthFilesystemReadScope,
  [WS_METHODS.houstonWorkflowApprovals]: AuthFilesystemReadScope,
  [WS_METHODS.houstonWorkflowApprovalDetail]: AuthFilesystemReadScope,
  [WS_METHODS.houstonWorkflowApprovalsSubscribe]: AuthFilesystemReadScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs a workflow file once it is approved: saving or approving one is running code
  // there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.houstonWorkflowRequestApproval]: AuthTerminalOperateScope,
  [WS_METHODS.houstonWorkflowApprove]: AuthTerminalOperateScope,
  [WS_METHODS.houstonWorkflowRevoke]: AuthTerminalOperateScope,
  [WS_METHODS.houstonWorkflowSetEnabled]: AuthTerminalOperateScope,
  [WS_METHODS.houstonWorkflowDeny]: AuthTerminalOperateScope,
  [WS_METHODS.houstonTerminalShells]: AuthOrchestrationReadScope,
  // Reads only files the provider's own skill scan listed, never a path the client names.
  [WS_METHODS.houstonSkillBody]: AuthOrchestrationReadScope,
  // Reads the user's own provider configs and plugin records; never writes them.
  [WS_METHODS.houstonAgentToolsDiscoverNative]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonAgentToolsRules]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonAgentToolsPlugins]: AuthOrchestrationReadScope,
  // A probe spawns the server's command; status may probe, so both take settings-write scope.
  [WS_METHODS.houstonAgentToolsProbe]: AuthSettingsWriteScope,
  [WS_METHODS.houstonAgentToolsStatus]: AuthSettingsWriteScope,
  [WS_METHODS.houstonThreadMemorySubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonPreviewBrowserHost]: AuthOrchestrationReadScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.houstonMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.houstonMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.houstonMcpOAuthStatus]: AuthProvidersManageScope,
  [WS_METHODS.houstonMcpOAuthSignIn]: AuthProvidersManageScope,
  [WS_METHODS.houstonMcpOAuthCompleteSignIn]: AuthProvidersManageScope,
  [WS_METHODS.houstonMcpOAuthSignOut]: AuthProvidersManageScope,
  [WS_METHODS.peerLinksList]: AuthAccessReadScope,
  // Sends the query to the machines this environment links to, so it needs the links' read grant.
  [WS_METHODS.houstonPeerLinksSearch]: AuthAccessReadScope,
  [WS_METHODS.houstonPeerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.serverUpdateSettings]: AuthSettingsWriteScope,
  [WS_METHODS.serverSearchAcpRegistry]: AuthOrchestrationReadScope,
  [WS_METHODS.serverPrepareAcpRegistryAgent]: AuthProvidersManageScope,
  [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: AuthProvidersManageScope,
  [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: AuthProvidersManageScope,
  [WS_METHODS.serverListAcpRegistrySessions]: AuthOrchestrationReadScope,
  [WS_METHODS.serverImportAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverDeleteAcpRegistrySession]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverListAcpRegistryProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSetAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverDisableAcpRegistryProvider]: AuthProvidersManageScope,
  [WS_METHODS.serverLogoutAcpRegistry]: AuthProvidersManageScope,
  [WS_METHODS.serverDiscoverSourceControl]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetTraceDiagnostics]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetProcessDiagnostics]: AuthDiagnosticsReadScope,
  // Thread load balancing reads host load, so it needs thread scope rather than diagnostics scope.
  [WS_METHODS.serverGetHostResources]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProcessResourceHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetResourceTelemetryHistory]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRetryResourceTelemetry]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverGetUsageSummary]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverRefreshUsageRates]: AuthDiagnosticsReadScope,
  [WS_METHODS.serverSignalProcess]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverReportClientActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.scheduledTasksSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.secretsAnswerRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonProjectRequestAnswer]: AuthOrchestrationOperateScope,
  // Delivery logs hold request bodies, so they need the same scope as the URL.
  [WS_METHODS.scheduledTasksListWebhookDeliveries]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksGetWebhookDelivery]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsList]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsListStats]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilterOptions]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRouting]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRoutingIdentity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsStack]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesList]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesComments]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesTemplates]: AuthOrchestrationReadScope,
  [WS_METHODS.issuesCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersList]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  [WS_METHODS.pullRequestsPreview]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChecks]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewGuide]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsThreadComments]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDiffFileContents]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilesViewed]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsChangeBreakdown]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsInvalidate]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReportState]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeRefreshes]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsReviewerCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLabelCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlLookupRepository]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlAppAccess]: AuthOrchestrationReadScope,
  [WS_METHODS.sourceControlStarred]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsListEntries]: AuthFilesystemReadScope,
  [WS_METHODS.houstonProjectsRepositoriesList]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonProjectsRepositoriesTrack]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonProjectsRepositoriesUntrack]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonProjectsRepositoriesIgnore]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonProjectsSearchFolders]: AuthFilesystemReadScope,
  [WS_METHODS.projectsListIgnoredFiles]: AuthFilesystemReadScope,
  [WS_METHODS.projectsReadFile]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchContents]: AuthFilesystemReadScope,
  [WS_METHODS.projectsSearchEntries]: AuthFilesystemReadScope,
  [WS_METHODS.projectsWriteFile]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsCreateEntry]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsRenameEntry]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsDeleteEntry]: AuthFilesystemWriteScope,
  [WS_METHODS.projectsEnsureScratch]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateNew]: AuthOrchestrationOperateScope,
  [WS_METHODS.shellOpenInEditor]: AuthOrchestrationOperateScope,
  [WS_METHODS.filesystemBrowse]: AuthFilesystemReadScope,
  [WS_METHODS.filesystemGetMetadata]: AuthFilesystemReadScope,
  [WS_METHODS.agentSessionsScan]: AuthOrchestrationReadScope,
  [WS_METHODS.agentSessionsImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsCreateUrl]: AuthOrchestrationReadScope,
  [WS_METHODS.assetsPersistChatAttachments]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerUploadFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsCallTool]: AuthOrchestrationOperateScope,
  [WS_METHODS.mcpAppsToolInfo]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsReadResource]: AuthOrchestrationReadScope,
  [WS_METHODS.mcpAppsUpdateModelContext]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeVcsStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeWorktreeSetup]: AuthOrchestrationReadScope,
  [WS_METHODS.worktreeSetupCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeResourceTelemetry]: AuthDiagnosticsReadScope,
  [WS_METHODS.vcsRefreshStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.gitResolvePullRequest]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsListRefs]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsListWorktrees]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsListStashes]: AuthOrchestrationReadScope,
  [WS_METHODS.reviewGetBranchCommits]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffPreview]: AuthFilesystemReadScope,
  [WS_METHODS.reviewGetDiffFileContents]: AuthFilesystemReadScope,
  [WS_METHODS.houstonReviewFilesViewed]: AuthFilesystemReadScope,
  [WS_METHODS.houstonWorktreeContents]: AuthFilesystemReadScope,
  [WS_METHODS.houstonResumeSessionsList]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonResumeSessionOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonReviewMapAnchors]: AuthFilesystemReadScope,
  [WS_METHODS.houstonTasksSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonTasksGet]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonTasksSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksComment]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksCheck]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksArchive]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksInitiativesList]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonTasksInitiativesSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksInitiativesArchive]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksDomainSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksSettingsGet]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonTasksSettingsSet]: AuthSettingsWriteScope,
  [WS_METHODS.houstonTasksImportV1Status]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonTasksImportV1Run]: AuthSettingsWriteScope,
  [WS_METHODS.houstonTasksStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksRunControl]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksHandback]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksPlanStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksPlanAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksPlanApprove]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksReviewStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksIssueCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksIssueLink]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksIssueUnlink]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonTasksIssueTask]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersProperties]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersImportV1Status]: AuthOrchestrationReadScope,
  [WS_METHODS.issueTrackersImportV1Run]: AuthSettingsWriteScope,
  [WS_METHODS.houstonAttentionSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonAttentionSnooze]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonAttentionDismiss]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesList]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonLayoutWorkspacesSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonLayoutWorkspacesPut]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesReorder]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesReorderThreads]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesAssignThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesMoveThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonLayoutWorkspacesSetFocus]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonSlackGet]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonSlackConnect]: AuthSettingsWriteScope,
  [WS_METHODS.houstonSlackDisconnect]: AuthSettingsWriteScope,
  [WS_METHODS.houstonSlackConfigure]: AuthSettingsWriteScope,
  [WS_METHODS.houstonSlackRequestsList]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonSlackSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonSlackImportV1Status]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonSlackImportV1Run]: AuthSettingsWriteScope,
  [WS_METHODS.houstonObservabilitySetDatadogKey]: AuthSettingsWriteScope,
  [WS_METHODS.houstonObservabilityClearDatadogKey]: AuthSettingsWriteScope,
  [WS_METHODS.houstonObservabilityGetDatadogKeyStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonMergeQueueGet]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonMergeQueueSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonMergeQueueSubscribeSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonMergeQueueEnqueue]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueDequeue]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueMergeHead]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueSettingsSet]: AuthSettingsWriteScope,
  // One project's pause; pausing every queue needs AuthSettingsWriteScope (below).
  [WS_METHODS.houstonMergeQueuePause]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueRetry]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueHandToThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueRevert]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonMergeQueueAcknowledge]: AuthOrchestrationOperateScope,
  [WS_METHODS.houstonInferenceSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonInferenceRefresh]: AuthOrchestrationReadScope,
  // Discovery makes the server probe addresses the client names.
  [WS_METHODS.houstonInferenceDiscover]: AuthSettingsWriteScope,
  [WS_METHODS.houstonInferenceSave]: AuthSettingsWriteScope,
  [WS_METHODS.houstonInferenceRemove]: AuthSettingsWriteScope,
  [WS_METHODS.houstonInferenceUsage]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonInferenceThreadRequest]: AuthOrchestrationReadScope,
  [WS_METHODS.houstonInferenceThreadStop]: AuthOrchestrationReadScope,
  // The check spends model work on a configured server and records a verdict.
  [WS_METHODS.houstonInferenceCheckImages]: AuthOrchestrationOperateScope,
  [WS_METHODS.terminalOpen]: AuthTerminalOperateScope,
  [WS_METHODS.terminalAttach]: AuthTerminalOperateScope,
  [WS_METHODS.terminalObserve]: AuthTerminalReadScope,
  [WS_METHODS.terminalWrite]: AuthTerminalOperateScope,
  [WS_METHODS.terminalResize]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClear]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClose]: AuthTerminalOperateScope,
  [WS_METHODS.subscribeTerminalMetadata]: AuthTerminalReadScope,
  [WS_METHODS.previewOpen]: AuthPreviewOperateScope,
  [WS_METHODS.previewResize]: AuthPreviewOperateScope,
  [WS_METHODS.previewAdjust]: AuthPreviewOperateScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.previewList]: AuthOrchestrationReadScope,
  [WS_METHODS.previewClearProfile]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportProfiles]: AuthPreviewOperateScope,
  [WS_METHODS.previewReportStatus]: AuthPreviewOperateScope,
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.subscribePreviewEvents]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeDiscoveredLocalServers]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceConfigure]: AuthSettingsWriteScope,
  [WS_METHODS.deviceTestHost]: AuthSettingsWriteScope,
  [WS_METHODS.deviceEasAccount]: AuthSettingsWriteScope,
  [WS_METHODS.deviceSimlockIdentity]: AuthSettingsWriteScope,
  [WS_METHODS.deviceList]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceShutdown]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.deviceAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeDeviceState]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerLifecycle]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeAuthAccess]: AuthAccessReadScope,
  [WS_METHODS.houstonAccessListPendingDevices]: AuthAccessReadScope,
  [WS_METHODS.houstonAccessApprovePendingDevice]: AuthAccessWriteScope,
  [WS_METHODS.houstonAccessDenyPendingDevice]: AuthAccessWriteScope,
} as const satisfies Readonly<Record<WsRpcMethod, AuthEnvironmentScope>>;

export function requiredScopeForRpcMethod(method: string): AuthEnvironmentScope {
  if (!Object.hasOwn(RPC_REQUIRED_SCOPES, method)) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  const requiredScope = RPC_REQUIRED_SCOPES[method as WsRpcMethod];
  if (requiredScope === undefined) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  return requiredScope;
}

export const rpcAuthorizationError = (requiredScope: AuthEnvironmentScope) =>
  new EnvironmentAuthorizationError({
    message: `The authenticated token is missing required scope: ${requiredScope}.`,
    ...authScopeRequiredResponse(requiredScope),
  });

const SettingsUpdate = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
});
// Middleware receives the payload already decoded, so it is checked against the decoded shape.
const decodeSettingsUpdate = Schema.decodeUnknownSync(Schema.toType(SettingsUpdate));

const requiredScopesForSettingsUpdate = (payload: unknown) => {
  const input = decodeSettingsUpdate(payload);
  const scopes = requiredScopesForServerSettingsPatch(input.patch);
  if (input.providerInstanceMutation === undefined) return scopes;
  return Object.values(input.patch).every((value) => value === undefined)
    ? [AuthProvidersManageScope]
    : [...new Set([...scopes, AuthProvidersManageScope])];
};

const decodeProjectMutation = Schema.decodeUnknownSync(ProjectMutation);
const decodeAssetCreateUrlInput = Schema.decodeUnknownSync(AssetCreateUrlInput);

const requiredScopesForRpcCall = (
  method: string,
  payload: unknown,
): ReadonlyArray<AuthEnvironmentScope> => {
  if (method === WS_METHODS.serverRetryResourceTelemetry) {
    return [AuthEnvironmentMaintainScope, AuthDiagnosticsReadScope];
  }
  if (method === WS_METHODS.assetsCreateUrl) {
    const { resource } = decodeAssetCreateUrlInput(payload);
    return [
      resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file"
        ? AuthFilesystemReadScope
        : AuthOrchestrationReadScope,
    ];
  }
  if (method === WS_METHODS.serverUpdateSettings) return requiredScopesForSettingsUpdate(payload);
  if (method === WS_METHODS.houstonMergeQueuePause) {
    const projectId = (payload as { readonly projectId?: unknown } | null)?.projectId;
    return [projectId === undefined ? AuthSettingsWriteScope : AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.projectsMutate) {
    return requiredScopesForProjectMutation(decodeProjectMutation(payload));
  }
  const guarded = clientRpcRequiredScopes(method, payload);
  if (guarded.length > 0) return guarded;
  return [requiredScopeForRpcMethod(method)];
};

/**
 * `onAuthorized` runs once after an authorized request succeeds; for a stream
 * RPC, that is when the stream completes. Every RPC passes through here, so it
 * is the one place to observe requests without wrapping each handler.
 */
export const layer = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  onAuthorized?: (method: string, payload: unknown) => Effect.Effect<void>,
  pendingApproval?: AuthPendingApprovalNotice,
) =>
  Layer.succeed(RpcScopeAuthorization)((effect, { rpc, payload }) => {
    if (pendingApproval !== undefined) {
      return Effect.fail(
        new EnvironmentAuthorizationError({
          message: pendingDeviceApprovalMessage(pendingApproval),
          requiredScope: AuthAccessReadScope,
        }),
      );
    }
    const requiredScopes = requiredScopesForRpcCall(rpc._tag, payload);
    const requiredScope = requiredScopes.find((scope) => !scopes.includes(scope));
    if (requiredScope !== undefined) return Effect.fail(rpcAuthorizationError(requiredScope));
    return onAuthorized === undefined
      ? effect
      : Effect.tap(effect, () => onAuthorized(rpc._tag, payload));
  });

/** Retrying can install or restart tools even though ordinary listing is readable. */
export const requiredScopeForDeviceList = (input: DeviceListInput): AuthEnvironmentScope =>
  input.retryHostId || input.updateTool
    ? AuthOrchestrationOperateScope
    : AuthOrchestrationReadScope;
