import * as ProviderEventLoggers from "@houston-app/provider-core/server/ProviderEventLoggers";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestWatchReactor from "./orchestration-v2/PullRequestWatchReactor.ts";
import * as DelegatedTaskQuestionReactor from "./orchestration-v2/DelegatedTaskQuestionReactor.ts";
import { claudeConnectorCatalogLayer } from "./houston/claudeConnectors.ts";
import * as RunOutputReactor from "./houston/runOutputReactor.ts";
// Effect wraps this raw Node HTTP server after its startup and write-error guards attach.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi, type RepositoryIdentity } from "@houston-app/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "./background/HostPowerMonitor.ts";
import * as KeepAwake from "./background/KeepAwake.ts";
import * as NonBlockingSpawner from "./houston/nonBlockingSpawner.ts";
import * as ServerConfig from "./config.ts";
import { withUntracedRequests } from "./http.ts";
import * as ServerHttp from "./http.ts";
import {
  guardHttpResponseWriteErrors,
  observeFirstHttpAnswer,
  rejectRequestsUntilServing,
} from "./httpResponseErrorGuard.ts";
import { markServerStartupOnce } from "./startupTrace.ts";
import { fixPath } from "./os-jank.ts";
import * as Ws from "./ws.ts";
import * as AgentScopeLive from "./process/agentScope.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as NodePtyAdapter from "./terminal/NodePtyAdapter.ts";
import * as PullRequestHttp from "./pullRequest/http.ts";
import * as SpeechModelStore from "./speech/SpeechModelStore.ts";
import * as CloudSpeech from "./speech/CloudSpeech.ts";
import * as SpeechService from "./speech/SpeechService.ts";
import { speechHttpApiLayer } from "./speech/http.ts";
import { speechStreamRouteLayer } from "./speech/stream.ts";
import * as PullRequestProviderRegistry from "./pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as IssueService from "./issue/IssueService.ts";
import * as IssueTrackerConnections from "./issue/IssueTrackerConnections.ts";
import * as IssueTrackerBindings from "./persistence/IssueTrackerBindings.ts";
import * as IssueTrackerRegistry from "./issue/IssueTrackerRegistry.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as PullRequestFilesViewed from "./persistence/PullRequestFilesViewed.ts";
import * as PullRequestReviewGuides from "./persistence/PullRequestReviewGuides.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as ResetCreditCoordinator from "./provider/resetCreditCoordinator.ts";
import * as EventNdjsonLogger from "./provider/EventNdjsonLogger.ts";
import * as ProviderLatestVersions from "@houston-app/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@houston-app/provider-core/server/McpProviderSessions";
import * as OpenCodeRuntime from "@houston-app/provider-opencode/server/OpenCodeRuntime";
import * as OpenCodeServerLedger from "@houston-app/provider-opencode/server/OpenCodeServerLedger";
import * as ProviderHostLive from "./provider/ProviderHostLive.ts";
import * as DocumentText from "./provider/DocumentText.ts";
import * as AcpRegistrySupport from "@houston-app/provider-acp-registry/server/AcpRegistrySupport";
import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "./checkpointing/CheckpointStore.ts";
import * as SourceControlBuiltInDrivers from "./sourceControl/builtInDrivers.ts";
import * as SourceControlSignIn from "./sourceControl/SourceControlSignIn.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "./sourceControl/sourceControlDefinitions.ts";
import * as TextGeneration from "./textGeneration/TextGeneration.ts";
import * as SecretResolver from "./secrets/SecretResolver.ts";
import * as ProviderInstanceRegistryHydration from "./provider/ProviderInstanceRegistryHydration.ts";
import * as ProjectSettingsOverrideSweep from "./provider/ProjectSettingsOverrideSweep.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as McpHttpServer from "./mcp/McpHttpServer.ts";
import * as PeerForwarding from "./peer/PeerForwarding.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
import * as PeerLinkRequests from "./peer/PeerLinkRequests.ts";
import * as PeerLinks from "./peer/PeerLinks.ts";
import * as PeerMcpClient from "./peer/PeerMcpClient.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import * as DeviceService from "./device/DeviceService.ts";
import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as PreviewAgentActivity from "./preview/PreviewAgentActivity.ts";
import * as DesktopBrowserChannel from "./preview/DesktopBrowserChannel.ts";
import * as ServerBrowserStream from "./preview/ServerBrowserStream.ts";
import * as PortForwardTunnel from "./houston/portForwarding/PortForwardTunnel.ts";
import * as PreviewBrowser from "./preview/PreviewBrowser.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as GitManager from "./git/GitManager.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as ServerOwnership from "./serverOwnership.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as ManagedLimits from "./policy/managedLimits.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as AssetSigner from "./assets/AssetSigner.ts";
import * as NativeAppIconResolver from "./assets/NativeAppIconResolver.ts";
import * as AntigravityInstallation from "./provider/AntigravityInstallation.ts";
import * as CodexInstallation from "./provider/CodexInstallation.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as ProviderAutoUpdate from "./provider/providerAutoUpdate.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ProviderUpdateGate from "./houston/runStart/ProviderUpdateGate.ts";
import * as ProviderUsageLimitsIngestion from "./provider/ProviderUsageLimitsIngestion.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as HoustonProjectFileLoader from "./project/HoustonProjectFileLoader.ts";
import * as HoustonProjectRepositories from "./houston/projects/ProjectRepositoriesService.ts";
import * as HoustonTaskFolders from "./houston/worktrees/TaskFolders.ts";
import * as HoustonTaskFolderStore from "./houston/worktrees/TaskFolderStore.ts";
import * as HoustonProjectRepositoriesStore from "./houston/projects/ProjectRepositoriesStore.ts";
import * as HoustonProjectRepositoriesSweep from "./houston/projects/ProjectRepositoriesSweep.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as KnownWorkspaces from "./workspace/KnownWorkspaces.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as HoustonReviewState from "./houston/reviewState.ts";
import * as HoustonTaskProjectSweep from "./houston/tasks/ProjectSweep.ts";
import * as HoustonTaskRuns from "./houston/tasks/TaskRuns.ts";
import * as HoustonTaskService from "./houston/tasks/TaskService.ts";
import * as HoustonTaskStore from "./houston/tasks/TaskStore.ts";
import * as HoustonTaskV1Import from "./houston/tasks/V1Import.ts";
import * as HoustonIssueV1Import from "./issue/V1Import.ts";
import * as HoustonSecrets from "./houston/secrets/HoustonSecrets.ts";
import * as LegacyKeychain from "./houston/secrets/LegacyKeychain.ts";
import * as SecretStoreImport from "./houston/secrets/SecretStoreImport.ts";
import * as HoustonTaskIssueWriteback from "./houston/tasks/TaskIssueWriteback.ts";
import * as SlackConnection from "./houston/slack/Connection.ts";
import * as HoustonAttention from "./houston/attention.ts";
import * as HoustonLayoutWorkspaces from "./houston/layoutWorkspaces.ts";
import * as HoustonThreadMembership from "./houston/threadMembership.ts";
import { layerSlack } from "./houston/slack/layer.ts";
import * as SlackRunMessages from "./houston/slack/RunMessages.ts";
import * as HoustonSlackStore from "./houston/slack/Store.ts";
import * as HoustonNativeSessionHistory from "./houston/nativeSessionHistory.ts";
import * as SlackWebApi from "./houston/slack/WebApi.ts";
import { layerMergeQueue } from "./houston/mergeQueue/layer.ts";
import { HoustonMergeQueueService } from "./houston/mergeQueue/Service.ts";
import { MergeQueueLink } from "./houston/workflows/liveMergeQueue.ts";
import { followEndedRequests } from "./houston/workflows/requestNotices.ts";
import * as InferenceDiscovery from "./houston/inference/InferenceDiscovery.ts";
import * as InferenceServerRegistry from "./houston/inference/InferenceServerRegistry.ts";
import * as InferenceAdmission from "./houston/inference/InferenceAdmission.ts";
import * as InferenceImageChecks from "./houston/inference/InferenceImageChecks.ts";
import * as InferenceImageVerdicts from "./houston/inference/InferenceImageVerdicts.ts";
import * as InferenceGateway from "./houston/inference/InferenceGateway.ts";
import * as InferenceGatewayCredentials from "./houston/inference/InferenceGatewayCredentials.ts";
import * as InferenceGatewayAccess from "./houston/inference/InferenceGatewayAccess.ts";
import * as InferenceRequests from "./houston/inference/InferenceRequests.ts";
import * as InferenceRouting from "./houston/inference/InferenceRouting.ts";
import * as InferenceStops from "./houston/inference/InferenceStops.ts";
import * as HoustonMergeQueueStore from "./houston/mergeQueue/Store.ts";
import * as HoustonMergeQueueThreads from "./houston/mergeQueue/Threads.ts";
import * as GitHubRest from "@houston-app/source-control-github/server/GitHubRest";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as PullRequestReadCache from "./pullRequest/PullRequestReadCache.ts";
import * as SourceControlRateLimit from "@houston-app/source-control-core/server/SourceControlRateLimit";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as Observability from "./observability/Observability.ts";
import * as HeapSnapshot from "./observability/HeapSnapshot.ts";
import * as EventLoopMonitor from "./observability/EventLoopMonitor.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import * as AuthHttp from "./auth/http.ts";
import * as ReplayMarkers from "./auth/replayMarkers.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerE2eeIdentity from "./auth/ServerE2eeIdentity.ts";
import * as SecureRandomLayer from "effect/crypto/SecureRandom";
import * as CodexManagedTokenBroker from "./provider/CodexManagedTokenBroker.ts";
import * as WebhookRoute from "./scheduledTasks/webhookRoute.ts";
import * as McpOAuth from "./auth/McpOAuth.ts";
import * as McpOAuthHttp from "./auth/mcpOAuthHttp.ts";
import * as McpOAuthClient from "./houston/mcpOAuth/client.ts";
import * as McpOAuthRefreshWorker from "./houston/mcpOAuth/McpOAuthRefreshWorker.ts";
import * as McpOAuthProxy from "./houston/mcpOAuth/proxy.ts";
import * as Scheduler from "./scheduling/Scheduler.ts";
import * as McpUpstreamServers from "./houston/mcpOAuth/servers.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as EnvironmentAuthPolicy from "./auth/EnvironmentAuthPolicy.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import * as DesktopAppUpdate from "./desktopUpdate/DesktopAppUpdate.ts";
import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ThreadMemory from "./houston/memory/ThreadMemory.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as TriageService from "./triage/TriageService.ts";
import * as DesktopTelemetryReceiver from "./resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as NativeTelemetryClient from "./resourceTelemetry/NativeTelemetryClient.ts";
import * as ResourceAttribution from "./resourceTelemetry/ResourceAttribution.ts";
import * as ResourceMonitorBinary from "./resourceTelemetry/ResourceMonitorBinary.ts";
import * as ProcessGroupMetrics from "./resourceTelemetry/ProcessGroupMetrics.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as AntigravityUsage from "./provider/Drivers/AntigravityUsage.ts";
import { MuseUsageHome } from "@houston-app/provider-muse/server";
import * as CursorAccountReader from "@houston-app/provider-cursor/server/CursorAccountReader";
import * as CursorKeychain from "@houston-app/provider-cursor/server/CursorKeychain";
import * as CursorUsageAccounts from "@houston-app/provider-cursor/server/CursorUsageAccounts";
import * as UsageService from "./usage/UsageService.ts";
import * as CodexUsageHistory from "./usage/CodexUsageHistory.ts";
import * as RuntimeLayer from "./orchestration-v2/runtimeLayer.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as ThreadSettlementService from "./orchestration-v2/ThreadSettlementService.ts";
import * as ThreadPullRequestService from "./orchestration-v2/ThreadPullRequestService.ts";
import * as WorkflowForge from "./workflows/WorkflowForge.ts";
import * as ThreadIssueService from "./orchestration-v2/ThreadIssueService.ts";
import * as RunFinalizationService from "./orchestration-v2/RunFinalizationService.ts";
import * as ProjectionMaintenance from "./orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import { makePersistedServerRuntimeState } from "./serverRuntimeState.ts";
import {
  acceptsPrivateNetworkConnection,
  loopbackUrlHostForAddress,
  makePrivateNetworkRejectionLogger,
} from "./startupAccess.ts";
import * as OrchestrationHttp from "./orchestration-v2/http.ts";
import * as ProjectHttp from "./project/http.ts";
import * as NetService from "@houston-app/shared/Net";
import {
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRoutesTo,
  readTailscaleStatus,
} from "@houston-app/tailscale";
import * as ServerActivation from "./serverActivation.ts";
import * as OutgoingTraceContext from "./houston/observability/OutgoingTraceContext.ts";

// Escaped MCP handoff provenance can exceed find-my-way's 100-character segment default.
const HTTP_ROUTER_CONFIG = {
  maxParamLength: 512,
} as const;

// Skip Effect's default 20 s grace; WebSocket scope finalizers already close connections gracefully.
const HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS = 0;
const layerResourceAttribution = ResourceAttribution.layer;
const layerApplicationObservability = EventLoopMonitor.layer.pipe(
  // Houston: a Datadog preset reads its API key from the secret store when export starts. The
  // runtime's layerHoustonSecrets needs the database for its keychain import, which is built later.
  Layer.provideMerge(
    Observability.layer.pipe(
      Layer.provide(HoustonSecrets.layerWithoutImport.pipe(Layer.provide(ServerSecretStore.layer))),
    ),
  ),
  Layer.provideMerge(layerResourceAttribution),
);

// Share rotation state so driver loggers cannot race.
const layerProviderEventLoggers = Layer.effect(
  ProviderEventLoggers.ProviderEventLoggers,
  Effect.gen(function* () {
    const { providerEventLogPath } = yield* ServerConfig.ServerConfig;
    const attribution = yield* ResourceAttribution.ResourceAttribution;
    const store = yield* EventNdjsonLogger.makeEventNdjsonLogStore(providerEventLogPath, {
      attribution,
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning(error.message, { error }).pipe(
          Effect.annotateLogs({ scope: "provider-observability" }),
          Effect.as(undefined),
        ),
      ),
    );
    if (!store) return ProviderEventLoggers.NoOpProviderEventLoggers;
    yield* Effect.addFinalizer(() => store.close());
    return { native: store.logger("native"), canonical: store.logger("canonical") };
  }),
);

const layerPtyAdapter = NodePtyAdapter.layer;

const layerServerSettings = ServerSettings.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(ManagedPolicy.layer),
  Layer.provideMerge(SqlitePersistence.layerConfig),
);

const layerNativeTelemetry = NativeTelemetryClient.layer.pipe(
  Layer.provide(ResourceMonitorBinary.layer),
);
const layerDesktopTelemetryReceiver = DesktopTelemetryReceiver.layer.pipe(
  Layer.provideMerge(layerServerSettings),
);

const layerResourceTelemetry = ResourceTelemetry.layer.pipe(
  Layer.provideMerge(layerNativeTelemetry),
  Layer.provideMerge(layerDesktopTelemetryReceiver),
);

const layerHostPowerMonitor = HostPowerMonitor.layer.pipe(
  Layer.provide(layerDesktopTelemetryReceiver),
);

// A fresh receiver layer would open a second reader on the desktop telemetry fd.
const layerDesktopAppUpdate = DesktopAppUpdate.layer.pipe(
  Layer.provide(layerDesktopTelemetryReceiver),
);

const layerBackground = BackgroundPolicy.layer.pipe(
  Layer.provide(layerHostPowerMonitor),
  Layer.provideMerge(layerServerSettings),
);

const layerUsage = UsageService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      AntigravityUsage.layer,
      MuseUsageHome.layer,
      CodexUsageHistory.layer,
      CursorUsageAccounts.layer.pipe(
        Layer.provide(CursorAccountReader.layer.pipe(Layer.provide(CursorKeychain.layer))),
      ),
    ).pipe(Layer.provide(ProviderHostLive.layer.pipe(Layer.provide(ServerSecretStore.layer)))),
  ),
  Layer.provide(layerServerSettings),
);

const layerResourceDiagnostics = Layer.mergeAll(
  HostResources.layer,
  ThreadMemory.layer,
  layerResourceTelemetry,
  ProcessDiagnostics.layer.pipe(Layer.provide(layerResourceTelemetry)),
  ProcessResourceMonitor.layer.pipe(Layer.provide(layerResourceTelemetry)),
  ProcessGroupMetrics.layer.pipe(Layer.provide(layerResourceTelemetry)),
);

const layerHttpServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Before binding: a host the policy does not allow must never listen, not even briefly.
    const policy = yield* ManagedPolicy.ManagedPolicy;
    const bindHost = yield* ManagedLimits.checkServerReachability(policy, {
      authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy(config),
      host: config.host,
      tailscaleServeEnabled: config.tailscaleServeEnabled,
      privateNetworkOnly: config.privateNetworkOnly,
    });
    yield* ManagedLimits.closeTailscaleServeTo(policy, { host: bindHost, port: config.port });
    return NodeHttpServer.layer(
      () => {
        const server = observeFirstHttpAnswer(
          rejectRequestsUntilServing(guardHttpResponseWriteErrors(NodeHttp.createServer())),
          () => markServerStartupOnce("server.http.firstAnswer"),
        );
        if (config.privateNetworkOnly) {
          const logRejectedConnection = makePrivateNetworkRejectionLogger();
          server.on("connection", (socket) => {
            if (!acceptsPrivateNetworkConnection(socket)) {
              logRejectedConnection(socket.remoteAddress);
              socket.destroy();
            }
          });
        }
        return server;
      },
      {
        host: bindHost,
        port: config.port,
        gracefulShutdownTimeout: HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS,
        // Context takeover stays enabled (ws default) so the compression
        // window is shared across frames — that also makes small frames cheap
        // to compress, so no size threshold is set (ws only honors
        // `threshold` when context takeover is disabled).
        websocket: { perMessageDeflate: true },
      },
    );
  }),
).pipe(
  Layer.provide(ManagedPolicy.layer),
  // NodeHttpServer.layer also outputs NodeServices, whose spawner would shadow the wrapped one.
  (layer) => NonBlockingSpawner.layer.pipe(Layer.provideMerge(layer)),
);

export const layerPlatformServices = DocumentText.layer.pipe(
  Layer.provideMerge(NonBlockingSpawner.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerPersistence = Layer.empty.pipe(Layer.provideMerge(SqlitePersistence.layerConfig));

const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer));

const layerSourceControlProviderRegistry = SourceControlProviderRegistry.layer.pipe(
  Layer.provideMerge(SourceControlBuiltInDrivers.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
);

const layerRepositoryIdentityResolver = Layer.effect(
  RepositoryIdentityResolver.RepositoryIdentityResolver,
  Effect.gen(function* () {
    const registry = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
    return yield* RepositoryIdentityResolver.make({
      refine: Effect.fn(function* (identity: RepositoryIdentity) {
        for (const { kind } of BUILT_IN_SOURCE_CONTROL_DRIVER_LIST) {
          const provider = yield* registry.get(kind);
          if (provider.refineRepositoryIdentity === undefined) continue;
          const refined = yield* provider.refineRepositoryIdentity({
            identity,
            resolveContext: (input) =>
              registry.resolveHandle(input).pipe(Effect.map((handle) => handle.context)),
          });
          if (refined !== identity) return refined;
        }
        return identity;
      }),
    });
  }),
).pipe(Layer.provide(layerSourceControlProviderRegistry), Layer.provide(ProcessRunner.layer));

const layerPullRequestService = PullRequestService.layer.pipe(
  Layer.provide(PullRequestProviderRegistry.layer),
  Layer.provide(PullRequestFilesViewed.layer),
  Layer.provide(PullRequestReadCache.layer),
  Layer.provide(layerSourceControlProviderRegistry),
  Layer.provide(SourceControlRateLimit.layer),
);

// Both read the one registry, so a standalone tracker connected in Settings is the same
// instance the listing reads through.
const layerIssueService = Layer.merge(IssueService.layer, IssueTrackerConnections.layer).pipe(
  Layer.provideMerge(Layer.merge(IssueTrackerRegistry.layer, IssueTrackerBindings.layer)),
);

// One instance serves MCP link calls and every thread-link command.
const layerThreadIssueService = ThreadIssueService.layer;

const layerGitManager = GitManager.layer.pipe(
  Layer.provide(Layer.merge(ProjectionStoreV2.layer, ProjectStore.layer)),
  Layer.provideMerge(RuntimeLayer.layerProjectSetupScriptRunner),
  Layer.provideMerge(WorktreeSetupTracker.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerSourceControlProviderRegistry),
  Layer.provideMerge(TextGeneration.layer.pipe(Layer.provide(layerSourceControlProviderRegistry))),
);

const layerGit = Layer.empty.pipe(
  Layer.provideMerge(layerGitManager),
  Layer.provideMerge(GitVcsDriver.layer),
);

const layerKnownWorkspaces = KnownWorkspaces.layer.pipe(
  Layer.provide(ProjectStore.layer),
  Layer.provide(GitVcsDriver.layer),
);

const layerHoustonProjectRepositories = HoustonProjectRepositories.layer.pipe(
  Layer.provideMerge(HoustonProjectRepositoriesStore.layer),
  Layer.provide(HoustonProjectFileLoader.layer),
  Layer.provide(ProjectStore.layer),
);

// The resolver reads the same service, so provide that instance rather than leaving the
// resolver's requirement on the merged layer.
const layerProjectRepositories = Layer.merge(
  layerHoustonProjectRepositories,
  HoustonProjectRepositories.layerThreadRepositoryResolver.pipe(
    Layer.provide(layerHoustonProjectRepositories),
  ),
);

const layerGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provideMerge(layerVcsDriverRegistry),
  Layer.provideMerge(layerGit),
  Layer.provideMerge(layerKnownWorkspaces),
);

const layerHoustonTaskFolders = HoustonTaskFolders.layer.pipe(
  Layer.provideMerge(HoustonTaskFolderStore.layer),
  Layer.provide(layerGitWorkflow),
  Layer.provide(layerServerSettings),
);

const layerSourceControlRepositoryService = SourceControlRepositoryService.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerSourceControlProviderRegistry),
);

const layerProjectCloneTracker = ProjectCloneTracker.layer.pipe(
  Layer.provide(layerSourceControlRepositoryService),
);

const layerReview = HoustonReviewState.layer.pipe(
  Layer.provideMerge(ReviewService.layer),
  Layer.provideMerge(layerKnownWorkspaces),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
);

const layerVcs = Layer.empty.pipe(
  Layer.provideMerge(VcsProjectConfig.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
  Layer.provideMerge(VcsProvisioningService.layer.pipe(Layer.provide(layerVcsDriverRegistry))),
  Layer.provideMerge(layerGitWorkflow),
  Layer.provideMerge(layerReview),
  Layer.provideMerge(layerSourceControlRepositoryService),
  Layer.provideMerge(
    SourceControlSignIn.layer.pipe(Layer.provide(layerSourceControlProviderRegistry)),
  ),
  Layer.provideMerge(layerProjectCloneTracker),
  Layer.provideMerge(
    VcsStatusBroadcaster.layer.pipe(
      Layer.provide(layerGitWorkflow),
      Layer.provide(VcsStatusBroadcaster.layerAutomaticFetchInterval),
      // The orchestration runtime also consumes the broadcaster (run
      // finalization), so the policy cannot read the store from the runtime's
      // output.
      Layer.provide(
        VcsStatusBroadcaster.layerAutoPullPolicy.pipe(Layer.provide(ProjectStore.layer)),
      ),
    ),
  ),
);

const layerCheckpointStore = CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistry));

const layerPortScanner = PortScanner.layer.pipe(Layer.provide(ProcessRunner.layer));

const layerTerminal = TerminalManager.layer.pipe(
  Layer.provide(layerPtyAdapter),
  Layer.provide(layerPortScanner),
  Layer.provide(layerNativeTelemetry),
);

const layerPreview = Layer.empty.pipe(
  Layer.provideMerge(PreviewManager.layer),
  Layer.provideMerge(layerPortScanner),
);

const layerDevice = DeviceService.layer.pipe(
  Layer.provide(layerServerSettings),
  Layer.provide(ProcessRunner.layer),
  Layer.provide(NetService.layer),
);

const layerWorkspaceEntries = WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer));

const layerWorkspaceFileSystem = WorkspaceFileSystem.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(layerWorkspaceEntries),
  Layer.provide(layerKnownWorkspaces),
);

const layerWorkspace = Layer.mergeAll(
  WorkspacePaths.layer,
  layerWorkspaceEntries,
  layerWorkspaceFileSystem,
);

const layerProjectFaviconResolver = ProjectFaviconResolver.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(HoustonProjectFileLoader.layer),
);

const layerServerEnvironment = ServerEnvironment.layer.pipe(Layer.provide(ServerSecretStore.layer));

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(layerPersistence),
  Layer.provide(layerServerEnvironment),
  Layer.provide(ServerSecretStore.layer),
);

const layerOrchestrationV2Runtime = RuntimeLayer.layerProduction.pipe(
  Layer.provide(
    WorkflowForge.layer.pipe(
      Layer.provide(layerIssueService),
      Layer.provide(layerPullRequestService),
      Layer.provide(RuntimeLayer.layerProjectService),
    ),
  ),
  Layer.provide(RuntimeLayer.layerProjectService),
  Layer.provide(layerCheckpointStore),
  Layer.provide(layerGitWorkflow),
  Layer.provide(ThreadMemory.layer),
  Layer.provide(
    RunFinalizationService.layerObserver.pipe(
      Layer.provide(ProjectionStoreV2.layer),
      Layer.provide(layerPullRequestService),
      Layer.provide(RuntimeLayer.layerProjectService),
    ),
  ),
);

const layerOrchestrationApplication = CheckpointDiffQuery.layer.pipe(
  Layer.provideMerge(layerCheckpointStore),
  Layer.provideMerge(layerOrchestrationV2Runtime),
);

const layerThreadSettlementWorker = Layer.effectDiscard(
  ThreadSettlementService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(layerPullRequestService), Layer.provide(ProjectionStoreV2.layer));

const layerThreadPullRequestWorker = Layer.effectDiscard(
  ThreadPullRequestService.make.pipe(Effect.flatMap((service) => service.start())),
).pipe(Layer.provide(layerPullRequestService));

const layerProviderInstallationRefresh = Layer.effectDiscard(
  Effect.gen(function* () {
    const antigravity = yield* AntigravityInstallation.AntigravityInstallation;
    const codex = yield* CodexInstallation.CodexInstallation;
    const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    yield* Stream.merge(
      antigravity.changes.pipe(
        Stream.changesWith((a, b) => a.installedVersion === b.installedVersion),
        Stream.drop(1),
      ),
      codex.changes.pipe(
        Stream.changesWith((a, b) => a.installedVersion === b.installedVersion),
        Stream.drop(1),
      ),
    ).pipe(
      Stream.runForEach((state) =>
        instances.listInstances.pipe(
          Effect.flatMap((entries) =>
            Effect.forEach(
              entries.filter((instance) => instance.driverKind === state.driver),
              (instance) => providers.refreshInstance(instance.instanceId),
              { discard: true },
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);

/** The task store and the read-only record of planners and reviewers, which the runtime policy
 * and the MCP credential read. Exported so the task-run tests build over the server's own. */
export const layerHoustonTaskPersistence = Layer.empty.pipe(
  Layer.provideMerge(HoustonTaskRuns.layerReadOnlyThreads),
  Layer.provideMerge(HoustonTaskStore.layer),
  // The issue write-back hears each task write's hand-back inside its transaction.
  Layer.provideMerge(HoustonTaskIssueWriteback.transitionsLayer),
);

// Tokens earlier builds kept in the OS keychain are copied in before any consumer reads one.
const layerHoustonSecrets = HoustonSecrets.layer.pipe(
  Layer.tap((context) =>
    SecretStoreImport.importKeychainSecrets.pipe(
      Effect.provide(context),
      Effect.provide(LegacyKeychain.layerLive),
    ),
  ),
);

// Model servers: verdicts back the probes, and the image check shares the registry and the
// admission queue with the gateway that carries threads.
const layerInferenceVerdicts = InferenceImageVerdicts.layer;
// Discovery reports a registered server as the registry, which holds its key, sees it.
const layerInferenceServers = InferenceDiscovery.layer.pipe(
  Layer.provideMerge(
    InferenceServerRegistry.layer.pipe(Layer.provideMerge(layerInferenceVerdicts)),
  ),
);
const layerInferenceAdmission = InferenceAdmission.layer.pipe(
  Layer.provideMerge(layerInferenceServers),
);
const layerInferenceServices = InferenceGatewayAccess.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      InferenceImageChecks.layer.pipe(Layer.provideMerge(layerInferenceAdmission)),
      layerInferenceAdmission,
    ),
  ),
);

const layerRuntimeCoreDependenciesBase = Layer.mergeAll(
  layerThreadSettlementWorker,
  StorageCleanup.layer.pipe(Layer.provide(ProjectionStoreV2.layer)),
  DatabaseStorage.layer.pipe(Layer.provide(ProjectionMaintenance.layer)),
  layerThreadPullRequestWorker,
  KeepAwake.layer,
  // One runner serves the automatic updater and every socket, so their updates share its locks.
  ProviderAutoUpdate.layer.pipe(
    Layer.provideMerge(ProviderMaintenanceRunner.layer),
    // The same layer reference as the orchestrator's, so memoization shares one gate.
    Layer.provideMerge(ProviderUpdateGate.layer),
  ),
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* PullRequestSyncReactor.PullRequestSyncReactor;
      yield* service.start();
    }),
  ).pipe(
    Layer.provideMerge(PullRequestSyncReactor.layer),
    Layer.provide(layerPullRequestService),
    Layer.provide(ProjectionStoreV2.layer),
  ),
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* PullRequestWatchReactor.PullRequestWatchReactor;
      yield* service.start();
    }),
  ).pipe(
    Layer.provide(PullRequestWatchReactor.layer),
    Layer.provide(layerPullRequestService),
    Layer.provide(ProjectionStoreV2.layer),
  ),
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
      yield* service.start();
    }),
  ).pipe(Layer.provide(DelegatedTaskQuestionReactor.layer), Layer.provide(ProjectionStoreV2.layer)),
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* RunOutputReactor.RunOutputReactor;
      yield* service.start();
    }),
  ).pipe(Layer.provide(RunOutputReactor.layer)),
  ProviderUsageLimitsIngestion.layer,
  layerProviderInstallationRefresh,
  ReplayMarkers.layer,
  Layer.effectDiscard(ProjectSettingsOverrideSweep.sweep),
  Layer.effectDiscard(HoustonTaskProjectSweep.sweep),
  Layer.effectDiscard(HoustonSlackStore.sweep),
  // Workflows reach the merge queue through a link, since the queue is built above their engine.
  Layer.effectDiscard(
    Effect.gen(function* () {
      const link = yield* MergeQueueLink;
      yield* link.set(yield* HoustonMergeQueueService);
    }),
  ),
  // An agent's approval request ends in the app; the thread that asked is told how.
  Layer.effectDiscard(followEndedRequests()),
  Layer.effectDiscard(HoustonProjectRepositoriesSweep.sweep),
  Layer.effectDiscard(HoustonNativeSessionHistory.startNativeSessionBackfill),
  HoustonLayoutWorkspaces.layer,
  HoustonAttention.layer,
  // A linked instance re-discovers when what its model server offers changes.
  InferenceGatewayAccess.layerRefreshLinkedInstances,
  // The gateway's own accounting and stops; the queue layers sit with the route below.
  Layer.mergeAll(InferenceRequests.layer, InferenceStops.layer),
  Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* HoustonThreadMembership.HoustonThreadMembership;
      yield* service.start();
    }),
  ).pipe(
    Layer.provide(HoustonThreadMembership.layer),
    Layer.provide(HoustonLayoutWorkspaces.layer),
  ),
  // Slack accepts requests through the same task runs the server offers.
  layerSlack(
    Layer.mergeAll(SlackWebApi.layer, SlackConnection.layerSocketTransport, SlackRunMessages.layer),
  ).pipe(
    Layer.provideMerge(
      HoustonTaskRuns.layer.pipe(
        Layer.provide(
          Layer.merge(
            RuntimeLayer.layerEventSink,
            ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
          ),
        ),
      ),
    ),
  ),
)
  .pipe(
    // The merge queue reads through the PR page's own service and GitHub client.
    Layer.provideMerge(
      layerMergeQueue(
        Layer.mergeAll(GitHubRest.layerWithDependencies, layerPullRequestService).pipe(
          Layer.merge(HoustonMergeQueueThreads.layer),
        ),
      ),
    ),
    // Inner to the issue services below: a task service reads and moves its linked issue, and the
    // orchestration runtime supplies both with the projects and runs they read.
    Layer.provideMerge(
      Layer.mergeAll(
        HoustonTaskService.layer,
        HoustonTaskV1Import.layer.pipe(Layer.provideMerge(RuntimeLayer.layerProjectService)),
        HoustonIssueV1Import.layer.pipe(Layer.provideMerge(RuntimeLayer.layerProjectService)),
      ),
    ),
    Layer.provideMerge(layerThreadIssueService),
    Layer.provideMerge(layerIssueService),
    Layer.provideMerge(layerOrchestrationApplication),
    Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
    Layer.provideMerge(Layer.merge(ProjectStore.layer, ThreadSearch.layer)),
    Layer.provideMerge(layerProjectRepositories),
    Layer.provideMerge(layerHoustonTaskFolders),
    // Above the settings the theme service writes when an agent applies a theme.
    Layer.provideMerge(Layer.merge(SecretResolver.layer, EnvironmentTheme.layer)),
    Layer.provideMerge(layerServerSettings),
    Layer.provideMerge(layerSourceControlProviderRegistry),
    Layer.provideMerge(layerGit),
    Layer.provideMerge(layerVcs),
  )
  .pipe(
    // Split from the chain above: Effect's `pipe` overloads accept at most 20 stages.
    Layer.provideMerge(Layer.mergeAll(layerTerminal, layerPreview, layerDevice)),
    // Below the orchestration runtime so its ProjectService sees the store on project deletion.
    Layer.provideMerge(HoustonMergeQueueStore.layer),
    Layer.provideMerge(HoustonProjectRepositoriesStore.layer),
    Layer.provideMerge(HoustonSlackStore.layer),
    Layer.provideMerge(layerHoustonSecrets),
    Layer.provideMerge(layerHoustonTaskPersistence),
    Layer.provideMerge(layerPersistence),
    Layer.provideMerge(Layer.mergeAll(Keybindings.layer, UsageLimitSources.layer)),
    Layer.provideMerge(ProviderRegistry.layer),
    Layer.provideMerge(ProviderInstanceRegistryHydration.layer),
    // Model servers registered in Settings: periodic probes, discovery, the image check and the
    // gateway access the provider drivers above resolve their linked server through. The secrets
    // layer is the same one provided above, so both share one instance.
    Layer.provideMerge(layerInferenceServices.pipe(Layer.provide(layerHoustonSecrets))),
    // Provider hydration builds the Claude runner, which reports agents to the same scanner the
    // terminal and preview layers share.
    Layer.provideMerge(layerPortScanner),
  );

const layerRuntimeCoreDependencies = layerRuntimeCoreDependenciesBase.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      AntigravityInstallation.AntigravityInstallation.layer,
      CodexInstallation.CodexInstallation.layer,
    ),
  ),
  Layer.provideMerge(layerPtyAdapter),
  Layer.provideMerge(AcpRegistrySupport.layerFromHost.pipe(Layer.provide(ProviderHostLive.layer))),
  Layer.provideMerge(
    Layer.mergeAll(
      layerProviderEventLoggers,
      ModelManifest.layerModelCatalog.pipe(Layer.provideMerge(ModelManifest.layer)),
      ResetCreditCoordinator.layer,
      ProviderLatestVersions.layer,
      McpProviderSessions.layer,
      claudeConnectorCatalogLayer,
    ),
  ),
  Layer.provideMerge(
    OpenCodeRuntime.layer.pipe(
      Layer.provide(
        Layer.unwrap(
          Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            return OpenCodeServerLedger.layer({ stateDir: config.stateDir });
          }),
        ),
      ),
    ),
  ),
  Layer.provideMerge(layerWorkspace),
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(Layer.mergeAll(NativeAppIconResolver.layer, layerProjectFaviconResolver)),
  Layer.provideMerge(layerRepositoryIdentityResolver),
  Layer.provideMerge(CodexManagedTokenBroker.layer),
  Layer.provideMerge(layerServerEnvironment),
  Layer.provideMerge(layerAuth),
  Layer.provideMerge(AssetSigner.layer),
  // The E2EE identity key lives in the secret store and is read by the WS layer.
  Layer.provideMerge(
    ServerE2eeIdentity.layer.pipe(Layer.provide(SecureRandomLayer.layerWebCrypto)),
  ),
  Layer.provideMerge(ServerSecretStore.layer),
);

const layerRuntimeDependencies = layerRuntimeCoreDependencies.pipe(
  Layer.provideMerge(layerUsage),
  Layer.provideMerge(layerBackground),
  Layer.provideMerge(layerResourceDiagnostics),
  Layer.provideMerge(TraceDiagnostics.layer),
  Layer.provideMerge(TriageService.layer.pipe(Layer.provide(GitVcsDriver.layer))),
  Layer.provideMerge(ExternalLauncher.layer),
  Layer.provideMerge(RemoteOpenTargets.layer),
  Layer.provideMerge(DirectEndpoints.layer),
  Layer.provideMerge(ServerLifecycleEvents.layer),
  Layer.provide(NetService.layer),
);

const layerCommandReadiness = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(ServerRuntimeStartup.ServerRuntimeStartup, (startup) =>
      startup.awaitCommandReady.pipe(Effect.orDie, Effect.andThen(httpEffect)),
    ),
  { global: true },
);

// The OAuth client and the proxy share one instance, so a refresh changes the token for both.
const layerMcpOAuth = McpOAuthClient.layer.pipe(
  Layer.provide(McpUpstreamServers.layer),
  Layer.provide(FetchHttpClient.layer),
);

const layerMakeRoutes = Layer.mergeAll(
  // Keeps sign-ins alive without requests; it needs the shared client above, so it lives here.
  McpOAuthRefreshWorker.layer.pipe(
    Layer.provide(McpUpstreamServers.layer),
    Layer.provide(Scheduler.layer),
  ),
  Layer.mergeAll(
    HttpApiBuilder.layer(EnvironmentHttpApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(McpOAuthHttp.layer.pipe(Layer.provide(McpOAuth.layer))),
      Layer.provide(OrchestrationHttp.layer),
      Layer.provide(PullRequestHttp.layer),
      Layer.provide(ProjectHttp.layer),
      Layer.provide(speechHttpApiLayer),
      Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
      Layer.provide(WebhookRoute.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    ServerHttp.layerOtlpTracesProxyRoute,
    ServerHttp.layerAssetRoute,
    ServerHttp.layerAttachmentUploadRoute,
    DeviceHubProxy.layer,
    ServerBrowserStream.routeLayer,
    PortForwardTunnel.routeLayer,
    ServerHttp.layerStaticAndDevRoute,
    speechStreamRouteLayer,
    Ws.layer,
  ),
  McpHttpServer.layer.pipe(
    Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
    Layer.provide(McpOAuth.layerMcpClientAuthenticator),
  ),
  // Remote (http) MCP servers an agent reaches through Houston, which adds the current token.
  McpOAuthProxy.routeLayer.pipe(
    Layer.provide(McpHttpServer.layerMcpRequestAuthenticator),
    Layer.provide(McpOAuth.layerMcpClientAuthenticator),
    Layer.provide(McpUpstreamServers.layer),
    Layer.provide(FetchHttpClient.layer),
  ),
  // The gateway authenticates its own bearer credential; environment auth does not apply.
  InferenceGateway.routeLayer.pipe(
    Layer.provide(InferenceGateway.layer),
    Layer.provide(Layer.mergeAll(InferenceAdmission.layer, InferenceRouting.layer)),
  ),
  // Follows delegated tasks running in linked environments, including after a restart.
  Layer.effectDiscard(
    RemoteDelegation.RemoteDelegation.pipe(Effect.flatMap((remote) => remote.start())),
  ),
).pipe(
  Layer.provide(
    PullRequestReviewGuideService.layer.pipe(Layer.provide(PullRequestReviewGuides.layer)),
  ),
  // delegate_task to a linked environment, from /mcp and the follower above.
  Layer.provide(RemoteDelegation.layer.pipe(Layer.provide(ProjectionStoreV2.layer))),
  // Links agents ask for: shown in a thread from /mcp, answered over WebSocket.
  Layer.provide(PeerLinkRequests.layer),
  // Share the service so HTTP/WS clients single-flight reads and invalidate each other's cached patches.
  Layer.provide(layerPullRequestService),
  Layer.provide(SpeechService.layer.pipe(Layer.provide(SpeechModelStore.layer))),
  Layer.provide(CloudSpeech.layer.pipe(Layer.provide(FetchHttpClient.layer))),
  // The same activity instance RunExecutionService reports to, by layer memoization.
  Layer.provide(
    ServerBrowser.layer.pipe(
      Layer.provide(Layer.merge(DesktopBrowserChannel.layer, PreviewAgentActivity.layer)),
    ),
  ),
  Layer.provide(PreviewBrowser.layer),
  // Links to other environments, shared by Settings (WebSocket) and agents (/mcp).
  Layer.provide(
    PeerForwarding.layer.pipe(
      Layer.provideMerge(PeerMcpClient.layer),
      Layer.provideMerge(PeerLinks.layer),
    ),
  ),
  Layer.provide(PreviewAutomationBroker.layer),
  Layer.provide(ServerSelfUpdate.layer.pipe(Layer.provide(layerDesktopAppUpdate))),
  Layer.provide(layerCommandReadiness),
  Layer.provide(ServerHttp.layerBrowserApiCors),
  Layer.provide(ServerHttp.layerHttpCompression),
);

const IPV6_BRACKETS = /^\[|\]$/gu;

const layerMakeServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // Before anything opens the database: one server per Houston home.
    const ownership = yield* ServerOwnership.acquireServerOwnership(config.serverRuntimeStatePath);
    const activation = yield* Deferred.make<void>();
    const awaitActivation = Deferred.await(activation);
    const layerActivation = Layer.succeed(ServerActivation.ServerActivation, awaitActivation);
    const runtimeStateParked = yield* Deferred.make<void>();
    const tailscaleParked = yield* Deferred.make<void>();
    const routesReady = yield* Deferred.make<void>();
    const layerLauncher = ServiceLauncherClient.layer;

    yield* fixPath({ shellEnvironmentPrepared: config.shellEnvironmentPrepared });

    const layerHttpListening = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* HttpServer.HttpServer;
        const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
        yield* startup.markHttpListening;
      }),
    );
    const layerRuntimeState = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* Deferred.succeed(runtimeStateParked, undefined).pipe(Effect.orDie);
        yield* awaitActivation;
        const server = yield* HttpServer.HttpServer;
        const address = server.address;
        if (typeof address === "string" || !("port" in address)) {
          return;
        }

        const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
        const state = yield* makePersistedServerRuntimeState({
          config,
          port: address.port,
          serviceManaged: launcher.managed,
          managedPolicy: yield* ManagedPolicy.loadedPolicy(yield* ManagedPolicy.ManagedPolicy),
        });
        yield* ownership
          .publish(state)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to persist server runtime state", { cause }),
            ),
          );
      }),
    );
    const layerTailscaleServe = config.tailscaleServeEnabled
      ? Layer.effectDiscard(
          Effect.acquireRelease(
            Effect.gen(function* () {
              yield* Deferred.succeed(tailscaleParked, undefined).pipe(Effect.orDie);
              yield* awaitActivation;
              const server = yield* HttpServer.HttpServer;
              const address = server.address;
              if (typeof address === "string" || !("port" in address)) {
                return null;
              }

              const localPort = address.port;
              const localHost = loopbackUrlHostForAddress(address);
              return yield* ensureTailscaleServe({
                localPort,
                servePort: config.tailscaleServePort,
                localHost,
              }).pipe(
                Effect.as({
                  localPort,
                  localHost: localHost.replace(IPV6_BRACKETS, ""),
                  servePort: config.tailscaleServePort,
                }),
                Effect.tap(() =>
                  Effect.logInfo("Tailscale Serve configured", {
                    localPort,
                    servePort: config.tailscaleServePort,
                  }),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning("Failed to configure Tailscale Serve", {
                    cause,
                    localPort,
                    servePort: config.tailscaleServePort,
                  }).pipe(Effect.as(null)),
                ),
              );
            }),
            (configured) =>
              configured
                ? Effect.all(
                    [
                      readTailscaleServeRoutesTo({
                        host: configured.localHost,
                        port: configured.localPort,
                      }),
                      readTailscaleStatus,
                    ],
                    { concurrency: 2 },
                  ).pipe(
                    // Another service may hold the root route by now, or it may sit under a
                    // former name, where `off` would act on the current one; only ours goes.
                    Effect.map(([routes, status]) =>
                      routes.some(
                        (route) =>
                          route.servePort === configured.servePort &&
                          route.mount === "/" &&
                          route.owner === undefined &&
                          route.ambiguous === undefined &&
                          route.host?.toLowerCase() === status.magicDnsName?.toLowerCase(),
                      ),
                    ),
                    Effect.orElseSucceed(() => false),
                    Effect.flatMap((ours) =>
                      ours
                        ? disableTailscaleServe({ servePort: configured.servePort }).pipe(
                            Effect.tap(() =>
                              Effect.logInfo("Tailscale Serve disabled", {
                                servePort: configured.servePort,
                              }),
                            ),
                          )
                        : Effect.logInfo(
                            "Tailscale Serve left on; its root route is not known to be ours",
                            {
                              servePort: configured.servePort,
                            },
                          ),
                    ),
                    Effect.catch((cause) =>
                      Effect.logWarning("Failed to disable Tailscale Serve", {
                        cause,
                        servePort: configured.servePort,
                      }),
                    ),
                  )
                : Effect.void,
          ),
        )
      : Layer.empty;
    const layerRuntimeServices = ServerRuntimeStartup.layerWithOptions({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
      abort: (error) => Deferred.die(activation, error).pipe(Effect.asVoid),
      awaitAuxiliaryParked: Effect.all(
        [
          Deferred.await(runtimeStateParked),
          Deferred.await(routesReady),
          ...(config.tailscaleServeEnabled ? [Deferred.await(tailscaleParked)] : []),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.asVoid),
    }).pipe(Layer.provideMerge(layerRuntimeDependencies), Layer.provide(layerLauncher));

    const layerRoutes = HttpRouter.serve(
      layerMakeRoutes.pipe(Layer.provide(layerMcpOAuth), Layer.provide(layerLauncher)),
      {
        disableLogger: !config.logWebSocketEvents,
        routerConfig: HTTP_ROUTER_CONFIG,
      },
    ).pipe(
      withUntracedRequests,
      Layer.tap(() => Deferred.succeed(routesReady, undefined).pipe(Effect.orDie)),
    );
    const layerServerApplication = Layer.mergeAll(
      layerRoutes,
      layerHttpListening,
      layerRuntimeState.pipe(Layer.provide(layerLauncher)),
      layerTailscaleServe,
      HeapSnapshot.layer,
    );

    return layerServerApplication.pipe(
      Layer.provideMerge(layerRuntimeServices),
      Layer.provideMerge(
        McpSessionRegistry.layer.pipe(
          Layer.provide(ServerEnvironment.layer.pipe(Layer.provide(ServerSecretStore.layer))),
        ),
      ),
      Layer.provideMerge(InferenceGatewayCredentials.layer),
      Layer.provide(layerActivation),
      Layer.provideMerge(layerHttpServer),
      Layer.provide(layerApplicationObservability),
      Layer.provideMerge(OutgoingTraceContext.layer(FetchHttpClient.layer)),
      Layer.provide(VcsProcess.layer),
      Layer.provideMerge(AgentScopeLive.layer),
      Layer.provideMerge(layerPlatformServices),
    );
  }),
).pipe(Layer.provide(ProcessRunner.layer));

export const runServer = Layer.launch(
  // For the layers above whose spawner requirement is met by the caller's runtime.
  layerMakeServer.pipe(Layer.provide(NonBlockingSpawner.layer)),
);
