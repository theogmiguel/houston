// An in-process environment for app render scenarios: a fetch stub for its HTTP API and a
// session that answers the shell, thread and config subscriptions from fixtures. Other RPCs
// stay pending so nothing retries on timers. Everything above the wire is the app's own.
import {
  AuthStandardClientScopes,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  ExecutionEnvironmentDescriptor,
  MessageId,
  PlanId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RuntimeRequestId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadBoundedSnapshot,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ServerConfig,
  type ServerSettings,
  ServerSettingsError,
  type ScheduledTask,
  type ServerProvider,
  ThreadId,
  TurnItemId,
  USAGE_CONTRACT_VERSION,
  WS_METHODS,
  WsRpcGroup,
  type VcsStatusStreamEvent,
  type OrchestrationProjectShell,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2Command,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
  type GitRunStackedActionInput,
  type PullRequestListEntry,
  type PullRequestListResult,
  type ReviewDiffPreviewInput,
  type ReviewDiffPreviewResult,
  type TerminalMetadataStreamEvent,
  type ThreadPullRequestLink,
  type ThreadTokenUsageSnapshot,
  type UsageBucket,
  type UsageSource,
  type UsageSummary,
  type UsageSummaryInput,
  type UsageThreadRow,
  UsageReadError,
  type HoustonProjectRepository,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
} from "@houston-app/contracts";
import type {
  ConnectionAttemptError,
  ConnectionCatalogEntry,
  EnvironmentConnectionLease,
  RouteCheck,
} from "@houston-app/client-runtime/connection";
import type { WsRpcProtocolClient } from "@houston-app/client-runtime/rpc";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@houston-app/shared/keybindings";
import { APP_VERSION } from "~/branding";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { HoustonLayoutThreadMembership } from "@houston-app/contracts/houston/layoutWorkspaces";
import type {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovals,
  WorkflowDefinitionFiles,
  WorkflowRunDetail,
  WorkflowRunsSnapshot,
} from "@houston-app/contracts";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { RpcSchema } from "effect/rpc";
import { vi } from "vite-plus/test";

// Every suite that installs this environment boots the whole app, which on a loaded machine has
// exceeded the default 15 s, and a test that runs out leaves its app mounted for the next ones.
// 60 s is the budget the render scenarios already give the same boot.
vi.setConfig({ testTimeout: 60_000 });

export const ENVIRONMENT_ID = EnvironmentId.make("environment-render");
export const PROJECT_ID = ProjectId.make("project-render");
/** The failure the fake raises when a workflow file cannot be read. */
class FakeWorkflowFileError extends Data.TaggedError("FakeWorkflowFileError")<{
  readonly message: string;
}> {}

const CODEX = ProviderInstanceId.make("codex");
const MODEL = { instanceId: CODEX, model: "gpt-5.4" };
const AT = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");

const descriptor = {
  environmentId: ENVIRONMENT_ID,
  label: "Render scenarios",
  platform: { os: "linux", arch: "x64" },
  // A matching version, since a mismatch adds an update banner a typical user never sees.
  serverVersion: APP_VERSION,
  orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
  capabilities: { repositoryIdentity: true },
};
const auth = {
  policy: "loopback-browser",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["browser-session-cookie"],
  sessionCookieName: "houston_session",
};

const serverConfig: ServerConfig = {
  ...Schema.decodeUnknownSync(ServerConfig)({
    environment: descriptor,
    auth,
    cwd: "/workspace/render",
    keybindingsConfigPath: "/workspace/.houston/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: CODEX,
        driver: "codex",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-03-17T19:12:28.000Z",
        models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
      },
    ],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/.houston/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {},
    threadSnapshotPagination: true,
    threadResumeCompletionMarker: true,
    shellResumeCompletionMarker: true,
  }),
  keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
};

const mutableProvider = (
  serverConfig.providers as unknown as Array<{ models: ServerProvider["models"] }>
)[0]!;
const defaultProviderModels = [...mutableProvider.models];
const defaultProviders = serverConfig.providers;

const project: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "render",
  workspaceRoot: "/workspace/render",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-03-17T19:12:28.000Z",
  updatedAt: "2026-03-17T19:12:28.000Z",
};
let projectTitle = project.title;
let projectPatch: Partial<OrchestrationProjectShell> = {};
let responseFixtures: Record<string, (input: never) => unknown> = {};

const base = (threadId: ThreadId, runId: RunId, id: string, ordinal: number) => ({
  id: TurnItemId.make(id),
  threadId,
  runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
});

function userItem(threadId: ThreadId, runId: RunId, id: string, ordinal: number, text: string) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "user_message",
    messageId: MessageId.make(id),
    text,
    attachments: [],
    inputIntent: "turn_start",
    createdBy: "user",
    creationSource: "web",
  } satisfies OrchestrationV2TurnItem;
}

export function assistantItem(
  threadId: ThreadId,
  runId: RunId,
  id: string,
  ordinal: number,
  text: string,
  streaming = false,
) {
  return {
    ...base(threadId, runId, id, ordinal),
    type: "assistant_message",
    messageId: MessageId.make(id),
    text,
    streaming,
    ...(streaming ? { status: "running" as const, completedAt: null } : {}),
  } satisfies OrchestrationV2TurnItem;
}

function run(threadId: ThreadId, id: RunId, ordinal: number, userMessageId: string) {
  return {
    id,
    threadId,
    ordinal,
    providerInstanceId: CODEX,
    modelSelection: MODEL,
    providerThreadId: null,
    userMessageId: MessageId.make(userMessageId),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: AT,
    startedAt: AT,
    completedAt: AT,
    checkpointId: null,
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
}

export interface FakeThread {
  /** Makes this a side chat of that thread. */
  readonly sideChatOf?: ThreadId;
  /** Pull requests the thread shell reports as linked. */
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink>;
  /** Makes this a provider subagent started by that thread. */
  readonly subagentOf?: ThreadId;
  readonly id: ThreadId;
  readonly title: string;
  /** The checked-out branch the shell reports; defaults to `main`. */
  readonly branch?: string;
  /** A worktree path the shell reports, which puts the thread in worktree mode. */
  readonly worktreePath?: string;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Runtime requests (pending questions, approvals) the thread projection reports. */
  readonly runtimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  /** Messages the thread projection reports beside its items. */
  readonly messages?: OrchestrationV2ThreadProjection["messages"];
  /** A plan the last run proposed and nobody has answered; the thread is in plan mode. */
  readonly proposedPlan?: string;
  /** Checkpoints the thread projection reports; the latest ready one is the pending change set. */
  readonly checkpoints?: ReadonlyArray<OrchestrationV2Checkpoint>;
  /** Reports a running provider session whose turns support native steering. */
  readonly supportsActiveSteering?: boolean;
  /** The active provider thread's context window usage, for the composer and details meters. */
  readonly contextUsage?: ThreadTokenUsageSnapshot;
}

/** The thread's latest run left these files changed: a ready checkpoint the composer summarises. */
export function withPendingChanges(
  thread: FakeThread,
  files: ReadonlyArray<{ path: string; additions: number; deletions: number }>,
): FakeThread {
  const latest = thread.runs.at(-1);
  if (latest === undefined) throw new Error(`thread ${thread.id} has no run to attach changes to`);
  const checkpoint: OrchestrationV2Checkpoint = {
    id: CheckpointId.make(`${thread.id}-checkpoint`),
    threadId: thread.id,
    scopeId: CheckpointScopeId.make(`${thread.id}-scope`),
    runId: latest.id,
    nodeId: NodeId.make(`${thread.id}-node`),
    parentCheckpointId: null,
    ordinalWithinScope: 1,
    appRunOrdinal: thread.runs.length,
    ref: CheckpointRef.make(`${thread.id}-ref`),
    status: "ready",
    files: files.map((file) => ({ ...file, kind: "modified" })),
    capturedAt: AT,
  };
  return { ...thread, checkpoints: [checkpoint] };
}

/** A thread of `turns` user prompts, each answered in markdown with a list and inline code. */
export function threadWithHistory(name: string, turns: number): FakeThread {
  const id = ThreadId.make(name);
  const runs: OrchestrationV2Run[] = [];
  const items: OrchestrationV2TurnItem[] = [];
  for (let turn = 0; turn < turns; turn++) {
    const runId = RunId.make(`${name}-run-${turn}`);
    runs.push(run(id, runId, turn + 1, `${name}-user-${turn}`));
    items.push(
      userItem(id, runId, `${name}-user-${turn}`, turn * 2, `${name}: question ${turn}`),
      assistantItem(
        id,
        runId,
        `${name}-assistant-${turn}`,
        turn * 2 + 1,
        `Answer ${turn} for ${name}.\n\n- checked \`Sidebar.tsx\`\n- ran the tests\n\n` +
          "The width is now `clamp(next, MIN_WIDTH, MAX_WIDTH)`, so the layout no longer jumps.",
      ),
    );
  }
  return { id, title: `Thread ${name}`, runs, items };
}

/** Every capability the projection reads, with native steering enabled. */
function fakeProviderCapabilities() {
  return {
    sessions: {
      supportsMultipleProviderThreadsPerSession: false,
      supportsModelSwitchInSession: true,
      supportsProviderSwitchingViaHandoff: false,
      supportsRuntimeModeSwitchInSession: true,
      pendingRequestsSurviveRestart: true,
    },
    threads: {
      canCreateEmptyThread: true,
      canReadThreadSnapshot: true,
      canRollbackThread: false,
      canForkThread: false,
      canForkFromTurn: false,
      canForkFromSubagentThread: false,
      exposesNativeThreadId: true,
    },
    turns: {
      exposesNativeTurnId: true,
      emitsTurnStarted: true,
      emitsTurnCompleted: true,
      supportsInterrupt: true,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: true,
      supportsQueuedMessages: true,
      terminalStatusQuality: "strong" as const,
    },
    streaming: {
      streamsAssistantText: true,
      streamsReasoning: false,
      streamsToolOutput: true,
      streamsPlanText: false,
      emitsMessageCompleted: true,
    },
    tools: {
      exposesToolItemIds: true,
      emitsToolStarted: true,
      emitsToolCompleted: true,
      emitsToolOutput: true,
      supportsMcpTools: false,
      supportsDynamicToolCallbacks: false,
    },
    approvals: {
      supportsCommandApproval: true,
      supportsFileReadApproval: false,
      supportsFileChangeApproval: false,
      supportsApplyPatchApproval: false,
      approvalsHaveNativeRequestIds: false,
      approvalCallbacksAreLiveOnly: true,
      approvalsCanOriginateFromSubagents: false,
    },
    planning: {
      emitsPlanUpdated: false,
      emitsTodoList: false,
      emitsProposedPlan: false,
      supportsStructuredQuestions: true,
      planDeltasHaveItemIds: false,
    },
    subagents: {
      supportsSubagents: false,
      exposesSubagentThreadIds: false,
      emitsSubagentLifecycle: false,
      canWaitForSubagents: false,
      canCloseSubagents: false,
      canForkSubagentThread: false,
    },
    context: {
      acceptsSystemContext: false,
      acceptsDeveloperContext: false,
      acceptsSyntheticUserContext: false,
      canGenerateSummaries: false,
      canConsumeHandoffSummaries: false,
      supportsDeltaHandoff: false,
      supportsFullThreadHandoff: false,
      maxRecommendedHandoffChars: null,
    },
    checkpointing: {
      appCanCheckpointFilesystem: false,
      supportsNestedCheckpointScopes: false,
      providerCanRollbackConversation: false,
      providerRollbackReturnsSnapshot: false,
      providerCanReadConversationSnapshot: false,
    },
    identity: {
      nativeThreadIds: "strong" as const,
      nativeTurnIds: "strong" as const,
      nativeItemIds: "strong" as const,
      nativeRequestIds: "weak" as const,
    },
    runtimePolicy: { enforcement: "client-boundary" as const },
  };
}

function shellOf(thread: FakeThread): OrchestrationV2ThreadShell {
  const latest = thread.runs.at(-1);
  return {
    id: thread.id,
    projectId: PROJECT_ID,
    title: thread.title,
    providerInstanceId: CODEX,
    modelSelection: MODEL,
    runtimeMode: "full-access",
    interactionMode: thread.proposedPlan === undefined ? "default" : "plan",
    branch: thread.branch ?? "main",
    worktreePath: thread.worktreePath ?? null,
    ...(thread.pullRequests ? { pullRequests: thread.pullRequests } : {}),
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: thread.sideChatOf ?? thread.subagentOf ?? thread.id,
      parentThreadId: thread.sideChatOf ?? thread.subagentOf ?? null,
      relationshipToParent: thread.subagentOf ? "subagent" : null,
      ...(thread.sideChatOf ? { sideChat: true } : {}),
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: thread.subagentOf ? "provider" : "web",
    latestRunId: latest?.id ?? null,
    activeRunId: null,
    // Idle reads as waiting on the user, which shows a per-second duration in the sidebar.
    status: latest ? "completed" : "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: AT,
    hasActionableProposedPlan: thread.proposedPlan !== undefined,
    itemCount: thread.items.length,
    visibleItemCount: thread.items.length,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: AT,
    deletedAt: null,
  };
}

/** The shell a subscription would see now: the fixture, or the last bump published for it. */
function currentShellOf(thread: FakeThread): OrchestrationV2ThreadShell {
  return publishedShells.get(thread.id) ?? shellOf(thread);
}

/**
 * Publishes one shell update for a thread, as the server does while a run streams (it bumps
 * the shell's timestamps and counts). The rail's section model reads the shell list, so this is
 * what a background status push costs it.
 */
export async function emitShellThreadUpdate(
  threadId: ThreadId,
  patch: Partial<OrchestrationV2ThreadShell>,
): Promise<void> {
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (!thread) throw new Error(`No fixture thread ${threadId}`);
  const next = { ...currentShellOf(thread), ...patch };
  publishedShells.set(thread.id, next);
  sequence += 1;
  const item = {
    kind: "thread.updated",
    sequence,
    location: "active",
    thread: next,
  } as OrchestrationV2ShellStreamItem;
  for (const queue of shellSubscribers) await Effect.runPromise(Queue.offer(queue, item));
}

function projectionOf(thread: FakeThread): OrchestrationV2ThreadProjection {
  const shell = shellOf(thread);
  const providerThreadId = thread.contextUsage
    ? ProviderThreadId.make(`${thread.id}-provider-thread`)
    : null;
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = thread.items.map(
    (item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: thread.id,
      sourceItemId: item.id,
      item,
    }),
  );
  return {
    thread: {
      id: shell.id,
      projectId: shell.projectId,
      title: shell.title,
      providerInstanceId: shell.providerInstanceId,
      modelSelection: shell.modelSelection,
      runtimeMode: shell.runtimeMode,
      interactionMode: shell.interactionMode,
      branch: shell.branch,
      worktreePath: shell.worktreePath,
      activeProviderThreadId: providerThreadId,
      lineage: shell.lineage,
      forkedFrom: null,
      createdBy: "user",
      creationSource: shell.creationSource,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: AT,
      deletedAt: null,
    },
    runs: [...thread.runs],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: thread.supportsActiveSteering
      ? [
          {
            id: ProviderSessionId.make(`${thread.id}-provider-session`),
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: CODEX,
            status: "running",
            cwd: "/workspace/render",
            model: MODEL.model,
            capabilities: fakeProviderCapabilities(),
            createdAt: AT,
            updatedAt: AT,
            lastError: null,
          },
        ]
      : [],
    providerThreads:
      providerThreadId === null
        ? []
        : [
            {
              id: providerThreadId,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: CODEX,
              providerSessionId: null,
              appThreadId: thread.id,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "active",
              firstRunOrdinal: 1,
              lastRunOrdinal: thread.runs.length,
              handoffIds: [],
              forkedFrom: null,
              contextUsage: thread.contextUsage ?? null,
              nativeMetadata: null,
              goal: null,
              createdAt: AT,
              updatedAt: AT,
            },
          ],
    providerTurns: [],
    runtimeRequests: [...(thread.runtimeRequests ?? [])],
    messages: [...(thread.messages ?? [])],
    plans:
      thread.proposedPlan === undefined
        ? []
        : [
            {
              id: PlanId.make(`${thread.id}-plan`),
              threadId: thread.id,
              runId: thread.runs.at(-1)?.id ?? null,
              nodeId: NodeId.make(`${thread.id}-node`),
              status: "active",
              kind: "proposed_plan",
              markdown: thread.proposedPlan,
            },
          ],
    turnItems: [...thread.items],
    checkpointScopes: [],
    checkpoints: [...(thread.checkpoints ?? [])],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems,
    updatedAt: AT,
  };
}

/** Commands the renderer dispatched; the fake records them without answering. */
export const dispatchedCommands: OrchestrationV2Command[] = [];

/** Source control actions the renderer started; the fake records them without answering. */
export const gitActionRequests: GitRunStackedActionInput[] = [];

// A small workspace the Files surface can browse; paths are relative to the project root.
const FAKE_PROJECT_FILES: ReadonlyMap<string, string> = new Map([
  [
    "README.md",
    "# Render workspace\n\nThe phone Files surface reads this file without writing it.\n",
  ],
  ["src/App.tsx", 'import { phone } from "./lib/phone";\n\nexport const app = phone();\n'],
  ["src/lib/phone.ts", 'export const phone = () => "phone";\n'],
]);
const FAKE_PROJECT_ENTRIES = [
  { path: "README.md", kind: "file" as const },
  { path: "src", kind: "directory" as const },
  { path: "src/App.tsx", kind: "file" as const },
  { path: "src/lib", kind: "directory" as const },
  { path: "src/lib/phone.ts", kind: "file" as const },
];

function parentDirectoryOf(path: string): string {
  const separator = path.lastIndexOf("/");
  return separator < 0 ? "" : path.slice(0, separator);
}

const FAKE_DIFF_PREVIEW = [
  "diff --git a/src/App.tsx b/src/App.tsx",
  "--- a/src/App.tsx",
  "+++ b/src/App.tsx",
  "@@ -1,3 +1,3 @@",
  ' import { phone } from "./lib/phone";',
  // A unified-diff context line for the blank source line is one space.
  " ",
  "-export const app = false;",
  "+export const app = phone();",
  "",
].join("\n");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// The primary environment fetches these on connect. The shell endpoint decodes with the
// JSON codec (manual decode path); the bounded endpoint decodes with the bare schema
// (HttpApiClient's own path) — match each so the socket fallback is never needed.
const encodeShellSnapshot = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellSnapshot));
const encodeThreadBoundedSnapshot = Schema.encodeSync(OrchestrationV2ThreadBoundedSnapshot);
const THREAD_BOUNDED_SNAPSHOT_PATH = /^\/api\/orchestration\/threads\/([^/]+)\/bounded$/;

// Keyed by thread id: a live thread subscription's queue, for pushing events to it.
const threadSubscribers = new Map<string, Queue.Queue<OrchestrationV2ThreadStreamItem>>();
// Live shell subscriptions, and the last shell published per thread: the server bumps a
// thread's shell while its run streams, and the stream carries each bump as `thread.updated`.
const shellSubscribers = new Set<Queue.Queue<OrchestrationV2ShellStreamItem>>();
const publishedShells = new Map<string, OrchestrationV2ThreadShell>();
let terminalMetadataSubscriber: Queue.Queue<TerminalMetadataStreamEvent> | null = null;
let threads: ReadonlyArray<FakeThread> = [];
let deletedThreadIds: ReadonlySet<string> = new Set();
let sequence = 1;
// Threads served a snapshot since the last install: only these can resume. Fixtures reuse
// thread ids across tests, and a client cursor from an earlier install must get a snapshot.
const servedThreadIds = new Set<string>();
let vcsStatusSubscriber: Queue.Queue<VcsStatusStreamEvent> | null = null;
let vcsStatusFixture: {
  readonly local: VcsStatusLocalResult;
  readonly remote: VcsStatusRemoteResult | null;
} | null = null;
let workspaceFilesFixture = false;
let projectRepositoriesFixture: ReadonlyArray<HoustonProjectRepository> | null = null;
let pullRequestListFixture: {
  readonly entries: ReadonlyArray<PullRequestListEntry>;
  readonly viewers?: Readonly<Record<string, string>>;
} | null = null;
let usageFixture: {
  readonly buckets: ReadonlyArray<UsageBucket>;
  readonly sources?: ReadonlyArray<UsageSource>;
  readonly threadRows?: ReadonlyArray<UsageThreadRow>;
  readonly error?: string;
} | null = null;

/** What the fake server answers the workflow calls with; null until a test installs it. */
export interface FakeWorkflows {
  readonly approvals: HoustonWorkflowApprovals;
  readonly snapshot: WorkflowRunsSnapshot;
  /** A run's detail by run id, as `workflows.get` returns it. */
  readonly runs: Readonly<Record<string, WorkflowRunDetail>>;
  /** A file's review by name, as `houston.workflow.approvalDetail` returns it. */
  readonly details: Readonly<Record<string, HoustonWorkflowApprovalDetail | "unreadable">>;
  readonly definition?: WorkflowDefinitionFiles;
}
let workflowsFixture: FakeWorkflows | null = null;
let scheduledTasksFixture: ReadonlyArray<ScheduledTask> | null = null;
// Subscriptions outlive a test, as the app keeps them warm, so a test that installs other
// workflow state sends it down the streams that are already open.
const workflowApprovalSubscribers = new Set<Queue.Queue<HoustonWorkflowApprovals>>();
const workflowRunSubscribers = new Set<Queue.Queue<WorkflowRunsSnapshot>>();
const scheduledTaskSubscribers = new Set<
  Queue.Queue<{ readonly tasks: ReadonlyArray<ScheduledTask> }>
>();
/** The workflow calls a person's clicks made, in order, as `{method, input}`. */
export const workflowCommands: Array<{ readonly method: string; readonly input: unknown }> = [];

/** Sends the approval list a changed file or a new request would produce to open subscriptions. */
export function publishWorkflowApprovals(approvals: HoustonWorkflowApprovals): void {
  if (workflowsFixture !== null) workflowsFixture = { ...workflowsFixture, approvals };
  for (const queue of workflowApprovalSubscribers) Effect.runSync(Queue.offer(queue, approvals));
}

/** A workflow call the fake refuses, the way the server refuses a request that is gone. */
let workflowFailure: { readonly method: string; readonly message: string } | null = null;
export function failWorkflowCommand(method: string, message: string): void {
  workflowFailure = { method, message };
}

/** Why the run an approval asked to start did not start, which the fake's next approve reports. */
let workflowStartProblem: string | null = null;
export function failWorkflowStart(message: string): void {
  workflowStartProblem = message;
}

const workflowCommand = (method: string) => (input: never) => {
  workflowCommands.push({ method, input });
  if (workflowFailure?.method === method) {
    return Effect.fail(new FakeWorkflowFileError({ message: workflowFailure.message }));
  }
  return Effect.succeed({
    changed: true,
    problems: [],
    ...(method === "approve" && workflowStartProblem !== null
      ? { startProblem: workflowStartProblem }
      : {}),
  });
};

const subscribe = <A>(first: ReadonlyArray<A>, register?: (queue: Queue.Queue<A>) => () => void) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<A>();
      yield* Queue.offerAll(queue, first);
      if (register) {
        const unregister = register(queue);
        yield* Effect.addFinalizer(() => Effect.sync(unregister));
      }
      return Stream.fromQueue(queue);
    }),
  );

// A copy each time: the app keeps a config whose reference did not change, and
// `advertiseCapabilities` edits the shared fixture in place.
const serverConfigSnapshot = () => ({
  version: 1 as const,
  type: "snapshot" as const,
  config: { ...serverConfig, environment: { ...serverConfig.environment } },
});
const serverConfigSubscribers = new Set<Queue.Queue<ReturnType<typeof serverConfigSnapshot>>>();

// A subscription made between two tests receives the capabilities of that moment, and the app
// keeps them: re-sending the snapshot when they change keeps every open subscription current.
const subscribeServerConfig = () =>
  subscribe([serverConfigSnapshot()], (queue) => {
    serverConfigSubscribers.add(queue);
    return () => serverConfigSubscribers.delete(queue);
  });

function publishServerConfig(): void {
  for (const queue of serverConfigSubscribers) {
    Effect.runSync(Queue.offer(queue, serverConfigSnapshot()));
  }
}

const handlers: Record<string, (input: never) => unknown> = {
  // Recorded for assertions; still unanswered, like every state-changing call.
  [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (input: never) => {
    const command = input as OrchestrationV2Command;
    dispatchedCommands.push(command);
    // A visit is a no-op side effect; answering it lets the thread's command queue drain.
    return command.type === "thread.visit" ? Effect.succeed({ sequence: 0 }) : Effect.never;
  },
  [WS_METHODS.subscribeTerminalMetadata]: () =>
    subscribe<TerminalMetadataStreamEvent>([{ type: "snapshot", terminals: [] }], (queue) => {
      terminalMetadataSubscriber = queue;
      return () => {
        if (terminalMetadataSubscriber === queue) terminalMetadataSubscriber = null;
      };
    }),
  [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
    subscribe<OrchestrationV2ShellStreamItem>(
      [
        {
          kind: "snapshot",
          snapshot: {
            schemaVersion: 1,
            snapshotSequence: sequence,
            projects: [{ ...project, ...projectPatch, title: projectTitle }],
            threads: threads.map(currentShellOf),
            archivedThreads: [],
          },
        },
        { kind: "synchronized" },
      ],
      (queue) => {
        shellSubscribers.add(queue);
        return () => {
          shellSubscribers.delete(queue);
        };
      },
    ),
  [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: {
    readonly threadId: ThreadId;
    readonly afterSequence?: number;
  }) => {
    const thread = threads.find((candidate) => candidate.id === input.threadId);
    if (!thread && deletedThreadIds.has(input.threadId)) {
      // A thread the shell never lists whose detail reports it deleted.
      const projection = projectionOf(threadWithHistory(input.threadId, 0));
      return subscribe<OrchestrationV2ThreadStreamItem>([
        {
          kind: "snapshot",
          snapshotSequence: sequence,
          projection: { ...projection, thread: { ...projection.thread, deletedAt: AT } },
        },
        { kind: "synchronized" },
      ]);
    }
    if (!thread) return Stream.never;
    // A resume at the current sequence (a resubscribe, such as the app issues when the window
    // becomes visible) has nothing to replay: answer like the real server's empty-gap case,
    // not with a fresh snapshot that would reset the client's history for no reason.
    const resumes =
      servedThreadIds.has(thread.id) &&
      input.afterSequence !== undefined &&
      input.afterSequence >= sequence;
    servedThreadIds.add(thread.id);
    const first: ReadonlyArray<OrchestrationV2ThreadStreamItem> = resumes
      ? [{ kind: "synchronized" }]
      : [
          { kind: "snapshot", snapshotSequence: sequence, projection: projectionOf(thread) },
          { kind: "synchronized" },
        ];
    return subscribe<OrchestrationV2ThreadStreamItem>(first, (queue) => {
      threadSubscribers.set(thread.id, queue);

      // A replaced subscription closes after its successor registers.
      return () => {
        if (threadSubscribers.get(thread.id) === queue) threadSubscribers.delete(thread.id);
      };
    });
  },
  [WS_METHODS.subscribeVcsStatus]: () =>
    subscribe<VcsStatusStreamEvent>(
      vcsStatusFixture === null
        ? []
        : [
            {
              _tag: "snapshot",
              local: vcsStatusFixture.local,
              remote: vcsStatusFixture.remote,
            },
          ],
      (queue) => {
        vcsStatusSubscriber = queue;
        return () => {
          if (vcsStatusSubscriber === queue) vcsStatusSubscriber = null;
        };
      },
    ),
  [WS_METHODS.houstonProjectsRepositoriesList]: (input: never) => {
    if (projectRepositoriesFixture === null) return Effect.never;
    const { projectId } = input as { readonly projectId: ProjectId };
    return Effect.succeed({
      projectId,
      repositories: projectRepositoriesFixture,
      ignored: [],
      notices: [],
    });
  },
  [WS_METHODS.pullRequestsList]: (input: never) => {
    if (pullRequestListFixture === null) return Effect.never;
    const { state } = input as { state: "all" | "open" | "closed" | "merged" };
    const entries = pullRequestListFixture.entries.filter(
      (entry) => state === "all" || entry.state === state,
    );
    return Effect.succeed({
      viewers: pullRequestListFixture.viewers ?? {},
      providers: [],
      entries,
      errors: [],
      truncated: false,
      nextCursors: {},
    } satisfies PullRequestListResult);
  },
  [WS_METHODS.serverGetUsageSummary]: (input: never) => {
    if (usageFixture === null) return Effect.never;
    const window = input as UsageSummaryInput;
    if (usageFixture.error !== undefined) {
      return Effect.fail(new UsageReadError({ reason: "scanFailed", detail: usageFixture.error }));
    }
    const threadRows = window.threadBreakdown ? usageFixture.threadRows : undefined;
    const providers = [...new Set(usageFixture.buckets.map((bucket) => bucket.provider))];
    return Effect.succeed({
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt: "2026-03-17T19:12:28.000Z",
      timeZone: window.timeZone,
      sinceDay: window.sinceDay,
      untilDay: window.untilDay,
      buckets: usageFixture.buckets,
      sources: (
        usageFixture.sources ??
        providers.map((provider) => ({
          fingerprint: {
            hostId: "fake-host",
            provider,
            resolvedHomePath: `/workspace/.${provider}`,
            volumeId: "fake-volume",
          },
          status: "ok" as const,
          scannedFiles: 1,
          skippedFiles: 0,
          malformedRecords: 0,
          distinctSessions: 1,
          message: null,
        }))
      ).map((source, breakdownKey) =>
        threadRows === undefined ? source : { ...source, breakdownKey },
      ),
      ...(threadRows === undefined ? {} : { threadRows }),
      pricing: { status: "unavailable", source: "test", fetchedAt: null, knownModels: 0 },
      scanDurationMs: 0,
      ...(window.modelFilter === undefined ? {} : { modelFilter: window.modelFilter }),
    } satisfies UsageSummary);
  },
  [WS_METHODS.projectsListEntries]: (input: never) => {
    if (!workspaceFilesFixture) return Effect.never;
    const { directoryPath = "" } = input as { directoryPath?: string };
    return Effect.succeed({
      entries: FAKE_PROJECT_ENTRIES.filter(
        (entry) => parentDirectoryOf(entry.path) === directoryPath,
      ),
      truncated: false,
    });
  },
  [WS_METHODS.projectsReadFile]: (input: never) => {
    if (!workspaceFilesFixture) return Effect.never;
    const { relativePath } = input as { relativePath: string };
    const contents = FAKE_PROJECT_FILES.get(relativePath);
    if (contents === undefined) {
      return Effect.succeed({
        relativePath,
        contents: "",
        byteLength: 0,
        truncated: false,
        revision: "missing",
        exists: false,
      });
    }
    return Effect.succeed({
      relativePath,
      contents,
      byteLength: new TextEncoder().encode(contents).byteLength,
      truncated: false,
      revision: "revision-1",
      exists: true,
    });
  },
  [WS_METHODS.reviewGetDiffPreview]: (input: never) => {
    if (!workspaceFilesFixture) return Effect.never;
    const { cwd } = input as ReviewDiffPreviewInput;
    const preview: ReviewDiffPreviewResult = {
      cwd,
      generatedAt: AT,
      sources: [
        {
          id: "phone-changes",
          kind: "branch-range",
          title: "Changes",
          baseRef: "main",
          headRef: "feature/phone",
          diff: FAKE_DIFF_PREVIEW,
          diffHash: "phone-diff-1",
          truncated: false,
          files: [{ path: "src/App.tsx", previousPath: null, additions: 1, deletions: 1 }],
        },
      ],
    };
    return Effect.succeed(preview);
  },
  [WS_METHODS.gitRunStackedAction]: (input: never) => {
    if (workspaceFilesFixture) gitActionRequests.push(input as GitRunStackedActionInput);
    return Stream.never;
  },
  // The Git menu refreshes status before it opens; leaving it pending blocks later VCS commands.
  [WS_METHODS.vcsRefreshStatus]: () =>
    vcsStatusFixture === null
      ? Effect.never
      : Effect.succeed({
          ...vcsStatusFixture.local,
          ...(vcsStatusFixture.remote ?? {
            hasUpstream: false,
            aheadCount: 0,
            behindCount: 0,
            pr: null,
          }),
        }),
  [WS_METHODS.subscribeServerConfig]: () => subscribeServerConfig(),
  [WS_METHODS.serverUpdateSettings]: (input: never) => {
    if (settingsFixture === null) return Effect.never;
    const { patch } = input as { readonly patch: Partial<ServerSettings> };
    settingsFixture.writes.push(patch);
    if (settingsFixture.failure !== null) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath: settingsFixture.failure,
          operation: "write-file",
        }),
      );
    }
    // A new object, so subscribers see that the settings changed.
    const config = serverConfig as { settings: ServerSettings };
    config.settings = { ...config.settings, ...patch } as ServerSettings;
    publishServerConfig();
    return Effect.succeed(config.settings);
  },
  [WS_METHODS.scheduledTasksSubscribe]: () =>
    subscribe(scheduledTasksFixture === null ? [] : [{ tasks: scheduledTasksFixture }], (queue) => {
      scheduledTaskSubscribers.add(queue);
      return () => scheduledTaskSubscribers.delete(queue);
    }),
  [WS_METHODS.workflowsSubscribe]: () =>
    subscribe(workflowsFixture === null ? [] : [workflowsFixture.snapshot], (queue) => {
      workflowRunSubscribers.add(queue);
      return () => workflowRunSubscribers.delete(queue);
    }),
  [WS_METHODS.houstonWorkflowApprovalsSubscribe]: () =>
    subscribe(workflowsFixture === null ? [] : [workflowsFixture.approvals], (queue) => {
      workflowApprovalSubscribers.add(queue);
      return () => workflowApprovalSubscribers.delete(queue);
    }),
  [WS_METHODS.workflowsGet]: (input: never) => {
    const detail = workflowsFixture?.runs[(input as { readonly runId: string }).runId];
    return detail === undefined ? Effect.never : Effect.succeed(detail);
  },
  [WS_METHODS.houstonWorkflowApprovalDetail]: (input: never) => {
    const detail = workflowsFixture?.details[(input as { readonly name: string }).name];
    if (detail === undefined) return Effect.never;
    return detail === "unreadable"
      ? Effect.fail(
          new FakeWorkflowFileError({ message: "ENOENT: the file is not in the workflows folder" }),
        )
      : Effect.succeed(detail);
  },
  // Answered even before a test installs workflows: a query left pending would stay pending in
  // the app's warm cache for the tests that follow.
  [WS_METHODS.workflowsGetDefinition]: () =>
    Effect.succeed(
      workflowsFixture?.definition ?? {
        directory: "",
        single: false,
        revision: 0,
        problem: null,
        files: [],
        problems: [],
      },
    ),
  [WS_METHODS.houstonWorkflowApprove]: workflowCommand("approve"),
  [WS_METHODS.houstonWorkflowDeny]: workflowCommand("deny"),
  [WS_METHODS.houstonWorkflowRevoke]: workflowCommand("revoke"),
  [WS_METHODS.houstonWorkflowSetEnabled]: workflowCommand("setEnabled"),
  [WS_METHODS.workflowsResume]: workflowCommand("resume"),
  [WS_METHODS.workflowsCancel]: workflowCommand("cancel"),
  [WS_METHODS.workflowsAnswer]: workflowCommand("answer"),
};

// Unanswered calls stay pending, like a server that has not replied yet.
const client = new Proxy(handlers, {
  get: (target, method: string) =>
    responseFixtures[method] ??
    target[method] ??
    (() => {
      const rpc = WsRpcGroup.requests.get(method);
      return rpc && RpcSchema.isStreamSchema(rpc.successSchema) ? Stream.never : Effect.never;
    }),
});

const session: EnvironmentConnectionLease["session"] = {
  client: client as unknown as WsRpcProtocolClient,
  initialConfig: Effect.succeed(serverConfig),
  subscribeServerConfig: () => subscribeServerConfig(),
  ready: Effect.void,
  probe: Effect.void,
  inboundFrames: Effect.succeed(0),
  closed: Effect.never,
};

/** Stands in for client-runtime's ConnectionDriver: every connection opens the session above. */
export const fakeDriver = {
  connect: (
    entry: ConnectionCatalogEntry,
  ): Effect.Effect<EnvironmentConnectionLease, ConnectionAttemptError, Scope.Scope> =>
    Effect.succeed({
      prepared: {
        environmentId: ENVIRONMENT_ID,
        label: descriptor.label,
        httpBaseUrl: window.location.origin,
        socketUrl: window.location.origin.replace(/^http/, "ws"),
        httpAuthorization: null,
        target: entry.target,
      },
      session,
    }),
  preflight: () => Effect.succeed(true),
  checkHost: () => Effect.succeed<RouteCheck>("unchecked"),
};
export type FakeDriver = typeof fakeDriver;

const realFetch = globalThis.fetch;
const encodedDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor)(
  Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(descriptor),
);

/**
 * The workspace assignments the layout server would hold for the installed threads: each goes to
 * `workspaceId`, a subagent follows its parent, and a side chat has none.
 */
export function fakeThreadMemberships(
  workspaceId: string,
): ReadonlyArray<HoustonLayoutThreadMembership> {
  return threads
    .filter((thread) => thread.sideChatOf === undefined)
    .map((thread) => ({
      environmentId: ENVIRONMENT_ID,
      threadId: thread.id,
      workspaceId,
      parentThreadId: thread.subagentOf ?? null,
      railPosition: null,
    }));
}

/**
 * Serves the environment's HTTP API and these threads until disposed. `deletedThreadIds` names
 * threads that are absent from the shell and whose detail reports them deleted.
 */
export function installFakeEnvironment(
  fixtures: ReadonlyArray<FakeThread>,
  options: {
    readonly deletedThreadIds?: ReadonlyArray<string>;
    readonly projectTitle?: string;
    /** Where the server keeps scratch folders; without one, No project is unavailable. */
    readonly scratchWorkspaceRoot?: string;
    /** The default provider's plan limits, for the usage bars. */
    readonly usageLimits?: ServerProvider["usageLimits"];
    /** Fields of the fixture project to replace, such as its scripts. */
    readonly project?: Partial<OrchestrationProjectShell>;
    /** Answers for individual RPCs by method name, ahead of the built-in handlers. */
    readonly responses?: Record<string, (input: never) => unknown>;
    readonly providerModels?: ServerProvider["models"];
    /** Replaces the server's providers, the signed-in Codex by default. */
    readonly providers?: ReadonlyArray<ServerProvider>;
    /** Serves a small workspace through the Files, diff and git RPCs. */
    readonly workspaceFiles?: boolean;
    /** The checkout status every VCS subscription reports until disposed. */
    readonly vcsStatus?: {
      readonly local: VcsStatusLocalResult;
      readonly remote: VcsStatusRemoteResult | null;
    };
    /** The repositories the project covers, for the composer's worktree choice. */
    readonly repositories?: ReadonlyArray<HoustonProjectRepository>;
    /** Composed rows the pull request list answers with; every state reads the same rows. */
    readonly pullRequests?: {
      readonly entries: ReadonlyArray<PullRequestListEntry>;
      /** Host to viewer login, so the authored involvement filter keeps the rows. */
      readonly viewers?: Readonly<Record<string, string>>;
    };
    /** What the workflow calls answer with. */
    readonly workflows?: FakeWorkflows;
    /** The scheduled tasks the server lists; the call stays unanswered when omitted. */
    readonly scheduledTasks?: ReadonlyArray<ScheduledTask>;
    /** A composed usage summary: the fake echoes the asked window around these buckets. */
    readonly usage?: {
      readonly buckets: ReadonlyArray<UsageBucket>;
      readonly sources?: ReadonlyArray<UsageSource>;
      /** Sent only when asked for, with `breakdownKey` set to each source's position. */
      readonly threadRows?: ReadonlyArray<UsageThreadRow>;
      /** Fails every usage read with this detail. */
      readonly error?: string;
    };
  } = {},
): Disposable {
  threads = fixtures;
  servedThreadIds.clear();
  publishedShells.clear();
  dispatchedCommands.length = 0;
  gitActionRequests.length = 0;
  deletedThreadIds = new Set(options.deletedThreadIds ?? []);
  projectTitle = options.projectTitle ?? project.title;
  projectPatch = options.project ?? {};
  responseFixtures = options.responses ?? {};
  vcsStatusFixture = options.vcsStatus ?? null;
  workspaceFilesFixture = options.workspaceFiles === true;
  projectRepositoriesFixture = options.repositories ?? null;
  pullRequestListFixture = options.pullRequests ?? null;
  usageFixture = options.usage ?? null;
  workflowsFixture = options.workflows ?? null;
  scheduledTasksFixture = options.scheduledTasks ?? null;
  workflowCommands.length = 0;
  workflowFailure = null;
  workflowStartProblem = null;
  if (scheduledTasksFixture !== null) {
    for (const queue of scheduledTaskSubscribers) {
      Effect.runSync(Queue.offer(queue, { tasks: scheduledTasksFixture }));
    }
  }
  if (workflowsFixture !== null) {
    for (const queue of workflowRunSubscribers) {
      Effect.runSync(Queue.offer(queue, workflowsFixture.snapshot));
    }
    for (const queue of workflowApprovalSubscribers) {
      Effect.runSync(Queue.offer(queue, workflowsFixture.approvals));
    }
  }
  Object.assign(serverConfig, {
    scratchWorkspaceRoot: options.scratchWorkspaceRoot,
    providers:
      options.providers ??
      (options.usageLimits
        ? defaultProviders.map((provider) => ({ ...provider, usageLimits: options.usageLimits }))
        : defaultProviders),
  });
  if (options.usageLimits) publishServerConfig();
  const models = options.providerModels ?? defaultProviderModels;
  mutableProvider.models = [...models];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin) return realFetch(input, init);
    if (url.pathname === "/.well-known/houston/environment") return json(encodedDescriptor);
    if (url.pathname === "/api/auth/session") {
      return json({
        authenticated: true,
        auth,
        scopes: AuthStandardClientScopes,
        sessionMethod: "browser-session-cookie",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
    if (url.pathname === "/api/orchestration/shell") {
      return json(
        encodeShellSnapshot({
          schemaVersion: 1,
          snapshotSequence: sequence,
          projects: [{ ...project, ...projectPatch, title: projectTitle }],
          threads: threads.map(currentShellOf),
          archivedThreads: [],
        }),
      );
    }
    const boundedMatch = THREAD_BOUNDED_SNAPSHOT_PATH.exec(url.pathname);
    if (boundedMatch) {
      const threadId = ThreadId.make(decodeURIComponent(boundedMatch[1]!));
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (!thread) return json({}, 404);
      return json(
        encodeThreadBoundedSnapshot({
          snapshotSequence: sequence,
          projection: projectionOf(thread),
          historyCursor: null,
          hasMoreHistory: false,
          latestLocalTurnOrdinal: thread.items.at(-1)?.ordinal ?? null,
        }),
      );
    }
    // Other endpoints fall back to the socket, which serves the same fixtures.
    if (/^\/(api|oauth|\.well-known)\//.test(url.pathname)) return json({}, 404);
    return realFetch(input, init);
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = realFetch;
      threads = [];
      servedThreadIds.clear();
      publishedShells.clear();
      shellSubscribers.clear();
      deletedThreadIds = new Set();
      projectTitle = project.title;
      projectPatch = {};
      responseFixtures = {};
      vcsStatusFixture = null;
      workspaceFilesFixture = false;
      projectRepositoriesFixture = null;
      pullRequestListFixture = null;
      usageFixture = null;
      workflowsFixture = null;
      scheduledTasksFixture = null;
      workflowCommands.length = 0;
      workflowFailure = null;
      workflowStartProblem = null;
      gitActionRequests.length = 0;
      mutableProvider.models = [...defaultProviderModels];
    },
  };
}

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>["event"];

export async function emitTerminalMetadata(event: TerminalMetadataStreamEvent): Promise<void> {
  if (terminalMetadataSubscriber === null) throw new Error("No terminal metadata subscription");
  await Effect.runPromise(Queue.offer(terminalMetadataSubscriber, event));
}

/** Whether the app holds a live subscription to the thread, so events reach it. */
export function isThreadSubscribed(threadId: ThreadId): boolean {
  return threadSubscribers.has(threadId);
}

/** Folds a run or turn-item event into the fixture's thread, so a resubscribe's snapshot
 * (sent on every subscribeThread call, including a window-visible resubscribe) carries it too. */
function applyThreadEvent(threadId: ThreadId, event: Pick<ThreadEvent, "type" | "payload">): void {
  const thread = threads.find((candidate) => candidate.id === threadId);
  if (!thread) return;
  const upsert = <T extends { readonly id: string }>(list: ReadonlyArray<T>, entry: T) =>
    list.some((existing) => existing.id === entry.id)
      ? list.map((existing) => (existing.id === entry.id ? entry : existing))
      : [...list, entry];
  let next: FakeThread | undefined;
  if (event.type === "run.created") {
    next = { ...thread, runs: upsert(thread.runs, event.payload as OrchestrationV2Run) };
  } else if (event.type === "turn-item.updated") {
    next = { ...thread, items: upsert(thread.items, event.payload as OrchestrationV2TurnItem) };
  }
  if (next) threads = threads.map((candidate) => (candidate === thread ? next : candidate));
}

/** Delivers one domain event, such as a run or turn-item update, to the thread's subscription. */
export async function emitThreadEvent(
  threadId: ThreadId,
  event: Pick<ThreadEvent, "type" | "payload">,
): Promise<void> {
  const queue = threadSubscribers.get(threadId);
  if (!queue) throw new Error(`No live subscription for ${threadId}`);
  applyThreadEvent(threadId, event);
  sequence += 1;
  await Effect.runPromise(
    Queue.offer(queue, {
      kind: "event",
      sequence,
      event: { ...event, id: EventId.make(`event-${sequence}`), threadId, occurredAt: AT },
    } as OrchestrationV2ThreadStreamItem),
  );
}

/**
 * The fake environment advertises no uploads, and a composer that cannot attach rejects every
 * dropped file. Call after `installFakeEnvironment`; disposing restores the fetch it wrapped.
 */
export function advertiseFileUploads(maxUploadBytes = 10 * 1024 * 1024): Disposable {
  return advertiseCapabilities({
    attachmentUploads: true,
    fileAttachments: { maxUploadBytes },
  });
}

/**
 * Adds `extra` to the capabilities the fake environment advertises. Call after
 * `installFakeEnvironment`; disposing restores the fetch it wrapped.
 */
export function advertiseCapabilities(extra: Record<string, unknown>): Disposable {
  const baseFetch = globalThis.fetch;
  const capabilities = { ...descriptor.capabilities, ...extra };
  // The server config carries its own decoded descriptor; the HTTP route serves one encoded at
  // load, so it is patched in flight.
  const configEnvironment = serverConfig.environment as { capabilities: object };
  const baseConfigCapabilities = configEnvironment.capabilities;
  configEnvironment.capabilities = capabilities;
  publishServerConfig();
  globalThis.fetch = async (input, init) => {
    const response = await baseFetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname !== "/.well-known/houston/environment") return response;
    const encoded = (await response.json()) as Record<string, unknown>;
    return Response.json({ ...encoded, capabilities });
  };
  return {
    [Symbol.dispose]: () => {
      globalThis.fetch = baseFetch;
      configEnvironment.capabilities = baseConfigCapabilities;
      publishServerConfig();
    },
  };
}

let settingsFixture: {
  readonly writes: Array<Partial<ServerSettings>>;
  failure: string | null;
} | null = null;

/**
 * Serves `settings` over the defaults and takes writes until disposed. `writes` records every
 * patch; `fail` makes later writes fail naming that path.
 */
export function advertiseServerSettings(
  settings: Partial<ServerSettings>,
  extra: { readonly managedPolicy?: ServerConfig["managedPolicy"] } = {},
) {
  const config = serverConfig as { settings: ServerSettings; managedPolicy?: unknown };
  const base = config.settings;
  config.settings = { ...base, ...settings };
  if (extra.managedPolicy) config.managedPolicy = extra.managedPolicy;
  const fixture = { writes: [] as Array<Partial<ServerSettings>>, failure: null as string | null };
  settingsFixture = fixture;
  publishServerConfig();
  return {
    writes: fixture.writes,
    fail(path: string) {
      fixture.failure = path;
    },
    [Symbol.dispose]: () => {
      settingsFixture = null;
      config.settings = base;
      delete config.managedPolicy;
      publishServerConfig();
    },
  };
}

export function runningRun(threadId: ThreadId, id: string, ordinal: number, userMessageId: string) {
  return {
    ...run(threadId, RunId.make(id), ordinal, userMessageId),
    status: "running" as const,
    completedAt: null,
  };
}

/**
 * A thread with one pending question: a user-input request and the item that carries its
 * questions, as the provider adapter reports them while a run waits for an answer.
 */
export function threadWithPendingQuestion(name: string): FakeThread {
  const history = threadWithHistory(name, 1);
  const id = ThreadId.make(name);
  const runId = RunId.make(`${name}-run-0`);
  const requestId = RuntimeRequestId.make(`${name}-question`);
  const item = {
    ...base(id, runId, `${name}-question-item`, 10),
    status: "running" as const,
    type: "user_input_request",
    requestId,
    questions: [
      {
        id: "q1",
        header: "Fixture",
        question: "Should this fixture prefer strict schemas or UI flexibility?",
        options: [
          { label: "Strict schemas (Recommended)", description: "Prefer strict schemas" },
          { label: "UI flexibility", description: "Prefer UI flexibility" },
        ],
      },
    ],
  } satisfies OrchestrationV2TurnItem;
  const request = {
    id: requestId,
    nodeId: NodeId.make(`${name}-node`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability: {
      type: "live",
      providerSessionId: ProviderSessionId.make(`${name}-session`),
    },
    createdAt: AT,
    resolvedAt: null,
  } satisfies OrchestrationV2RuntimeRequest;
  return { ...history, items: [...history.items, item], runtimeRequests: [request] };
}

/**
 * A thread with one pending command approval: the runtime request and the item that carries
 * its prompt, as the provider adapter reports them while a run waits for a decision.
 */
export function threadWithPendingApproval(name: string): FakeThread {
  const history = threadWithHistory(name, 1);
  const id = ThreadId.make(name);
  const runId = RunId.make(`${name}-run-0`);
  const requestId = RuntimeRequestId.make(`${name}-approval`);
  const item = {
    ...base(id, runId, `${name}-approval-item`, 10),
    status: "running" as const,
    type: "approval_request",
    requestId,
    requestKind: "command",
    prompt: "pnpm install --frozen-lockfile",
  } satisfies OrchestrationV2TurnItem;
  const request = {
    id: requestId,
    nodeId: NodeId.make(`${name}-node`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: {
      type: "live",
      providerSessionId: ProviderSessionId.make(`${name}-session`),
    },
    createdAt: AT,
    resolvedAt: null,
  } satisfies OrchestrationV2RuntimeRequest;
  return { ...history, items: [...history.items, item], runtimeRequests: [request] };
}

export { userItem };

export async function emitVcsStatus(event: VcsStatusStreamEvent): Promise<void> {
  if (vcsStatusSubscriber === null) throw new Error("No VCS status subscription");
  await Effect.runPromise(Queue.offer(vcsStatusSubscriber, event));
}
