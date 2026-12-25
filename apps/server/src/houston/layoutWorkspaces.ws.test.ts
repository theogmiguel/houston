// The layout workspace RPCs through the real `/ws` handlers over an in-memory database: put with a
// revision, list, reorder, delete, the change stream and the scope each method needs.
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  EnvironmentId,
  RpcScopeAuthorization,
  WS_METHODS,
  WsRpcGroup,
} from "@houston-app/contracts";
import * as AcpRegistryRuntimeCoordinator from "@houston-app/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@houston-app/provider-acp-registry/server/AcpRegistrySupport";
import * as ProviderLatestVersions from "@houston-app/provider-core/server/ProviderLatestVersions";
import * as SecretResolver from "@houston-app/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Headers } from "effect/http";
import { RpcMessage, RpcServer } from "effect/rpc";

import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as AntigravityInstallation from "../provider/AntigravityInstallation.ts";
import * as InferenceDiscovery from "./inference/InferenceDiscovery.ts";
import * as InferenceImageChecks from "./inference/InferenceImageChecks.ts";
import * as InferenceServerRegistry from "./inference/InferenceServerRegistry.ts";
import * as InferenceRequests from "./inference/InferenceRequests.ts";
import * as InferenceStops from "./inference/InferenceStops.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as CodexInstallation from "../provider/CodexInstallation.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as DatabaseStorage from "../persistence/DatabaseStorage.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as Keybindings from "../keybindings.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as NpmRelease from "../cloud/npmRelease.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import * as McpSignIn from "./mcpSignIn.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as OtlpEndpointCheck from "../observability/OtlpEndpointCheck.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinkSearch from "./peerLinkSearch.ts";
import * as PeerLinkPairing from "./peerLinkPairing.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ProcessDiagnostics from "../diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../diagnostics/ProcessResourceMonitor.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderMaintenanceRunner from "../provider/providerMaintenanceRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as RemoteOpenTargets from "../environment/RemoteOpenTargets.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as ReviewService from "../review/ReviewService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ScratchThreadPromotion from "../project/ScratchThreadPromotion.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as SourceControlDiscovery from "../sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../sourceControl/SourceControlSignIn.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as TraceDiagnostics from "../diagnostics/TraceDiagnostics.ts";
import * as TriageService from "../triage/TriageService.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as VcsProvisioningService from "../vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import { layerWsRpc, WS_RPC_SERVER_OPTIONS } from "../ws.ts";

import * as HoustonResumeSessions from "./resumeSessions.ts";
import * as HoustonReviewState from "./reviewState.ts";
import * as HoustonTaskService from "./tasks/TaskService.ts";
import * as HoustonTaskRuns from "./tasks/TaskRuns.ts";
import * as HoustonTaskV1Import from "./tasks/V1Import.ts";
import * as HoustonAttention from "./attention.ts";
import * as HoustonLayoutWorkspaces from "./layoutWorkspaces.ts";
import * as HoustonSlackService from "./slack/Service.ts";
import * as HoustonSlackV1Import from "./slack/V1Import.ts";
import * as HoustonIssueV1Import from "../issue/V1Import.ts";
import * as HoustonMergeQueueService from "./mergeQueue/Service.ts";
import * as HoustonProjectRepositories from "./projects/ProjectRepositoriesService.ts";

// Build the production RPC layer; unrelated capabilities fail if these tests call them.
const layerUnusedRpcServices = Layer.mergeAll(
  Layer.mock(DocumentText.DocumentText)({}),
  Layer.mock(HoustonAttention.HoustonAttention)({}),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
  Layer.mock(ThreadManagement.ThreadManagementService)({}),
  Layer.mock(AssetSigner.AssetSigner)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(WorkspacePaths.WorkspacePaths)({}),
  Layer.mock(TraceDiagnostics.TraceDiagnostics)({}),
  Layer.mock(TriageService.TriageService)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator)({}),
  Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({}),
  Layer.mock(AgentSessionImporter.AgentSessionImporter)({}),
  Layer.mock(AgentSessionScanner.AgentSessionScanner)({}),
  Layer.mock(AntigravityInstallation.AntigravityInstallation)({
    managedDirectory: "/unused",
    supported: true,
  }),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
  Layer.mock(InferenceDiscovery.InferenceDiscovery)({}),
  Layer.mock(InferenceImageChecks.InferenceImageChecks)({}),
  Layer.mock(InferenceServerRegistry.InferenceServerRegistry)({}),
  Layer.mock(InferenceRequests.InferenceRequestLog)({}),
  Layer.mock(InferenceStops.InferenceStops)({}),
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(CommandOutputHub.CommandOutputHub)({}),
  Layer.mock(CodexInstallation.CodexInstallation)({ managedDirectory: "/unused" }),
  Layer.mock(DeviceService.DeviceService)({}),
  Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(HoustonReviewState.HoustonReviewState)({}),
  Layer.mock(HoustonResumeSessions.HoustonResumeSessions)({}),
  Layer.mock(HoustonTaskService.HoustonTaskService)({}),
  Layer.mock(HoustonTaskRuns.HoustonTaskRuns)({}),
  Layer.mock(HoustonTaskV1Import.HoustonTaskV1Import)({}),
  Layer.mock(HoustonSlackService.HoustonSlackService)({}),
  Layer.mock(HoustonSlackV1Import.HoustonSlackV1Import)({}),
  Layer.mock(HoustonIssueV1Import.HoustonIssueV1Import)({}),
  Layer.mock(HoustonMergeQueueService.HoustonMergeQueueService)({}),
  Layer.mock(HoustonProjectRepositories.HoustonProjectRepositories)({}),
  Layer.mock(McpAppRequests.McpAppRequests)({}),
  Layer.mock(McpSignIn.McpSignIn)({}),
  Layer.mock(OtlpEndpointCheck.OtlpEndpointCheck)({}),
  Layer.mock(PairingGrantStore.PairingGrantStore)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(PeerLinkSearch.PeerLinkSearch)({}),
  Layer.mock(PeerLinkPairing.PeerLinkPairing)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PortScanner.PortDiscovery)({ trackAgent: () => () => undefined }),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(ProcessDiagnostics.ProcessDiagnostics)({}),
  Layer.mock(ProcessResourceMonitor.ProcessResourceMonitor)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAuthService.ProviderAuthService)({}),
  Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({}),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({}),
  Layer.mock(PullRequestSyncReactor.PullRequestSyncReactor)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  Layer.mock(ResourceTelemetry.ResourceTelemetry)({}),
  Layer.mock(ReviewService.ReviewService)({}),
  Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
  Layer.mock(WorkflowRuntime.WorkflowDefinitions)({}),
  Layer.mock(Workflows.Workflows)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.mock(ServerLifecycleEvents.ServerLifecycleEvents)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(ServerSelfUpdate.ServerSelfUpdate)({}),
  Layer.mock(NpmRelease.NpmRelease)({}),
  Layer.mock(SessionStore.SessionStore)({ cookieName: "grid-test", legacyCookieName: undefined }),
  Layer.mock(SourceControlDiscovery.SourceControlDiscovery)({}),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(SourceControlSignIn.SourceControlSignIn)({}),
  Layer.mock(StorageCleanup.StorageCleanup)({}),
  Layer.mock(DatabaseStorage.DatabaseStorage)({}),
  Layer.mock(TerminalManager.TerminalManager)({}),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  Layer.mock(UsageService.UsageService)({}),
  Layer.mock(VcsProvisioningService.VcsProvisioningService)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(WorkspaceEntries.WorkspaceEntries)({}),
  Layer.mock(WorkspaceFileSystem.WorkspaceFileSystem)({}),
  Layer.mock(WorktreeSetupTracker.WorktreeSetupTracker)({}),
  Layer.mock(ExternalLauncher.ExternalLauncher)({
    resolveAvailableEditors: () => Effect.succeed([]),
    // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
    resolveFileManagerRevealKind: () => Effect.succeed(undefined),
  }),
  Layer.mock(UsageLimitSources.UsageLimitSources)({
    current: Effect.succeed([]),
    refresh: Effect.void,
    streamChanges: Stream.make([]),
  }),
  Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({ resolveTargets: () => Effect.succeed([]) }),
  Layer.mock(DirectEndpoints.DirectEndpoints)({ resolve: () => Effect.succeed([]) }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    scratchRoot: Effect.succeedNone,
    namedProjectsRoot: process.cwd(),
  }),
  Layer.mock(ScratchThreadPromotion.ScratchThreadPromotion)({}),
  Layer.mock(ServerEnvironment.ServerEnvironment)({
    getDescriptor: Effect.succeed({
      environmentId: EnvironmentId.make("grid-test"),
      label: "Grid test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    }),
  }),
  Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    getDescriptor: () =>
      Effect.succeed({
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "grid-test-session",
      }),
  }),
  Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({}),
  Layer.mock(ServerBrowser.ServerBrowser)({}),
  Layer.mock(ModelManifest.ModelManifest)({}),
  Layer.mock(ProviderLatestVersions.ProviderLatestVersions)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({}),
  // Scope checks have their own tests; these calls run as a fully scoped client.
  Layer.succeed(RpcScopeAuthorization)((effect) => effect),
  // The shell stream's project side: no projects, no enrichment.
  Layer.mock(ProjectStore.ProjectStoreV2)({
    listShells: () => Effect.succeed([]),
    get: (projectId: string) => Effect.succeedSome({ projectId, deletedAt: null } as never),
  }),
  Layer.mock(ProjectService.ProjectService)({ getShell: () => Effect.succeedNone }),
);

const layerConfigSources = Layer.mergeAll(
  Keybindings.layer,
  ServerSettings.layer.pipe(
    Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
  ),
).pipe(Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)));

/** A `/ws` client of the real handlers; every response value lands in one queue. */
const makeWsClient = Effect.fn("makeWsClient")(function* () {
  const responses = yield* Queue.unbounded<unknown>();
  const browser = yield* ServerBrowser.ServerBrowser;
  const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
    ...WS_RPC_SERVER_OPTIONS,
    onFromServer: (response) =>
      response._tag === "Chunk"
        ? Effect.forEach(response.values, (value) => Queue.offer(responses, value), {
            discard: true,
          })
        : response._tag === "Exit" && response.exit._tag === "Success"
          ? Queue.offer(responses, response.exit.value)
          : response._tag === "Exit"
            ? Queue.offer(responses, { failed: response.exit })
            : Effect.void,
  }).pipe(
    Effect.provide(
      layerWsRpc(
        {
          sessionId: AuthSessionId.make("grid-test"),
          subject: "grid-test",
          method: "browser-session-cookie",
          scopes: [],
        },
        browser,
        () => Effect.void,
      ),
    ),
  );
  const request = (id: string, tag: string, payload: object) =>
    server.write(0, {
      _tag: "Request",
      id: RpcMessage.RequestId(id),
      tag,
      payload,
      headers: Headers.empty,
    } as never);
  const ack = (id: string) => server.write(0, { _tag: "Ack", requestId: RpcMessage.RequestId(id) });
  const interrupt = (id: string) =>
    server.write(0, { _tag: "Interrupt", requestId: RpcMessage.RequestId(id), interruptors: [] });
  return { responses, request, ack, interrupt };
});

const layerServices = HoustonLayoutWorkspaces.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerUnusedRpcServices,
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("layout-test")),
      }),
    ),
  ),
);

const withWs = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  fileSystemOverrides?: (fileSystem: FileSystem.FileSystem) => FileSystem.FileSystem,
  platform?: NodeJS.Platform,
) => {
  // A host check reads the platform from the context, so a test that fakes a Linux file reads it too.
  const platformLayer =
    platform === undefined ? Layer.empty : Layer.succeed(HostProcess.Platform, platform);
  const nodeLayers =
    fileSystemOverrides === undefined
      ? Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, platformLayer)
      : Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          platformLayer,
          // The override wraps the real file system so unrelated reads keep working.
          Layer.effect(
            FileSystem.FileSystem,
            Effect.map(FileSystem.FileSystem, fileSystemOverrides),
          ).pipe(Layer.provide(NodeServices.layer)),
        );
  return effect.pipe(
    Effect.provide(
      layerServices.pipe(
        Layer.provideMerge(layerConfigSources),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "houston-layout-ws-" }).pipe(
            Layer.provideMerge(nodeLayers),
          ),
        ),
      ),
    ),
    Effect.scoped,
  );
};

const tab = (threadId: string) => ({
  id: `tab-${threadId}`,
  content: {
    kind: "chat",
    target: { kind: "server", threadRef: { environmentId: "layout-test", threadId } },
  },
});

const workspace = (overrides: Record<string, unknown> = {}) => ({
  id: "w1",
  name: "Workspace w1",
  position: 0,
  columns: [
    {
      id: "col-1",
      width: 1,
      panes: [{ id: "pane-1", size: 1, activeTabId: "tab-t1", tabs: [tab("t1")] }],
    },
  ],
  pinnedAt: null,
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  revision: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

type Listed = ReadonlyArray<{ id: string; name: string }>;

const PLATFORM_UNDER_TEST: NodeJS.Platform = "linux";

describe("layout workspaces over /ws", () => {
  it.effect("reports the browser host sandbox setup over /ws", () =>
    withWs(
      Effect.gen(function* () {
        const client = yield* makeWsClient();
        yield* client.request("browser-host", WS_METHODS.houstonPreviewBrowserHost, {});
        const status = (yield* Queue.take(client.responses)) as {
          blocked: boolean;
          setupCommand: string;
        };
        assert.isTrue(status.blocked, JSON.stringify(status));
        assert.include(status.setupCommand, "houston browser setup");
      }),
      (fileSystem) => ({
        ...fileSystem,
        readFileString: (path, options) =>
          path === "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"
            ? Effect.succeed("1\n")
            : fileSystem.readFileString(path, options),
        exists: (path) =>
          path === "/etc/apparmor.d/houston-chrome-headless-shell"
            ? Effect.succeed(false)
            : fileSystem.exists(path),
      }),
      PLATFORM_UNDER_TEST,
    ),
  );

  it.effect("put, list, reorder, conflict and delete round-trip through the handlers", () =>
    withWs(
      Effect.gen(function* () {
        const client = yield* makeWsClient();
        yield* client.request("list-0", WS_METHODS.houstonLayoutWorkspacesList, {});
        const initial = (yield* Queue.take(client.responses)) as Listed;
        assert.lengthOf(initial, 1);

        yield* client.request("put-1", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace(),
          expectedRevision: 0,
        });
        const saved = (yield* Queue.take(client.responses)) as {
          status: string;
          workspace: { revision: number };
        };
        assert.deepInclude(saved, { status: "saved" });
        assert.equal(saved.workspace.revision, 1);

        yield* client.request("put-2", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace({ name: "Stale" }),
          expectedRevision: 0,
        });
        const conflict = (yield* Queue.take(client.responses)) as {
          status: string;
          current: { name: string; revision: number };
        };
        assert.equal(conflict.status, "conflict");
        assert.deepInclude(conflict.current, { name: "Workspace w1", revision: 1 });

        yield* client.request("reorder", WS_METHODS.houstonLayoutWorkspacesReorder, {
          workspaceIds: ["w1", initial[0]!.id],
        });
        const reordered = (yield* Queue.take(client.responses)) as Listed;
        assert.deepEqual(
          reordered.map((entry) => entry.id),
          ["w1", initial[0]!.id],
        );

        yield* client.request("delete-1", WS_METHODS.houstonLayoutWorkspacesDelete, {
          workspaceId: "w1",
        });
        assert.deepEqual(yield* Queue.take(client.responses), { deleted: true });
        yield* client.request("list-2", WS_METHODS.houstonLayoutWorkspacesList, {});
        const after = (yield* Queue.take(client.responses)) as Listed;
        assert.deepEqual(
          after.map((entry) => entry.id),
          [initial[0]!.id],
        );
      }),
    ),
  );

  it.effect("deleting the last workspace fails with a typed refusal naming the kind", () =>
    withWs(
      Effect.gen(function* () {
        const client = yield* makeWsClient();
        yield* client.request("list", WS_METHODS.houstonLayoutWorkspacesList, {});
        const [only] = (yield* Queue.take(client.responses)) as Listed;
        yield* client.request("delete", WS_METHODS.houstonLayoutWorkspacesDelete, {
          workspaceId: only!.id,
        });
        const response = yield* Queue.take(client.responses);
        assert.include(JSON.stringify(response), "last_workspace");
      }),
    ),
  );

  it.effect("the stream opens with a snapshot and then carries a later put", () =>
    withWs(
      Effect.gen(function* () {
        const watcher = yield* makeWsClient();
        const writer = yield* makeWsClient();
        yield* watcher.request("watch", WS_METHODS.houstonLayoutWorkspacesSubscribe, {});
        const snapshot = (yield* Queue.take(watcher.responses)) as {
          snapshot: { workspaces: Listed };
        };
        assert.lengthOf(snapshot.snapshot.workspaces, 1);
        // The server sends the next chunk only after the client acknowledges this one.
        yield* watcher.ack("watch");

        yield* writer.request("put", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace({ id: "w2", name: "Streamed", columns: [] }),
          expectedRevision: 0,
        });
        yield* Queue.take(writer.responses);
        const event = (yield* Queue.take(watcher.responses)) as {
          upserted: { id: string; name: string; revision: number };
        };
        assert.deepInclude(event.upserted, { id: "w2", name: "Streamed", revision: 1 });
        yield* watcher.interrupt("watch");
      }),
    ),
  );

  it.effect("the snapshot carries a subagent thread whose id is longer than a layout id", () =>
    withWs(
      Effect.gen(function* () {
        // The id the server mints for a provider subagent started inside a delegated task.
        const threadId =
          "thread:provider:claudeAgent:native-thread:provider-thread%3Aprovider%3AclaudeAgent%3Anative-thread%3Apending%253Arun%253Athread%253Athread%25253Adelegated-task%25253Acommand%2525253Amcp%2525253A198d45c5-4e2b-4b0a-a912-e367d4c6e59f%2525253Adelegate-task%2525253A04431ca0-bcc3-4bb6-bd7a-2da15d953d42%253Aordinal%253A1%3Aa2b10cdefbc075870";
        const client = yield* makeWsClient();
        yield* client.request("list", WS_METHODS.houstonLayoutWorkspacesList, {});
        const [first] = (yield* Queue.take(client.responses)) as Listed;
        yield* client.request("assign", WS_METHODS.houstonLayoutWorkspacesAssignThread, {
          environmentId: "layout-test",
          threadId,
          workspaceId: first!.id,
        });
        assert.deepInclude(yield* Queue.take(client.responses), { threadId });

        yield* client.request("put", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace({
            id: "w2",
            columns: [
              {
                id: "col-1",
                width: 1,
                panes: [
                  {
                    id: "pane-1",
                    size: 1,
                    activeTabId: "tab-sub",
                    tabs: [{ ...tab(threadId), id: "tab-sub" }],
                  },
                ],
              },
            ],
          }),
          expectedRevision: 0,
        });
        assert.deepInclude(yield* Queue.take(client.responses), { status: "saved" });

        yield* client.request("watch", WS_METHODS.houstonLayoutWorkspacesSubscribe, {});
        const event = (yield* Queue.take(client.responses)) as {
          snapshot: { memberships: ReadonlyArray<{ threadId: string; workspaceId: string }> };
        };
        assert.deepInclude(
          event.snapshot.memberships.map((membership) => membership.threadId),
          threadId,
        );
        yield* client.interrupt("watch");
      }),
    ),
  );

  it.effect("a name over the limit is refused before the handler runs", () =>
    withWs(
      Effect.gen(function* () {
        const client = yield* makeWsClient();
        yield* client.request("long", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace({ name: "x".repeat(121) }),
          expectedRevision: 0,
        });
        const response = (yield* Queue.take(client.responses)) as { failed?: unknown };
        assert.isDefined(response.failed);
        yield* client.request("list", WS_METHODS.houstonLayoutWorkspacesList, {});
        assert.lengthOf((yield* Queue.take(client.responses)) as Listed, 1);
      }),
    ),
  );

  it.effect("a layout over a bound is refused before the handler runs", () =>
    withWs(
      Effect.gen(function* () {
        const client = yield* makeWsClient();
        const columns = Array.from({ length: 25 }, (_, index) => ({
          id: `c${index}`,
          width: 0.1,
          panes: [{ id: `p${index}`, size: 1, activeTabId: null, tabs: [tab(`x${index}`)] }],
        }));
        yield* client.request("wide", WS_METHODS.houstonLayoutWorkspacesPut, {
          workspace: workspace({ columns }),
          expectedRevision: 0,
        });
        const response = (yield* Queue.take(client.responses)) as { failed?: unknown };
        assert.isDefined(response.failed);
      }),
    ),
  );
});
