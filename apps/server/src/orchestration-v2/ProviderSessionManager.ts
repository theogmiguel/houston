import { AgentScope } from "@houston-app/shared/AgentScope";
import * as KeyedLock from "@houston-app/shared/KeyedLock";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import {
  DEFAULT_AGENT_MEMORY_LIMIT,
  DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER,
  isOrchestrationV2WorkActive,
  ModelSelection,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2RestartCancelledBackgroundWork,
  type OrchestrationV2TurnItem,
  OrchestrationV2RuntimeRequest,
  ProviderInstanceId,
  PROVIDER_DISPLAY_NAMES,
  ProviderSessionId,
  type ServerSettings as ServerSettingsType,
  ThreadId,
  type ProviderThreadId,
  type ProviderTurnId,
} from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { normalizeModelMetricLabel } from "../observability/Attributes.ts";
import {
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../observability/Metrics.ts";
import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as TraceContext from "../houston/observability/TraceContext.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as McpProviderSessions from "@houston-app/provider-core/server/McpProviderSessions";
import {
  EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  type McpProviderSessionTools,
} from "@houston-app/provider-core/server/mcpSession";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { agentTools, resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import { withOAuthUpstreamProxy } from "../houston/mcpOAuth/session.ts";
import { readAccess, readRefresh } from "../houston/mcpOAuth/storage.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "../mcp/mcpEnvironmentReferences.ts";
import { readLoginShellVariables } from "../os-jank.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as InferenceGateway from "@houston-app/provider-core/server/inferenceGateway";
import type { InferenceServerId } from "@houston-app/contracts/houston/inference";
import * as InferenceGatewayCredentials from "../houston/inference/InferenceGatewayCredentials.ts";
import * as EventSink from "./EventSink.ts";
import { writeLostBackgroundWork } from "../houston/lostBackgroundWork.ts";
import { compactLabel } from "./RestartBackgroundNote.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderAdapter from "@houston-app/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@houston-app/provider-core/server/failure";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { HoustonReadOnlyThreads, mayHoldHoustonTools } from "../houston/sideThreads.ts";

/** A session whose provider cannot restore its conversation after a restart stays alive this long. */
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;
/** Past adapters' own 10 s stop fallbacks, so they settle first when the provider answers at all. */
export const PROVIDER_INTERRUPT_TIMEOUT_MS = 15 * 1000;
/**
 * Longest a turn may stay in provider retries, beyond the waits the provider states, before it is
 * stopped as failed. Some providers wait for the network without limit; recovered retries take minutes.
 */
export const PROVIDER_RETRY_BUDGET_MS = 10 * 60 * 1000;

const busyTurnPrefix = (providerThreadId: ProviderThreadId) => `${providerThreadId}#`;
const busyTurnKey = (providerThreadId: ProviderThreadId, runOrdinal: number) =>
  `${busyTurnPrefix(providerThreadId)}${runOrdinal}`;
const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;
/** Suggestions outlive their sessions, so keep only the most recently updated threads. */
const MAX_PROMPT_SUGGESTIONS = 256;
const WORKING_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

const encodeToolsKey = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "tools_changed",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

export class ProviderSessionOpenError extends Schema.TaggedError<ProviderSessionOpenError>()(
  "ProviderSessionOpenError",
  {
    instanceId: ProviderInstanceId,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open provider instance ${this.instanceId} session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionLookupError extends Schema.TaggedError<ProviderSessionLookupError>()(
  "ProviderSessionLookupError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to look up provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionCloseError extends Schema.TaggedError<ProviderSessionCloseError>()(
  "ProviderSessionCloseError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionReleaseError extends Schema.TaggedError<ProviderSessionReleaseError>()(
  "ProviderSessionReleaseError",
  {
    providerSessionId: ProviderSessionId,
    reason: ProviderSessionReleaseReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to release provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionActivityError extends Schema.TaggedError<ProviderSessionActivityError>()(
  "ProviderSessionActivityError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to update provider session activity for ${this.providerSessionId}.`;
  }
}

export const ProviderSessionManagerV2Error = Schema.Union([
  ProviderSessionOpenError,
  ProviderWorkspaceMissingError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
]);
export type ProviderSessionManagerV2Error = typeof ProviderSessionManagerV2Error.Type;

export interface ProviderSessionManagerV2Shape {
  readonly shutdown: Effect.Effect<void>;
  readonly open: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly initialProviderItemIdentityVersion?: 2;
  }) => Effect.Effect<
    ProviderAdapter.ProviderAdapterV2SessionRuntime,
    ProviderSessionManagerV2Error
  >;
  readonly get: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<
    Option.Option<ProviderAdapter.ProviderAdapterV2SessionRuntime>,
    ProviderSessionManagerV2Error
  >;
  readonly isLive: (providerSessionId: ProviderSessionId) => Effect.Effect<boolean>;
  readonly close: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly closeInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly detach: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly detail?: string;
    readonly revokeMcpCredential?: boolean;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /**
   * Releases the session unless, at the moment of removal, a turn of a provider thread outside
   * `ownProviderThreadIds` is busy on it. Checked atomically with turn starts. Succeeds with
   * whether it was released.
   */
  readonly releaseUnlessBusy: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly ownProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<boolean, ProviderSessionManagerV2Error>;
  /**
   * Other threads with a run or background work on this session's shared process; empty when
   * it serves one thread.
   */
  readonly otherWorkingThreads: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<ReadonlyArray<ThreadId>>;
  /** The thread's latest predicted next prompt, then each replacement. */
  readonly subscribePromptSuggestion: (
    threadId: ThreadId,
  ) => Stream.Stream<OrchestrationV2PromptSuggestion>;
}

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("@houston-app/cli/orchestration-v2/ProviderSessionManager/ProviderSessionManagerV2") {}

interface LiveSessionEntry {
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /** Scope revocation to recorded credential ids so superseded sessions cannot revoke replacements opened before detach. */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly exposedRuntime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly eventSubscribers: Ref.Ref<
    ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
  >;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  /** Done once `scope` has run the adapter's finalizers; ends the event pump. */
  readonly scopeClosed: Deferred.Deferred<void>;
  readonly idleGeneration: number;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<void, never> | null;
  readonly pinnedSinceMs: number | null;
  readonly idleThreadUnloads: ReadonlyMap<ThreadId, IdleThreadUnload>;
  /** Each attached thread's trace context as of its latest open; shared by every copy of the entry. */
  readonly traceContextByThread: Map<ThreadId, TraceContext.TraceContext>;
  /** Turns a caller asked to stop; shared by every copy of the entry. */
  readonly stopRequestedTurns: Set<ProviderTurnId>;
  /** The opening thread's MCP servers, skills and sign-ins, as the process was started with. */
  readonly openedTools?: { readonly threadId: ThreadId; readonly key: string };
}

type ProviderRetryItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }> & {
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly retry: NonNullable<
    Extract<OrchestrationV2TurnItem, { readonly type: "error" }>["retry"]
  >;
};

// Only error rows with a retry are budgeted. Muse Code reports retries as notices, and Cursor,
// Grok, fx, Kiro, Antigravity and ACP agents other than Mistral Vibe report none: never bounded.
function providerRetryItem(item: OrchestrationV2TurnItem): ProviderRetryItem | undefined {
  return item.type === "error" &&
    item.retry !== undefined &&
    item.providerThreadId !== null &&
    item.providerTurnId !== null
    ? {
        ...item,
        providerThreadId: item.providerThreadId,
        providerTurnId: item.providerTurnId,
        retry: item.retry,
      }
    : undefined;
}

/** Output, a tool call or a request to the user shows the provider answered. */
function providerOutputThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
  switch (event.type) {
    case "turn_item.updated":
      return event.turnItem.threadId;
    case "message.updated":
      return event.message.threadId;
    case "plan.updated":
      return event.plan.threadId;
    case "runtime_request.updated":
      return event.threadId;
    default:
      return undefined;
  }
}

function formatRetryDuration(millis: number): string {
  // A sub-minute wait such as a 600 ms backoff keeps its tenths rather than rounding to a second.
  if (millis < 60_000 && millis % 1000 !== 0) {
    const seconds = Math.round(millis / 100) / 10;
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const totalSeconds = Math.round(millis / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const parts = [
    ...(minutes > 0 ? [`${minutes} minute${minutes === 1 ? "" : "s"}`] : []),
    ...(seconds > 0 || minutes === 0 ? [`${seconds} second${seconds === 1 ? "" : "s"}`] : []),
  ];
  return parts.join(" ");
}

const ENDS_SENTENCE = /[.!?]$/;

/** Keeps the class and reset time, so a usage-limit retry still ends the turn as limited. */
function retryBudgetFailure(
  failure: OrchestrationV2ProviderFailure,
  retriedMs: number,
  waitedMs: number,
): OrchestrationV2ProviderFailure {
  const message = ENDS_SENTENCE.test(failure.message) ? failure.message : `${failure.message}.`;
  const retried = formatRetryDuration(retriedMs);
  const limit = formatRetryDuration(PROVIDER_RETRY_BUDGET_MS);
  return {
    ...failure,
    message:
      waitedMs > 0
        ? `${message} The provider retried for ${retried} without recovering, ${formatRetryDuration(waitedMs)} of it waiting as the provider asked; the retry limit is ${limit} beyond that wait, so the turn was stopped.`
        : `${message} The provider retried for ${retried} without recovering; the retry limit is ${limit}, so the turn was stopped.`,
    retryable: false,
  };
}

interface IdleThreadUnload {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never> | null;
}

type ProviderSessionEventSignal =
  | { readonly type: "event"; readonly event: ProviderAdapter.ProviderAdapterV2Event }
  | {
      readonly type: "failure";
      readonly cause: Cause.Cause<ProviderAdapter.ProviderAdapterV2Error>;
    };

export interface ProviderSessionManagerV2LayerOptions {
  /** Test override: the idle time for a session whose provider cannot resume it. */
  readonly idleTimeoutMs?: number;
  /** Test override: the idle time for a session whose provider resumes it on the next turn. */
  readonly resumableIdleTimeoutMs?: number;
  readonly maxIdlePinMs?: number;
  readonly configureMcp?: boolean;
}

function releaseStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return reason === "runtime_error" ? "error" : "stopped";
}

function releasedRuntimeRequestStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return reason === "manual_shutdown" || reason === "server_shutdown" ? "cancelled" : "expired";
}

function sessionKey(providerSessionId: ProviderSessionId): string {
  return String(providerSessionId);
}

function sessionScopedRuntimeRequestThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
  switch (event.type) {
    case "runtime_request.updated":
      return event.runtimeRequest.providerTurnId === null ? event.threadId : undefined;
    case "node.updated":
      return event.node.runId === null && event.node.runtimeRequestId !== null
        ? event.node.threadId
        : undefined;
    case "turn_item.updated":
      return event.turnItem.runId === null &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
        ? event.turnItem.threadId
        : undefined;
    default:
      return undefined;
  }
}

/** The app thread an event belongs to, when the event names one. */
function providerEventThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
  switch (event.type) {
    case "app_thread.created":
      return event.appThread.id;
    case "provider_thread.updated":
      return event.providerThread.appThreadId ?? undefined;
    case "node.updated":
      return event.node.threadId;
    case "subagent.updated":
      return event.subagent.threadId;
    case "message.updated":
      return event.message.threadId;
    case "turn_item.updated":
      return event.turnItem.threadId;
    case "plan.updated":
      return event.plan.threadId;
    case "provider_turn.updated":
    case "background_work.lost":
    case "command_output.delta":
    case "runtime_request.updated":
    case "message.delivery":
      return event.threadId;
    case "provider_session.updated":
    case "background_work.updated":
    case "turn.terminal":
      return undefined;
  }
}

function providerThreadRuntimeKey(
  providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

function providerThreadLoadKey(input: {
  readonly providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): string {
  return JSON.stringify({
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: input.modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
  });
}

const BEARER_PREFIX = /^Bearer\s+/;

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | CommandOutputHub.CommandOutputHub
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | HoustonReadOnlyThreads
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | McpSessionRegistry.McpSessionRegistry
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const fileSystem = yield* FileSystem.FileSystem;
      const mcpSessionRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const inferenceAccess = yield* Effect.serviceOption(InferenceGateway.InferenceGatewayAccess);
      const inferenceCredentials = yield* Effect.serviceOption(
        InferenceGatewayCredentials.InferenceGatewayCredentials,
      );
      /** Unreadable settings must preserve explicit browser-access opt-outs. */
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      const eventSink = yield* EventSink.EventSinkV2;
      const commandOutput = yield* CommandOutputHub.CommandOutputHub;
      const promptSuggestionStore = yield* SubscriptionRef.make<
        ReadonlyMap<ThreadId, NonNullable<OrchestrationV2PromptSuggestion>>
      >(new Map());
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const houstonReadOnlyThreads = yield* HoustonReadOnlyThreads;
      const agentScope = yield* AgentScope;
      // The scope reads its ceiling at each launch: seed it before any session opens and
      // follow later changes, so a setting change applies to the next launch.
      const readAgentMemoryLimit = Option.isNone(serverSettings)
        ? Effect.succeed(DEFAULT_AGENT_MEMORY_LIMIT)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.agentMemoryLimit),
            Effect.orElseSucceed(() => DEFAULT_AGENT_MEMORY_LIMIT),
          );
      yield* readAgentMemoryLimit.pipe(Effect.flatMap((limit) => agentScope.setMemoryLimit(limit)));
      if (Option.isSome(serverSettings)) {
        const changes = yield* serverSettings.value.subscribeChanges;
        const managerScope = yield* Effect.scope;
        yield* changes.pipe(
          Stream.runForEach((settings) => agentScope.setMemoryLimit(settings.agentMemoryLimit)),
          Effect.forkIn(managerScope),
        );
      }
      // Labs flag, read live: Codex per turn (its shared session outlives a toggle), Claude per query.
      // Unreadable settings keep it off.
      const promptSuggestionsEnabled = Option.isNone(serverSettings)
        ? Effect.succeed(false)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.promptSuggestionsEnabled),
            Effect.orElseSucceed(() => false),
          );
      const withEnvironmentReferences = Effect.fn(
        "ProviderSessionManagerV2.withEnvironmentReferences",
      )(function* (threadId: ThreadId, tools: McpProviderSessionTools) {
        const names = environmentReferenceNames(tools.servers);
        if (names.length === 0) return tools;
        const environment = yield* HostProcess.Environment;
        // Read each time, so a token rotated in the shell profile reaches the next session.
        const unset = names.filter((name) => environment[name] === undefined);
        const shell: Partial<Record<string, string>> =
          unset.length === 0 ? {} : yield* readLoginShellVariables(unset);
        const expanded = expandEnvironmentReferences(
          tools.servers,
          (name) => environment[name] ?? shell[name],
        );
        if (expanded.missing.length > 0) {
          yield* Effect.logWarning("Left out MCP servers whose environment variables aren't set.", {
            threadId,
            missing: expanded.missing,
          });
        }
        return agentTools(expanded.servers, tools.disabledSkills);
      });
      /**
       * Sends a Houston-managed server through the local upstream proxy with this session's
       * own credential. Reads settings again so a sign-in that flipped the flag is honored on
       * the next prepare; a read failure leaves the servers as they were.
       */
      const withUpstreamProxy = Effect.fn("ProviderSessionManagerV2.withUpstreamProxy")(function* (
        threadId: ThreadId,
        tools: McpProviderSessionTools,
        credential: { readonly endpoint: string; readonly authorizationHeader: string },
      ) {
        if (Option.isNone(serverSettings) || tools.servers.length === 0) return tools;
        return yield* Effect.gen(function* () {
          const settings = yield* serverSettings.value.getSettings;
          const thread = yield* projectionStore.getThread(threadId);
          return withOAuthUpstreamProxy({
            endpoint: credential.endpoint,
            authorizationHeader: credential.authorizationHeader,
            settings,
            projectId: thread.projectId,
            tools,
          });
        }).pipe(Effect.orElseSucceed(() => tools));
      });

      const secretStore = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
      /** A sign-in changes what a proxied server answers, so it is part of what a process was given. */
      const toolsKeyOf = Effect.fnUntraced(function* (tools: McpProviderSessionTools) {
        // The sign-in time changes when a rejected token is replaced, so it is compared too.
        const signedIn = yield* Effect.forEach(tools.oauth ?? [], ({ owner, server }) =>
          Option.isNone(secretStore)
            ? Effect.succeed(null)
            : Effect.all([
                readAccess(secretStore.value, owner, server),
                readRefresh(secretStore.value, owner, server),
              ]).pipe(
                Effect.map(([access, refresh]) =>
                  Option.isNone(access) && Option.isNone(refresh)
                    ? null
                    : (Option.getOrUndefined(access)?.signedInAtMs ??
                      Option.getOrUndefined(refresh)?.signedInAtMs ??
                      0),
                ),
              ),
        );
        return encodeToolsKey([tools.servers, tools.disabledSkills, tools.oauth ?? [], signedIn]);
      });
      /**
       * What a thread's process would be given now; undefined when that can't be read, so a
       * transient failure never restarts a session.
       */
      const currentToolsKey = Effect.fnUntraced(
        function* (threadId: ThreadId) {
          if (Option.isNone(serverSettings)) return undefined;
          const session = yield* mcpSessions.read(threadId);
          if (session?.tools === undefined) return undefined;
          const settings = yield* serverSettings.value.getSettings;
          const thread = yield* projectionStore.getThread(threadId);
          const resolved = resolveAgentTools(settings, thread.projectId);
          const tools = (yield* houstonReadOnlyThreads.isReadOnly(threadId))
            ? agentTools([], resolved.disabledSkills)
            : yield* withEnvironmentReferences(threadId, resolved);
          return yield* toolsKeyOf(
            withOAuthUpstreamProxy({
              endpoint: session.endpoint,
              authorizationHeader: session.authorizationHeader,
              settings,
              projectId: thread.projectId,
              tools,
            }),
          );
        },
        Effect.orElseSucceed(() => undefined),
      );

      const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
        function* (threadId: ThreadId, options: { readonly readOnly: boolean }) {
          if (Option.isNone(serverSettings))
            return {
              browser: true,
              device: false,
              tools: EMPTY_MCP_PROVIDER_SESSION_TOOLS,
            };
          const toolsFor = Effect.fn("ProviderSessionManagerV2.toolsFor")(function* (
            settings: ServerSettingsType,
            projectId: Parameters<typeof resolveAgentTools>[1],
          ) {
            const tools = resolveAgentTools(settings, projectId);
            // A task's planner or reviewer gets no user servers; turning a skill off only
            // removes something, so its disabled skills still apply.
            return options.readOnly
              ? agentTools([], tools.disabledSkills)
              : yield* withEnvironmentReferences(threadId, tools);
          });
          return yield* Effect.gen(function* () {
            const settings = yield* serverSettings.value.getSettings;
            const thread = yield* projectionStore.getThread(threadId);
            const entries = Object.values(settings.projectSettingsOverrides);
            const browserOverridden = entries.some(
              (entry) => entry.enableAgentBrowserAccess !== undefined,
            );
            const deviceOverridden = entries.some(
              (entry) => entry.enableAgentDeviceAccess !== undefined,
            );
            if (browserOverridden || deviceOverridden) {
              const project = Option.isSome(projectService)
                ? yield* projectService.value.getById(thread.projectId)
                : Option.none();
              if (Option.isNone(project))
                return {
                  browser: browserOverridden ? false : settings.enableAgentBrowserAccess,
                  device: deviceOverridden ? false : settings.enableAgentDeviceAccess,
                  // Project tool settings are keyed by id, so they apply without the project.
                  tools: yield* toolsFor(settings, thread.projectId),
                };
            }
            const effective = resolveProjectSettings(settings, thread.projectId).settings;
            return {
              browser: effective.enableAgentBrowserAccess,
              device: effective.enableAgentDeviceAccess,
              tools: yield* toolsFor(settings, thread.projectId),
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.gen(function* () {
                yield* Effect.logWarning(
                  "Could not resolve agent access; withholding browser, device and user MCP servers.",
                  { threadId, cause },
                );
                // Servers can be withheld, but skills belong to the provider: every skill still
                // known to be off stays off.
                const lastKnown = (yield* mcpSessions.read(threadId))?.tools?.disabledSkills ?? [];
                return {
                  browser: false,
                  device: false,
                  tools: agentTools([], lastKnown),
                };
              }),
            ),
          );
        },
      );
      const layerScope = yield* Effect.scope;
      // Group signals stop providers before restart capture; drop post-signal events so recovery owns that state.
      const shutdownSignal = { received: false };
      const onShutdownSignal = () => {
        shutdownSignal.received = true;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("SIGINT", onShutdownSignal);
          process.on("SIGTERM", onShutdownSignal);
        }),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onShutdownSignal);
            process.off("SIGTERM", onShutdownSignal);
          }),
      );
      const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
      // Retry per released entry; reusing ids must not lose cleanup for earlier threads.
      const releaseRecordRetries = yield* FiberSet.make();
      const nextSubscriberId = yield* Ref.make(0);
      const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
      const threadAttachment = yield* KeyedLock.make<string>();
      const threadAttachmentKey = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) => `${input.providerSessionId}\u0000${input.threadId}`;
      const idleTimeoutMs = Math.max(1, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
      const resumableIdleTimeoutOverrideMs =
        options.resumableIdleTimeoutMs === undefined
          ? undefined
          : Math.max(1, options.resumableIdleTimeoutMs);
      /** Read at each idle window, so a change to the setting applies to the next one. */
      const configuredResumableIdleTimeoutMs = Option.isNone(serverSettings)
        ? Effect.succeed(Duration.toMillis(DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER))
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) =>
              Math.max(1, Duration.toMillis(settings.releaseIdleAgentSessionsAfter)),
            ),
            Effect.orElseSucceed(() =>
              Duration.toMillis(DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER),
            ),
          );
      /**
       * A provider that restores its conversation on the next turn is released after the setting's
       * idle time, or after its own `idleTimeoutMs` when it declares one; one that cannot keeps the
       * long default so its conversation stays alive.
       */
      const idleTimeoutForSession = (
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
      ): Effect.Effect<number> =>
        runtime.canResumeAfterRestart === true
          ? resumableIdleTimeoutOverrideMs !== undefined
            ? Effect.succeed(resumableIdleTimeoutOverrideMs)
            : runtime.idleTimeoutMs !== undefined
              ? // A provider that does useful work while idle names how long that work lasts.
                Effect.succeed(Math.max(1, runtime.idleTimeoutMs))
              : configuredResumableIdleTimeoutMs
          : Effect.succeed(idleTimeoutMs);
      const maxIdlePinMs = Math.max(0, options.maxIdlePinMs ?? DEFAULT_MAX_IDLE_PIN_MS);
      interface PreparedMcpCredential {
        readonly mcpCredentialId: string | undefined;
        readonly issued: boolean;
        /** The tools the credential's session was written with. */
        readonly tools?: McpProviderSessionTools;
      }
      /** ACP and OpenCode consume credentials during openSession; reserve them against revocation until publication. */
      const mcpCredentialReservations = new Map<string, number>();
      const mcpReservationKey = (threadId: ThreadId, mcpCredentialId: string) =>
        `${threadId}\0${mcpCredentialId}`;
      const reserveMcpCredential = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        mcpCredentialReservations.set(key, (mcpCredentialReservations.get(key) ?? 0) + 1);
      };
      const dropMcpCredentialReservation = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        const count = mcpCredentialReservations.get(key) ?? 0;
        if (count <= 1) {
          mcpCredentialReservations.delete(key);
        } else {
          mcpCredentialReservations.set(key, count - 1);
        }
      };
      const isMcpCredentialReserved = (threadId: ThreadId, mcpCredentialId: string) =>
        (mcpCredentialReservations.get(mcpReservationKey(threadId, mcpCredentialId)) ?? 0) > 0;
      const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
      /**
       * The enabled inference server this instance is linked to. Its session credential is minted
       * here so it lives exactly as long as the provider session and never falls back to the cloud.
       */
      const linkedInferenceServer = Effect.fn("ProviderSessionManager.linkedInferenceServer")(
        function* (providerInstanceId: ProviderInstanceId) {
          if (Option.isNone(inferenceAccess) || Option.isNone(serverSettings)) return undefined;
          const settings = yield* serverSettings.value.getSettings;
          // Each harness speaks its own protocol; a session credential is the same whichever one
          // the adapter later asks for, so any managed protocol proves the link is usable.
          const protocols = ["chat-completions", "responses", "messages"] as const;
          for (const protocol of protocols) {
            const resolution = yield* inferenceAccess.value.resolve(providerInstanceId, protocol);
            if (resolution?.managed !== true) continue;
            const serverId = resolution.server.serverId as InferenceServerId;
            const config = settings.inferenceServers[serverId];
            if (config !== undefined) return { serverId, config };
          }
          return undefined;
        },
        (effect) => effect.pipe(Effect.orElseSucceed(() => undefined)),
      );
      /** Serialize prepares per thread so concurrent rotations cannot revoke each other's credentials. */
      const prepareMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
      ): Effect.Effect<PreparedMcpCredential> =>
        options.configureMcp === false
          ? mcpSessions
              .clear(threadId)
              .pipe(Effect.as<PreparedMcpCredential>({ mcpCredentialId: undefined, issued: false }))
          : mcpPrepareLock.withLock(
              threadId,
              Effect.gen(function* () {
                // Houston: a side thread gets no Houston MCP tools; they act outside its sandbox.
                if (!(yield* mayHoldHoustonTools(projectionStore.getThread(threadId)))) {
                  yield* mcpSessionRegistry.revokeThread(threadId);
                  yield* mcpSessions.clear(threadId);
                  return { mcpCredentialId: undefined, issued: false };
                }
                // Houston: a task's planner or reviewer keeps a credential only to submit.
                const submitOnly = yield* houstonReadOnlyThreads.isReadOnly(threadId);
                // Live providers build MCP clients once; reuse credentials across workspace handoffs.
                const {
                  browser: browserToolsAvailable,
                  device: deviceToolsAvailable,
                  tools,
                } = yield* agentAccessSettings(threadId, { readOnly: submitOnly });
                const capabilities = new Set<
                  import("../mcp/McpInvocationContext.ts").McpCapability
                >(["orchestration", "worktree", "pull-requests", "issues"]);
                if (browserToolsAvailable) capabilities.add("preview");
                if (deviceToolsAvailable) capabilities.add("device");
                const thread = yield* projectionStore
                  .getThread(threadId)
                  .pipe(Effect.orElseSucceed(() => null));
                const subagent = thread?.lineage.relationshipToParent === "subagent";
                const projectId = thread?.projectId;
                const existing = yield* mcpSessions.read(threadId);
                if (existing !== undefined) {
                  // Reserve before async validation so release cannot revoke between validation and reservation.
                  reserveMcpCredential(threadId, existing.providerSessionId);
                  const rawToken = existing.authorizationHeader.replace(BEARER_PREFIX, "");
                  // Interrupted resolution must release the reservation before the caller learns of it.
                  const resolved = yield* mcpSessionRegistry
                    .resolve(rawToken)
                    .pipe(
                      Effect.onInterrupt(() =>
                        Effect.sync(() =>
                          dropMcpCredentialReservation(threadId, existing.providerSessionId),
                        ),
                      ),
                    );
                  if (
                    resolved !== undefined &&
                    resolved.thread.threadId === threadId &&
                    resolved.thread.providerInstanceId === providerInstanceId &&
                    resolved.capabilities.has("houston-task-submit") === submitOnly &&
                    resolved.capabilities.has("preview") === browserToolsAvailable &&
                    resolved.capabilities.has("device") === deviceToolsAvailable &&
                    // A credential issued while the lineage read failed is replaced once it works.
                    (resolved.thread.subagent === true) === subagent &&
                    (yield* linkedInferenceServer(providerInstanceId))?.serverId ===
                      existing.inferenceGateway?.serverId
                  ) {
                    // The credential stays; the user's tools are re-read on
                    // every prepare so a reopened process picks up an edit.
                    const proxied = yield* withUpstreamProxy(threadId, tools, existing);
                    yield* mcpSessions.set({ ...existing, tools: proxied });
                    return {
                      mcpCredentialId: existing.providerSessionId,
                      issued: false,
                      tools: proxied,
                    };
                  }
                  dropMcpCredentialReservation(threadId, existing.providerSessionId);
                }
                yield* mcpSessionRegistry.revokeThread(threadId);
                const credential = yield* mcpSessionRegistry.issue({
                  threadId,
                  providerInstanceId,
                  browserToolsAvailable,
                  capabilities,
                  subagent,
                  ...(projectId === undefined ? {} : { projectId }),
                  userMcpServers: tools.servers.length > 0,
                  ...(submitOnly ? { houstonTaskSubmitOnly: true } : {}),
                });
                const linked = yield* linkedInferenceServer(providerInstanceId);
                const inferenceGateway =
                  linked === undefined || Option.isNone(inferenceCredentials)
                    ? undefined
                    : yield* inferenceCredentials.value.issueSession({
                        serverId: linked.serverId,
                        pinned: linked.config,
                        threadId,
                        providerSessionId: credential.config.providerSessionId,
                        providerInstanceId,
                      });
                const config =
                  inferenceGateway === undefined
                    ? credential.config
                    : {
                        ...credential.config,
                        inferenceGateway: {
                          serverId: inferenceGateway.serverId,
                          baseUrl: inferenceGateway.baseUrl,
                          token: inferenceGateway.token,
                        },
                      };
                const proxied = yield* withUpstreamProxy(threadId, tools, config);
                yield* mcpSessions.set({ ...config, tools: proxied });
                reserveMcpCredential(threadId, credential.config.providerSessionId);
                return {
                  mcpCredentialId: credential.config.providerSessionId,
                  issued: true,
                  tools: proxied,
                };
              }),
            );
      const clearMcpSession = (threadId: ThreadId, mcpCredentialId?: string) =>
        mcpCredentialId === undefined
          ? mcpSessionRegistry.revokeThread(threadId).pipe(
              Effect.andThen(
                Option.isNone(inferenceCredentials)
                  ? Effect.void
                  : inferenceCredentials.value.revokeThread(threadId),
              ),
              Effect.tap(() => mcpSessions.clear(threadId)),
            )
          : mcpSessionRegistry.revokeProviderSession(mcpCredentialId).pipe(
              Effect.andThen(
                Option.isNone(inferenceCredentials)
                  ? Effect.void
                  : inferenceCredentials.value.revokeProviderSession(mcpCredentialId),
              ),
              Effect.tap(() =>
                Effect.gen(function* () {
                  if ((yield* mcpSessions.read(threadId))?.providerSessionId === mcpCredentialId) {
                    yield* mcpSessions.clear(threadId);
                  }
                }),
              ),
            );

      const publishToSubscribers = (
        subscribers: Ref.Ref<
          ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
        >,
        signal: ProviderSessionEventSignal,
      ) =>
        Ref.get(subscribers).pipe(
          Effect.flatMap((current) =>
            Effect.forEach(current.values(), (queue) => Queue.offer(queue, signal), {
              discard: true,
            }),
          ),
        );

      const failSubscribers = Effect.fn("ProviderSessionManager.failSubscribers")(function* (
        entry: LiveSessionEntry,
        detail: string,
      ) {
        const error = new ProviderAdapter.ProviderAdapterEventStreamError({
          driver: entry.runtime.driver,
          providerSessionId: entry.runtime.providerSessionId,
          cause: detail,
        });
        const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
        yield* Effect.forEach(
          subscribers.values(),
          (queue) =>
            Queue.offer(queue, {
              type: "failure",
              cause: Cause.fail(error),
            }),
          { discard: true },
        );
      });

      // Server shutdown interrupts subscribers rather than ending them: a
      // cleanly ended stream without a terminal fails its run, while an
      // interrupted one leaves run settlement to restart recovery.
      const interruptSubscribers = Effect.fn("ProviderSessionManager.interruptSubscribers")(
        function* (entry: LiveSessionEntry) {
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(
            subscribers.values(),
            (queue) => Queue.clear(queue).pipe(Effect.andThen(Queue.interrupt(queue))),
            { discard: true },
          );
        },
      );

      // Server shutdown intentionally clears them; a provider-announced Stop
      // must let consumers drain them before the stream completes.
      const endSubscribers = Effect.fn("ProviderSessionManager.endSubscribers")(function* (
        entry: LiveSessionEntry,
      ) {
        const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
        yield* Effect.forEach(subscribers.values(), (queue) => Queue.end(queue), {
          discard: true,
        });
      });

      const cancelIdleFiber = (fiber: Fiber.Fiber<void, never> | null) =>
        fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);

      const writeProviderSessionEvents = Effect.fn(
        "ProviderSessionManager.writeProviderSessionEvents",
      )(function* (input: {
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
        readonly threadIds: Iterable<ThreadId>;
        readonly type: "provider-session.attached" | "provider-session.updated";
        readonly payload: OrchestrationV2ProviderSession;
      }) {
        const now = yield* DateTime.now;
        const events = yield* Effect.forEach(input.threadIds, (threadId) =>
          Effect.gen(function* () {
            return {
              id: yield* idAllocator.allocate.event({
                threadId,
                providerSessionId: input.runtime.providerSessionId,
              }),
              type: input.type,
              threadId,
              driver: input.runtime.driver,
              providerInstanceId: input.runtime.instanceId,
              occurredAt: now,
              payload: input.payload,
            } satisfies OrchestrationV2DomainEvent;
          }),
        );
        if (events.length > 0) {
          yield* eventSink.write({ events });
        }
      });

      const writeReleasedSessionEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedSessionEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
      }) {
        const now = yield* DateTime.now;
        const payload: OrchestrationV2ProviderSession = {
          ...input.entry.runtime.providerSession,
          status: releaseStatusFor(input.reason),
          ...(input.entry.runtime.providerSession.extensionStatuses === undefined
            ? {}
            : { extensionStatuses: [] }),
          updatedAt: now,
          lastError:
            input.reason === "runtime_error" ? (input.detail ?? "Provider runtime failed.") : null,
        };
        yield* writeProviderSessionEvents({
          runtime: input.entry.runtime,
          threadIds: input.entry.attachedThreadIds,
          type: "provider-session.updated",
          payload,
        });
      });

      const writeReleasedRuntimeRequestEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedRuntimeRequestEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly releasedAt: DateTime.Utc;
      }) {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const now = yield* DateTime.now;
        const status = releasedRuntimeRequestStatusFor(input.reason);
        const reason =
          input.reason === "runtime_error"
            ? "Provider session failed before this runtime request was resolved."
            : "Provider session was closed before this runtime request was resolved.";

        const events: Array<OrchestrationV2DomainEvent> = [];
        for (const threadId of input.entry.attachedThreadIds) {
          const projection = yield* projectionStore.getThreadRecords(
            threadId,
            ["runtimeRequests"],
            { runtimeRequestStatuses: ["pending"] },
          );
          const releasedRequests = projection.runtimeRequests.filter(
            (request) =>
              request.status === "pending" &&
              request.responseCapability.type === "live" &&
              request.responseCapability.providerSessionId === providerSessionId &&
              DateTime.isLessThanOrEqualTo(request.createdAt, input.releasedAt) &&
              // Shutdown reconciliation decides which questions can survive the lost callback.
              !(input.reason === "server_shutdown" && request.kind === "user_input"),
          );

          if (releasedRequests.length === 0) continue;
          const records = yield* projectionStore.getThreadRecords(
            threadId,
            ["nodes", "turnItems"],
            {
              nodeIds: releasedRequests.map((request) => request.nodeId),
              turnItemRequestIds: releasedRequests.map((request) => request.id),
              turnItemTypes: ["approval_request", "user_input_request"],
            },
          );
          for (const request of releasedRequests) {
            events.push({
              id: yield* idAllocator.allocate.event({
                threadId,
                providerSessionId,
              }),
              type: "runtime-request.updated",
              threadId,
              nodeId: request.nodeId,
              driver: input.entry.runtime.driver,
              occurredAt: now,
              payload: {
                ...request,
                status,
                responseCapability: {
                  type: "not_resumable",
                  reason,
                },
                resolvedAt: now,
              },
            });

            const requestNode = records.nodes.find((node) => node.id === request.nodeId);
            if (requestNode !== undefined) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "node.updated",
                threadId,
                ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
                nodeId: requestNode.id,
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...requestNode,
                  status: input.reason === "runtime_error" ? "failed" : "cancelled",
                  completedAt: now,
                },
              });
            }

            const turnItem = records.turnItems.find(
              (item) =>
                (item.type === "approval_request" || item.type === "user_input_request") &&
                item.requestId === request.id,
            );
            if (turnItem !== undefined) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "turn-item.updated",
                threadId,
                ...(turnItem.runId === null ? {} : { runId: turnItem.runId }),
                ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...turnItem,
                  status: input.reason === "runtime_error" ? "failed" : "cancelled",
                  completedAt: now,
                  updatedAt: now,
                },
              });
            }
          }
        }

        if (events.length > 0) {
          yield* eventSink.write({ events });
        }
      });

      // Read tasks as soon as the session leaves the live map, before a replacement reports its own.
      // Keep OpenCode's roster: its background subagents share a server and can outlive the session.
      const readReleasedBackgroundTasks = Effect.fn(
        "ProviderSessionManager.readReleasedBackgroundTasks",
      )(
        function* (input: {
          readonly entry: LiveSessionEntry;
          readonly reason: ProviderSessionReleaseReason;
          readonly detachedThreadId?: ThreadId;
        }) {
          if (
            input.reason === "server_shutdown" ||
            input.entry.runtime.backgroundTasksEndWithProcess !== true
          ) {
            return [];
          }
          const providerSessionId = input.entry.runtime.providerSessionId;
          const threadIds = new Set(input.entry.attachedThreadIds);
          if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
          const released = [];
          for (const threadId of threadIds) {
            const projection = yield* projectionStore.getThreadRecords(threadId, [
              "providerThreads",
            ]);
            for (const providerThread of projection.providerThreads) {
              const tasks = providerThread.pendingBackgroundTasks ?? [];
              if (providerThread.providerSessionId !== providerSessionId || tasks.length === 0) {
                continue;
              }
              released.push({
                threadId,
                providerSessionId,
                providerThreadId: providerThread.id,
                tasks,
              });
            }
          }
          return released;
        },
        (effect, input) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-roster-read-failed", {
                providerSessionId: input.entry.runtime.providerSessionId,
                cause,
              }).pipe(Effect.as([])),
            ),
          ),
      );
      type ReleasedBackgroundTasks = Effect.Success<
        ReturnType<typeof readReleasedBackgroundTasks>
      >[number];

      // Provider threads a cap release of a no-probe runtime could not verify, read when the
      // session leaves the live map, before a replacement reports its own.
      const readUnverifiedBackgroundWorkTargets = Effect.fn(
        "ProviderSessionManager.readUnverifiedBackgroundWorkTargets",
      )(
        function* (input: {
          readonly entry: LiveSessionEntry;
          readonly detachedThreadId?: ThreadId;
        }) {
          const providerSessionId = input.entry.runtime.providerSessionId;
          const threadIds = new Set(input.entry.attachedThreadIds);
          if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
          const targets: Array<{
            readonly threadId: ThreadId;
            readonly providerSessionId: ProviderSessionId;
            readonly providerThreadId: ProviderThreadId;
          }> = [];
          for (const threadId of threadIds) {
            const projection = yield* projectionStore.getThreadRecords(threadId, [
              "providerThreads",
            ]);
            for (const providerThread of projection.providerThreads) {
              if (providerThread.providerSessionId !== providerSessionId) continue;
              targets.push({ threadId, providerSessionId, providerThreadId: providerThread.id });
            }
          }
          return targets;
        },
        (effect, input) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "orchestration-v2.provider-session-release-unverified-read-failed",
                {
                  providerSessionId: input.entry.runtime.providerSessionId,
                  cause,
                },
              ).pipe(Effect.as([])),
            ),
          ),
      );
      type UnverifiedBackgroundWorkTarget = Effect.Success<
        ReturnType<typeof readUnverifiedBackgroundWorkTargets>
      >[number];

      // Running command items a pin-ceiling release stops with the process, projected as
      // active command_execution turn items on the session's provider threads (Codex keeps
      // no roster for them). Read when the session leaves the live map, before a
      // replacement reports its own.
      const readRunningCommandWorkTargets = Effect.fn(
        "ProviderSessionManager.readRunningCommandWorkTargets",
      )(
        function* (input: {
          readonly entry: LiveSessionEntry;
          readonly detachedThreadId?: ThreadId;
        }) {
          const providerSessionId = input.entry.runtime.providerSessionId;
          const threadIds = new Set(input.entry.attachedThreadIds);
          if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
          const targets: Array<{
            readonly threadId: ThreadId;
            readonly providerSessionId: ProviderSessionId;
            readonly providerThreadId: ProviderThreadId;
            readonly cancelledWork: ReadonlyArray<OrchestrationV2RestartCancelledBackgroundWork>;
          }> = [];
          for (const threadId of threadIds) {
            const projection = yield* projectionStore.getThreadRecords(
              threadId,
              ["providerThreads", "turnItems"],
              {
                turnItemTypes: ["command_execution"],
                turnItemStatuses: ["pending", "running", "waiting"],
              },
            );
            for (const providerThread of projection.providerThreads) {
              if (providerThread.providerSessionId !== providerSessionId) continue;
              const cancelledWork: Array<OrchestrationV2RestartCancelledBackgroundWork> = [];
              for (const item of projection.turnItems) {
                if (
                  item.type !== "command_execution" ||
                  item.providerThreadId !== providerThread.id ||
                  !isOrchestrationV2WorkActive(item.status)
                ) {
                  continue;
                }
                cancelledWork.push({
                  kind: "shell",
                  label: compactLabel(item.input, 80) ?? "background command",
                  id: item.id,
                });
              }
              if (cancelledWork.length === 0) continue;
              targets.push({
                threadId,
                providerSessionId,
                providerThreadId: providerThread.id,
                cancelledWork,
              });
            }
          }
          return targets;
        },
        (effect, input) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "orchestration-v2.provider-session-release-running-commands-failed",
                {
                  providerSessionId: input.entry.runtime.providerSessionId,
                  cause,
                },
              ).pipe(Effect.as([])),
            ),
          ),
      );
      type RunningCommandWorkTarget = Effect.Success<
        ReturnType<typeof readRunningCommandWorkTargets>
      >[number];

      /** Running roster work for the session: a non-empty roster, or a running
       * provider-native subagent turn item. Command turn items are not counted:
       * a capped release records them instead of exempting the cap. */
      const readRunningBackgroundWork = Effect.fn(
        "ProviderSessionManager.readRunningBackgroundWork",
      )(function* (entry: LiveSessionEntry) {
        const providerSessionId = entry.runtime.providerSessionId;
        for (const threadId of entry.attachedThreadIds) {
          // Only subagent items can exempt the cap; loading every turn item would grow with the thread.
          const projection = yield* projectionStore.getThreadRecords(
            threadId,
            ["providerThreads", "turnItems"],
            { turnItemTypes: ["subagent"] },
          );
          const providerThreadIds = new Set(
            projection.providerThreads
              .filter((providerThread) => providerThread.providerSessionId === providerSessionId)
              .map((providerThread) => providerThread.id),
          );
          if (providerThreadIds.size === 0) continue;
          if (
            projection.providerThreads.some(
              (providerThread) =>
                providerThread.providerSessionId === providerSessionId &&
                (providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
            )
          ) {
            return true;
          }
          if (
            projection.turnItems.some(
              (item) =>
                item.type === "subagent" &&
                item.origin === "provider_native" &&
                isOrchestrationV2WorkActive(item.status) &&
                item.providerThreadId !== null &&
                providerThreadIds.has(item.providerThreadId),
            )
          ) {
            return true;
          }
        }
        return false;
      });

      // Dead processes cannot report task endings; stale rosters keep threads Waiting.
      const writeReleasedBackgroundWorkEvents = (
        released: ReadonlyArray<ReleasedBackgroundTasks>,
      ) =>
        Effect.forEach(
          released,
          ({ threadId, providerSessionId, providerThreadId, tasks: releasedTasks }) =>
            Effect.gen(function* () {
              const taskIds = new Set(releasedTasks.map((task) => task.taskId));
              for (let attempt = 0; attempt < 3; attempt++) {
                const projection = yield* projectionStore.getThreadRecords(threadId, [
                  "providerThreads",
                ]);
                const providerThread = projection.providerThreads.find(
                  (candidate) => candidate.id === providerThreadId,
                );
                const tasks = providerThread?.pendingBackgroundTasks ?? [];
                const remaining = tasks.filter((task) => !taskIds.has(task.taskId));
                if (providerThread === undefined || remaining.length === tasks.length) return;
                const now = yield* DateTime.now;
                const { committed } = yield* eventSink.writeIfProviderThreadUnchanged({
                  expected: providerThread,
                  events: [
                    {
                      id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
                      type: "provider-thread.updated",
                      threadId,
                      driver: providerThread.driver,
                      providerInstanceId: providerThread.providerInstanceId,
                      occurredAt: now,
                      payload: {
                        ...providerThread,
                        pendingBackgroundTasks: remaining,
                        updatedAt: now,
                      },
                    },
                  ],
                });
                if (committed) return;
              }
              yield* Effect.logWarning(
                "orchestration-v2.provider-session-release-roster-conflict",
                {
                  providerSessionId,
                  providerThreadId,
                },
              );
            }),
          { discard: true },
        );

      // The configured instance name when the adapter registry carries it, else the driver's
      // display name, else the driver kind itself.
      const resolveProviderDisplayName = Effect.fn(
        "ProviderSessionManager.resolveProviderDisplayName",
      )(function* (runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime) {
        const fallback = PROVIDER_DISPLAY_NAMES[runtime.driver] ?? String(runtime.driver);
        if (registry.getMetadata === undefined) return fallback;
        const metadata = yield* registry.getMetadata(runtime.instanceId).pipe(Effect.result);
        if (metadata._tag !== "Success") return fallback;
        const displayName = metadata.success.displayName?.trim();
        return displayName || fallback;
      });

      const writeReleaseRecords = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly releasedBackgroundTasks: ReadonlyArray<ReleasedBackgroundTasks>;
        readonly releasedAt: DateTime.Utc;
        readonly replaced: boolean;
        readonly recordUnverifiedBackgroundWork?: boolean;
        readonly unverifiedBackgroundWorkTargets?: ReadonlyArray<UnverifiedBackgroundWorkTarget>;
        readonly recordRunningCommandWork?: boolean;
        readonly runningCommandWorkTargets?: ReadonlyArray<RunningCommandWorkTarget>;
      }) =>
        Effect.all(
          [
            input.replaced
              ? Effect.succeed(Exit.void)
              : Effect.exit(writeReleasedSessionEvents(input)),
            Effect.exit(
              writeReleasedRuntimeRequestEvents(input).pipe(
                input.entry.requestEventPermit.withPermits(1),
              ),
            ),
            // Record first: a crash between the writes must not leave a cleared roster with no record.
            // An idle release and a runtime failure both stop the process-bound roster; the
            // unverified and running-command records below stay idle-release (pin-ceiling) only.
            input.reason === "idle_timeout" || input.reason === "runtime_error"
              ? Effect.exit(
                  Effect.gen(function* () {
                    yield* Effect.forEach(
                      input.releasedBackgroundTasks,
                      (released) =>
                        writeLostBackgroundWork(
                          {
                            readRuns: (threadId) =>
                              projectionStore
                                .getThreadRecords(threadId, ["runs"])
                                .pipe(Effect.map(({ runs }) => runs)),
                            eventSink,
                            allocateEventId: idAllocator.allocate.event({
                              threadId: released.threadId,
                              providerSessionId: released.providerSessionId,
                            }),
                          },
                          {
                            threadId: released.threadId,
                            providerThreadId: released.providerThreadId,
                            tasks: released.tasks,
                            cause:
                              input.reason === "runtime_error" ? "runtime_error" : "idle_release",
                            // A run the user started while the release was being written is not the run
                            // that lost this work.
                            notAfter: input.releasedAt,
                          },
                        ),
                      { discard: true },
                    );
                    if (
                      input.reason === "idle_timeout" &&
                      input.recordUnverifiedBackgroundWork === true
                    ) {
                      // A thread whose roster was recorded above needs no unverified entry.
                      const recordedProviderThreadIds = new Set(
                        input.releasedBackgroundTasks.map((released) =>
                          String(released.providerThreadId),
                        ),
                      );
                      const targets = (input.unverifiedBackgroundWorkTargets ?? []).filter(
                        (target) => !recordedProviderThreadIds.has(String(target.providerThreadId)),
                      );
                      if (targets.length > 0) {
                        const displayName = yield* resolveProviderDisplayName(input.entry.runtime);
                        yield* Effect.forEach(
                          targets,
                          (target) =>
                            writeLostBackgroundWork(
                              {
                                readRuns: (threadId) =>
                                  projectionStore
                                    .getThreadRecords(threadId, ["runs"])
                                    .pipe(Effect.map(({ runs }) => runs)),
                                eventSink,
                                allocateEventId: idAllocator.allocate.event({
                                  threadId: target.threadId,
                                  providerSessionId: target.providerSessionId,
                                }),
                              },
                              {
                                threadId: target.threadId,
                                providerThreadId: target.providerThreadId,
                                cancelledWork: [
                                  {
                                    kind: "unverified",
                                    label: `${displayName} cannot report background work`,
                                    id: `unverified:${target.providerThreadId}`,
                                  },
                                ],
                                cause: "idle_release",
                                notAfter: input.releasedAt,
                              },
                            ),
                          { discard: true },
                        );
                      }
                    }
                    if (
                      input.reason === "idle_timeout" &&
                      input.recordRunningCommandWork === true
                    ) {
                      // A provider thread whose roster was recorded above needs no command entry.
                      const recordedProviderThreadIds = new Set(
                        input.releasedBackgroundTasks.map((released) =>
                          String(released.providerThreadId),
                        ),
                      );
                      const targets = (input.runningCommandWorkTargets ?? []).filter(
                        (target) => !recordedProviderThreadIds.has(String(target.providerThreadId)),
                      );
                      yield* Effect.forEach(
                        targets,
                        (target) =>
                          writeLostBackgroundWork(
                            {
                              readRuns: (threadId) =>
                                projectionStore
                                  .getThreadRecords(threadId, ["runs"])
                                  .pipe(Effect.map(({ runs }) => runs)),
                              eventSink,
                              allocateEventId: idAllocator.allocate.event({
                                threadId: target.threadId,
                                providerSessionId: target.providerSessionId,
                              }),
                            },
                            {
                              threadId: target.threadId,
                              providerThreadId: target.providerThreadId,
                              cancelledWork: target.cancelledWork,
                              cause: "idle_release",
                              notAfter: input.releasedAt,
                            },
                          ),
                        { discard: true },
                      );
                    }
                  }),
                )
              : Effect.succeed(Exit.void),
            Effect.exit(writeReleasedBackgroundWorkEvents(input.releasedBackgroundTasks)),
          ],
          { concurrency: 1 },
        ).pipe(Effect.flatMap(Exit.asVoidAll));

      // Retry after removal from the live map; later releases cannot clear stale ready sessions and approvals.
      const retryReleaseRecords = (
        input: Omit<Parameters<typeof writeReleaseRecords>[0], "replaced">,
      ) => {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const attempt = Effect.gen(function* () {
          const exit = yield* Effect.exit(
            sessionOpen.withLock(
              providerSessionId,
              Effect.gen(function* () {
                const replaced = (yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
                yield* writeReleaseRecords({ ...input, replaced });
              }),
            ),
          );
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
          yield* Effect.logWarning("orchestration-v2.provider-session-release-records-failed", {
            providerSessionId,
            cause: exit.cause,
          });
          // SQL commit failures are defects; retry every cause except interruption.
          return yield* Effect.fail(exit.cause);
        });
        return attempt.pipe(
          Effect.retry({
            schedule: Schedule.exponential("1 second").pipe(
              Schedule.modifyDelay(({ duration }) =>
                Effect.succeed(Duration.min(duration, Duration.seconds(30))),
              ),
            ),
          }),
          Effect.delay("1 second"),
          FiberSet.run(releaseRecordRetries),
        );
      };

      const logReleaseFailure =
        (providerSessionId: ProviderSessionId) =>
        <E, R>(release: Effect.Effect<void, E, R>) =>
          release.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-failed", {
                providerSessionId,
                cause,
              }),
            ),
          );

      // A request the event pump is persisting for this runtime lands before
      // the cutoff, and once the entry is gone the pump persists no more for
      // it.
      const removeLiveEntry = Effect.fn("ProviderSessionManager.removeLiveEntry")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly onlyIfIdleGeneration?: number;
          readonly keepIfBusyOtherThan?: ReadonlyArray<ProviderThreadId>;
        }): Effect.fn.Return<readonly [Option.Option<LiveSessionEntry>, DateTime.Utc]> {
          const key = sessionKey(input.providerSessionId);
          const candidate = (yield* Ref.get(sessions)).get(key);
          if (candidate === undefined) {
            return [Option.none<LiveSessionEntry>(), yield* DateTime.now] as const;
          }
          const removed = yield* Effect.zip(
            Ref.modify(sessions, (current) => {
              const existing = current.get(key);
              if (existing !== candidate) {
                return [existing === undefined ? "gone" : "changed", current] as const;
              }
              if (
                input.onlyIfIdleGeneration !== undefined &&
                (existing.busyTurns.size > 0 ||
                  existing.idleGeneration !== input.onlyIfIdleGeneration)
              ) {
                return ["kept", current] as const;
              }
              const own = input.keepIfBusyOtherThan;
              if (
                own !== undefined &&
                [...existing.busyTurns].some(
                  (turnKey) => !own.some((id) => turnKey.startsWith(busyTurnPrefix(id))),
                )
              ) {
                return ["kept", current] as const;
              }
              const updated = new Map(current);
              updated.delete(key);
              return ["removed", updated] as const;
            }),
            DateTime.now,
          ).pipe(candidate.requestEventPermit.withPermits(1));
          const [outcome, releasedAt] = removed;
          if (outcome === "changed") return yield* removeLiveEntry(input);
          return [
            outcome === "removed" ? Option.some(candidate) : Option.none<LiveSessionEntry>(),
            releasedAt,
          ] as const;
        },
      );

      // Scope close can wedge on a misbehaving adapter finalizer (e.g. a
      // provider process that never yields its message stream).
      const closeScopeWithin = Effect.fn("ProviderSessionManager.closeScopeWithin")(function* (
        scope: Scope.Closeable,
        annotations: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
      ) {
        const closeFiber = yield* Scope.close(scope, Exit.void).pipe(
          Effect.exit,
          Effect.forkDetach({ startImmediately: true }),
        );
        const closeExit = yield* Fiber.join(closeFiber).pipe(
          Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
        );
        if (Option.isNone(closeExit)) {
          yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
            ...annotations,
            timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
          });
          yield* Fiber.join(closeFiber).pipe(
            Effect.flatMap((exit) =>
              Exit.isFailure(exit)
                ? Effect.logWarning("orchestration-v2.provider-session-scope-close-failed", {
                    ...annotations,
                    cause: exit.cause,
                  })
                : Effect.logInfo(
                    "orchestration-v2.provider-session-scope-close-completed-late",
                    annotations,
                  ),
            ),
            Effect.forkDetach,
          );
        }
        return closeExit;
      });

      const releaseEntry = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly detachedThreadId?: ThreadId;
        readonly cancelIdleFiber?: boolean;
        readonly onlyIfIdleGeneration?: number;
        readonly keepIfBusyOtherThan?: ReadonlyArray<ProviderThreadId>;
        readonly gracefulSubscribers?: boolean;
        /** A pin-ceiling release of a runtime with no probe: record unverified work. */
        readonly recordUnverifiedBackgroundWork?: boolean;
        /** A pin-ceiling release: record the running commands it stops. */
        readonly recordRunningCommandWork?: boolean;
      }) =>
        Effect.acquireUseRelease(
          removeLiveEntry(input),
          ([entry, releasedAt]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                Effect.gen(function* () {
                  const releasedBackgroundTasks = yield* readReleasedBackgroundTasks({
                    entry,
                    reason: input.reason,
                    ...(input.detachedThreadId === undefined
                      ? {}
                      : { detachedThreadId: input.detachedThreadId }),
                  });
                  const unverifiedBackgroundWorkTargets =
                    input.recordUnverifiedBackgroundWork === true
                      ? yield* readUnverifiedBackgroundWorkTargets({
                          entry,
                          ...(input.detachedThreadId === undefined
                            ? {}
                            : { detachedThreadId: input.detachedThreadId }),
                        })
                      : [];
                  const runningCommandWorkTargets =
                    input.recordRunningCommandWork === true
                      ? yield* readRunningCommandWorkTargets({
                          entry,
                          ...(input.detachedThreadId === undefined
                            ? {}
                            : { detachedThreadId: input.detachedThreadId }),
                        })
                      : [];
                  if (input.cancelIdleFiber !== false) {
                    yield* cancelIdleFiber(entry.idleFiber);
                  }
                  if (input.gracefulSubscribers === true) {
                    yield* endSubscribers(entry);
                  } else if (input.reason === "server_shutdown") {
                    yield* interruptSubscribers(entry);
                  } else {
                    yield* failSubscribers(
                      entry,
                      input.detail ?? `Provider session released: ${input.reason}.`,
                    );
                  }
                  const closeExit = yield* closeScopeWithin(entry.scope, {
                    providerSessionId: input.providerSessionId,
                    reason: input.reason,
                  });
                  const records = {
                    entry,
                    reason: input.reason,
                    ...(input.detail === undefined ? {} : { detail: input.detail }),
                    releasedBackgroundTasks,
                    releasedAt,
                    recordUnverifiedBackgroundWork: input.recordUnverifiedBackgroundWork ?? false,
                    unverifiedBackgroundWorkTargets,
                    recordRunningCommandWork: input.recordRunningCommandWork ?? false,
                    runningCommandWorkTargets,
                  };
                  const recorded = yield* Effect.exit(
                    writeReleaseRecords({ ...records, replaced: false }),
                  );
                  if (Exit.isFailure(recorded)) {
                    yield* retryReleaseRecords(records);
                    return yield* recorded;
                  }
                  if (Option.isSome(closeExit) && Exit.isFailure(closeExit.value)) {
                    return yield* Effect.failCause(closeExit.value.cause);
                  }
                }).pipe(
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: {
                      provider: entry.runtime.driver,
                      operation: "release",
                      reason: input.reason,
                    },
                  }),
                ),
            }),
          ([entry]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                // Revoke recorded credentials after process death, except those held by live replacements.
                Ref.get(sessions).pipe(
                  Effect.flatMap((current) =>
                    Effect.forEach(
                      entry.mcpCredentialIdByThread,
                      ([threadId, mcpCredentialId]) => {
                        // Only holders of this credential may prevent its revocation; stale credentials must not leak it.
                        const heldElsewhere =
                          isMcpCredentialReserved(threadId, mcpCredentialId) ||
                          Array.from(current.values()).some(
                            (other) =>
                              other !== entry &&
                              (other.attachedThreadIds.has(threadId) ||
                                other.mcpCredentialIdByThread.get(threadId) === mcpCredentialId),
                          );
                        return heldElsewhere
                          ? Effect.void
                          : clearMcpSession(threadId, mcpCredentialId);
                      },
                      { discard: true },
                    ),
                  ),
                ),
            }),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionReleaseError({
                providerSessionId: input.providerSessionId,
                reason: input.reason,
                cause,
              }),
            ),
          ),
        );

      /**
       * A live process keeps the MCP servers it started with, so a turn after a Tools change or
       * a sign-in reopens it, resuming the same conversation. Only an idle session that serves
       * this one thread and holds no background work is restarted; any other keeps its tools.
       */
      const releaseIfToolsChanged = Effect.fnUntraced(function* (
        entry: LiveSessionEntry,
        threadId: ThreadId,
      ): Effect.fn.Return<boolean> {
        const opened = entry.openedTools;
        if (
          opened === undefined ||
          opened.threadId !== threadId ||
          entry.busyTurns.size > 0 ||
          [...entry.attachedThreadIds].some((attached) => attached !== threadId)
        ) {
          return false;
        }
        const current = yield* currentToolsKey(threadId);
        if (current === undefined || current === opened.key) return false;
        const busy =
          entry.runtime.hasPendingBackgroundWork === undefined
            ? false
            : yield* entry.runtime.hasPendingBackgroundWork.pipe(
                Effect.catchCause(() => Effect.succeed(true)),
              );
        if (busy) return false;
        const providerSessionId = entry.runtime.providerSessionId;
        yield* Effect.logInfo("orchestration-v2.provider-session.tools-changed", {
          providerSessionId,
          threadId,
        });
        yield* releaseEntry({
          providerSessionId,
          reason: "tools_changed",
          onlyIfIdleGeneration: entry.idleGeneration,
          gracefulSubscribers: true,
        }).pipe(logReleaseFailure(providerSessionId));
        return !(yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
      });

      const releaseIfStillIdle = Effect.fn("ProviderSessionManager.releaseIfStillIdle")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly generation: number;
        }): Effect.fn.Return<void> {
          const key = sessionKey(input.providerSessionId);
          // Loop instead of recursing: an exempt pin has no ceiling, so nesting a call and a span
          // every idle window would grow without bound for as long as the work runs.
          while (true) {
            const current = yield* Ref.get(sessions);
            const entry = current.get(key);
            if (
              entry === undefined ||
              entry.busyTurns.size > 0 ||
              entry.idleGeneration !== input.generation
            ) {
              return;
            }
            // Capture runtime identity before yielding; replacements can reuse the session id.
            const probedRuntime = entry.runtime;
            let hasPendingWork = false;
            let probeFailed = false;
            let probeMissing = false;
            if (probedRuntime.hasPendingBackgroundWork === undefined) {
              // No probe: the session may hold work Houston cannot see, so it counts as pending
              // and is pinned to the ceiling, then recorded as unverified at the cap release.
              probeMissing = true;
              hasPendingWork = true;
            } else {
              const probed = yield* probedRuntime.hasPendingBackgroundWork.pipe(Effect.exit);
              if (Exit.isSuccess(probed)) {
                hasPendingWork = probed.value;
              } else if (Cause.hasInterruptsOnly(probed.cause)) {
                return;
              } else {
                // A broken probe pins for this window like pending work, but never exempts the cap.
                probeFailed = true;
                hasPendingWork = true;
                yield* Effect.logWarning(
                  "orchestration-v2.driver-session.idle-release-probe-failed",
                  { providerSessionId: input.providerSessionId, cause: probed.cause },
                );
              }
            }
            // Running roster work exempts the cap whether it dies with the process
            // or outlives it: released early, no live session receives the outliving
            // work's completion. No-probe and failed probes never exempt. A failed
            // exemption read stays capped rather than pinning on a stale roster.
            let exempt = false;
            if (hasPendingWork && !probeFailed && !probeMissing) {
              exempt = yield* readRunningBackgroundWork(entry).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "orchestration-v2.driver-session.idle-release-roster-read-failed",
                    { providerSessionId: input.providerSessionId, cause },
                  ).pipe(Effect.as(false)),
                ),
              );
            }
            if (hasPendingWork) {
              const now = yield* Clock.currentTimeMillis;
              const pinnedSinceMs = entry.pinnedSinceMs ?? now;
              if (exempt || now - pinnedSinceMs < maxIdlePinMs) {
                const shouldContinuePin = yield* Ref.modify(sessions, (latest) => {
                  const latestEntry = latest.get(key);
                  if (
                    latestEntry === undefined ||
                    latestEntry.busyTurns.size > 0 ||
                    latestEntry.idleGeneration !== input.generation ||
                    latestEntry.runtime !== probedRuntime
                  ) {
                    return [false, latest] as const;
                  }
                  const updated = new Map(latest);
                  updated.set(key, { ...latestEntry, pinnedSinceMs });
                  return [true, updated] as const;
                });
                if (!shouldContinuePin) {
                  return;
                }
                yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
                  providerSessionId: input.providerSessionId,
                  pinnedForMs: now - pinnedSinceMs,
                });
                // Recheck on this fiber; scheduleIdleReleaseInternal would interrupt it and self-deadlock.
                const retryTimeoutMs = yield* idleTimeoutForSession(probedRuntime);
                yield* Effect.sleep(Duration.millis(retryTimeoutMs));
                continue;
              }
              yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
                providerSessionId: input.providerSessionId,
                pinnedForMs: now - pinnedSinceMs,
              });
            }
            // Adapter probes yield; guard busyTurns and idleGeneration atomically when removing the entry.
            // Reaching here with pending work means the pin ceiling expired unexempted: a no-probe
            // runtime records unverified work, and a non-process-bound one (Codex) records the
            // running commands it stops, where a process-bound runtime records its roster.
            yield* releaseEntry({
              providerSessionId: input.providerSessionId,
              reason: "idle_timeout",
              cancelIdleFiber: false,
              onlyIfIdleGeneration: input.generation,
              recordUnverifiedBackgroundWork: probeMissing,
              recordRunningCommandWork:
                hasPendingWork &&
                !probeMissing &&
                probedRuntime.backgroundTasksEndWithProcess !== true,
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                  providerSessionId: input.providerSessionId,
                  cause,
                }),
              ),
            );
            return;
          }
        },
      );

      const withActivityError = <A, E, R>(
        providerSessionId: ProviderSessionId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ProviderSessionActivityError, R> =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionActivityError({
                providerSessionId,
                cause,
              }),
            ),
          ),
        );

      // Provider activity restarts the pin budget, so background work that keeps
      // reporting progress (a long Claude workflow) is never cut off; only work
      // that went silent for maxIdlePinMs is released. Progress events can be
      // frequent, so keep this untraced.
      const scheduleIdleReleaseInternal = Effect.fnUntraced(function* (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) {
        const key = sessionKey(providerSessionId);
        const current = yield* Ref.get(sessions);
        const entry = current.get(key);
        if (entry === undefined || entry.busyTurns.size > 0) {
          return;
        }

        yield* cancelIdleFiber(entry.idleFiber);
        const generation = entry.idleGeneration + 1;
        const releaseTimeoutMs = yield* idleTimeoutForSession(entry.runtime);
        const idleFiber = yield* Effect.sleep(Duration.millis(releaseTimeoutMs)).pipe(
          Effect.andThen(releaseIfStillIdle({ providerSessionId, generation })),
          TraceContext.withoutTurnContext,
          Effect.forkIn(layerScope),
        );
        yield* Ref.update(sessions, (latest) => {
          const latestEntry = latest.get(key);
          if (latestEntry === undefined || latestEntry.busyTurns.size > 0) {
            return latest;
          }
          const updated = new Map(latest);
          updated.set(key, {
            ...latestEntry,
            idleGeneration: generation,
            idleFiber,
            ...(options?.providerActivity === true ? { pinnedSinceMs: null } : {}),
          });
          return updated;
        });
      });

      const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
        withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

      const touchActivity = (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) =>
        withActivityError(
          providerSessionId,
          scheduleIdleReleaseInternal(providerSessionId, options),
        );

      const attachThread = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        withActivityError(
          input.providerSessionId,
          Ref.modify(sessions, (current) => {
            const entry = current.get(sessionKey(input.providerSessionId));
            if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
              return [undefined, current] as const;
            }
            const updated = new Map(current);
            updated.set(sessionKey(input.providerSessionId), {
              ...entry,
              attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
            });
            return [entry.runtime, updated] as const;
          }),
        );

      const removeThreadAttachment = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry === undefined ||
            entry.runtime !== input.runtime ||
            !entry.attachedThreadIds.has(input.threadId)
          ) {
            return current;
          }
          const attachedThreadIds = new Set(entry.attachedThreadIds);
          attachedThreadIds.delete(input.threadId);
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.delete(input.threadId);
          // In place: the event pump reads this map through the entry it started with.
          entry.traceContextByThread.delete(input.threadId);
          const updated = new Map(current);
          updated.set(key, {
            ...entry,
            attachedThreadIds,
            loadedProviderThreadKeyByThread,
          });
          return updated;
        });

      const isProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.get(sessions).pipe(
          Effect.map(
            (current) =>
              current
                .get(sessionKey(input.providerSessionId))
                ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
          ),
        );

      const markProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) {
            return current;
          }
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
          const updated = new Map(current);
          updated.set(key, { ...entry, loadedProviderThreadKeyByThread });
          return updated;
        });

      const ensureThreadAttached = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.suspend(() => {
          let attachedTo: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
          let preparedForCleanup: PreparedMcpCredential | undefined;
          let reservationDropped = false;
          const dropReservation = () => {
            if (!reservationDropped && preparedForCleanup?.mcpCredentialId !== undefined) {
              reservationDropped = true;
              dropMcpCredentialReservation(input.threadId, preparedForCleanup.mcpCredentialId);
            }
          };
          // Lock attach through rollback so concurrent attaches cannot observe an attachment about to be undone.
          const attach = Effect.gen(function* () {
            const attached = yield* attachThread(input).pipe(
              // Record without interruption so cleanup undoes only this call's attachment.
              Effect.tap((runtime) => Effect.sync(() => (attachedTo = runtime))),
              Effect.uninterruptible,
            );
            if (attached !== undefined) {
              const prepared = yield* prepareMcpSession(input.threadId, input.providerInstanceId);
              preparedForCleanup = prepared;
              if (prepared.mcpCredentialId !== undefined) {
                const mcpCredentialId = prepared.mcpCredentialId;
                yield* Ref.update(sessions, (current) => {
                  const key = sessionKey(input.providerSessionId);
                  const entry = current.get(key);
                  if (entry === undefined) return current;
                  const mcpCredentialIdByThread = new Map(entry.mcpCredentialIdByThread);
                  mcpCredentialIdByThread.set(input.threadId, mcpCredentialId);
                  const updated = new Map(current);
                  updated.set(key, { ...entry, mcpCredentialIdByThread });
                  return updated;
                });
              }
              const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (entry !== undefined) {
                yield* withActivityError(
                  input.providerSessionId,
                  writeProviderSessionEvents({
                    runtime: entry.runtime,
                    threadIds: [input.threadId],
                    type: "provider-session.attached",
                    payload: entry.runtime.providerSession,
                  }),
                );
              }
            }
          }).pipe(
            Effect.onError(() =>
              attachedTo === undefined
                ? Effect.void
                : removeThreadAttachment({ ...input, runtime: attachedTo }).pipe(
                    Effect.andThen(
                      Effect.suspend(() => {
                        dropReservation();
                        // Other live processes hold reused MCP credentials; revocation would break their clients.
                        if (preparedForCleanup?.issued !== true) return Effect.void;
                        const mcpCredentialId = preparedForCleanup.mcpCredentialId;
                        const attachedRuntime = attachedTo;
                        return Ref.get(sessions).pipe(
                          Effect.flatMap((current) =>
                            (mcpCredentialId !== undefined &&
                              isMcpCredentialReserved(input.threadId, mcpCredentialId)) ||
                            Array.from(current.values()).some(
                              (other) =>
                                other.runtime !== attachedRuntime &&
                                (other.attachedThreadIds.has(input.threadId) ||
                                  (mcpCredentialId !== undefined &&
                                    other.mcpCredentialIdByThread.get(input.threadId) ===
                                      mcpCredentialId)),
                            )
                              ? Effect.void
                              : clearMcpSession(input.threadId, mcpCredentialId),
                          ),
                        );
                      }),
                    ),
                  ),
            ),
          );
          return threadAttachment
            .withLock(threadAttachmentKey(input), attach)
            .pipe(Effect.ensuring(Effect.sync(dropReservation)));
        });

      // Marks only the entry this runtime belongs to: a released or replaced session must not
      // gain a busy turn that never ends. Succeeds with whether the turn was marked.
      const markBusy = (
        providerSessionId: ProviderSessionId,
        turnKey: string,
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const marked = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || entry.runtime !== runtime) {
                return [undefined, current] as const;
              }
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns: new Set(entry.busyTurns).add(turnKey),
                idleFiber: null,
                pinnedSinceMs: null,
              });
              return [{ idleFiber: entry.idleFiber }, updated] as const;
            });
            if (marked === undefined) return false;
            yield* cancelIdleFiber(marked.idleFiber);
            return true;
          }),
        );

      const markIdle = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        runOrdinal: number,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            yield* Ref.update(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined) {
                return current;
              }
              const busyTurns = new Set(entry.busyTurns);
              busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns,
              });
              return updated;
            });
            yield* scheduleIdleReleaseInternal(providerSessionId);
            yield* scheduleThreadUnload(providerSessionId, providerThreadId);
          }),
        );

      const hasBusyTurn = (entry: LiveSessionEntry, providerThreadId: ProviderThreadId) => {
        const prefix = busyTurnPrefix(providerThreadId);
        for (const turnKey of entry.busyTurns) {
          if (turnKey.startsWith(prefix)) return true;
        }
        return false;
      };

      const updateIdleThreadUnload = (
        providerSessionId: ProviderSessionId,
        threadId: ThreadId,
        update: (current: IdleThreadUnload | undefined) => IdleThreadUnload | undefined,
      ) =>
        Ref.modify(sessions, (current) => {
          const key = sessionKey(providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) return [undefined, current] as const;
          const previous = entry.idleThreadUnloads.get(threadId);
          const next = update(previous);
          const idleThreadUnloads = new Map(entry.idleThreadUnloads);
          if (next === undefined) idleThreadUnloads.delete(threadId);
          else idleThreadUnloads.set(threadId, next);
          const updated = new Map(current);
          updated.set(key, { ...entry, idleThreadUnloads });
          return [previous, updated] as const;
        });

      /**
       * Called before the thread is resumed or given a turn, so an unload
       * cannot land between a resume that found the thread loaded and the turn
       * that relies on it.
       */
      const holdThreadLoaded = Effect.fn("ProviderSessionManager.holdThreadLoaded")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThread: OrchestrationV2ProviderThread;
        }) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          if (
            entry === undefined ||
            !entry.supportsMultipleProviderThreads ||
            entry.exposedRuntime.unloadThread === undefined ||
            input.providerThread.nativeThreadRef === null
          ) {
            return;
          }
          const previous = yield* updateIdleThreadUnload(
            input.providerSessionId,
            input.threadId,
            (current) => ({
              providerThread: input.providerThread,
              generation: (current?.generation ?? 0) + 1,
              fiber: null,
            }),
          );
          yield* cancelIdleFiber(previous?.fiber ?? null);
        },
      );

      const scheduleThreadUnload = Effect.fn("ProviderSessionManager.scheduleThreadUnload")(
        function* (providerSessionId: ProviderSessionId, providerThreadId: ProviderThreadId) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (entry === undefined || hasBusyTurn(entry, providerThreadId)) return;
          const tracked = Array.from(entry.idleThreadUnloads).find(
            ([, pending]) => pending.providerThread.id === providerThreadId,
          );
          if (tracked === undefined) return;
          const [threadId, pending] = tracked;
          const generation = pending.generation + 1;
          const fiber = yield* Effect.sleep(Duration.millis(idleTimeoutMs)).pipe(
            Effect.andThen(unloadIdleThread({ providerSessionId, threadId, generation })),
            TraceContext.withoutTurnContext,
            Effect.forkIn(layerScope),
          );
          const previous = yield* updateIdleThreadUnload(providerSessionId, threadId, (current) =>
            current?.generation === pending.generation
              ? { ...current, generation, fiber }
              : current,
          );
          yield* cancelIdleFiber(
            previous?.generation === pending.generation ? previous.fiber : fiber,
          );
        },
      );

      const unloadIdleThread = Effect.fn("ProviderSessionManager.unloadIdleThread")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly generation: number;
        }): Effect.fn.Return<void> {
          const outcome = yield* threadAttachment.withLock(
            threadAttachmentKey(input),
            Effect.gen(function* () {
              const key = sessionKey(input.providerSessionId);
              const entry = (yield* Ref.get(sessions)).get(key);
              const pending = entry?.idleThreadUnloads.get(input.threadId);
              const unloadThread = entry?.exposedRuntime.unloadThread;
              if (
                entry === undefined ||
                pending === undefined ||
                pending.generation !== input.generation ||
                unloadThread === undefined ||
                !entry.attachedThreadIds.has(input.threadId) ||
                hasBusyTurn(entry, pending.providerThread.id)
              ) {
                return "skipped" as const;
              }
              // Unloading kills background terminals; keep threads with pending work loaded.
              const hasPendingWork =
                entry.runtime.hasPendingBackgroundWorkForThread === undefined
                  ? false
                  : yield* entry.runtime
                      .hasPendingBackgroundWorkForThread(pending.providerThread)
                      .pipe(Effect.catchCause(() => Effect.succeed(false)));
              if (hasPendingWork) return "deferred" as const;
              const unloading = yield* Ref.modify(sessions, (current) => {
                const latest = current.get(key);
                if (
                  latest?.runtime !== entry.runtime ||
                  latest.idleThreadUnloads.get(input.threadId)?.generation !== input.generation
                ) {
                  return [false, current] as const;
                }
                const loadedProviderThreadKeyByThread = new Map(
                  latest.loadedProviderThreadKeyByThread,
                );
                loadedProviderThreadKeyByThread.delete(input.threadId);
                const idleThreadUnloads = new Map(latest.idleThreadUnloads);
                idleThreadUnloads.delete(input.threadId);
                const updated = new Map(current);
                updated.set(key, {
                  ...latest,
                  loadedProviderThreadKeyByThread,
                  idleThreadUnloads,
                });
                return [true, updated] as const;
              });
              if (!unloading) return "skipped" as const;
              yield* unloadThread({ providerThread: pending.providerThread }).pipe(
                Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.driver-session.idle-unload-failed", {
                    providerSessionId: input.providerSessionId,
                    threadId: input.threadId,
                    providerThreadId: pending.providerThread.id,
                    cause,
                  }),
                ),
              );
              return "unloaded" as const;
            }),
          );
          // Wait outside the lock so the next attach is not blocked.
          if (outcome === "deferred") {
            yield* Effect.sleep(Duration.millis(idleTimeoutMs));
            return yield* unloadIdleThread(input);
          }
        },
      );

      const observeActivity = (
        providerSessionId: ProviderSessionId,
        activity: Effect.Effect<void, ProviderSessionActivityError>,
      ) =>
        activity.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
              providerSessionId,
              cause,
            }),
          ),
        );

      const makeEventSubscription = Effect.fn("ProviderSessionManager.makeEventSubscription")(
        function* (
          subscribers: Ref.Ref<
            ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
          >,
        ): Effect.fn.Return<ProviderAdapter.ProviderAdapterV2EventSubscription> {
          const queue = yield* Queue.unbounded<ProviderSessionEventSignal, Cause.Done>();
          const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
          yield* Ref.update(subscribers, (current) => {
            const updated = new Map(current);
            updated.set(subscriberId, queue);
            return updated;
          });
          const close = Ref.modify(subscribers, (current) => {
            if (!current.has(subscriberId)) {
              return [false, current] as const;
            }
            const updated = new Map(current);
            updated.delete(subscriberId);
            return [true, updated] as const;
          }).pipe(
            Effect.flatMap((removed) =>
              removed
                ? Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid)
                : Effect.void,
            ),
          );
          const events = Stream.fromQueue(queue).pipe(
            Stream.mapEffect((signal) =>
              signal.type === "event"
                ? Effect.succeed(signal.event)
                : Effect.failCause(signal.cause),
            ),
            Stream.ensuring(close),
          );
          return { events, close } satisfies ProviderAdapter.ProviderAdapterV2EventSubscription;
        },
      );

      // A thread can switch models between turns on one session; its events name the current one.
      const refreshThreadModel = (
        providerSessionId: ProviderSessionId,
        threadId: ThreadId,
        model: string | undefined,
      ) =>
        Ref.get(sessions).pipe(
          Effect.map((current) => {
            const entry = current.get(sessionKey(providerSessionId));
            const context = entry?.traceContextByThread.get(threadId);
            const family = TraceContext.modelFamily(model);
            if (entry === undefined || context === undefined || family === undefined) return;
            entry.traceContextByThread.set(threadId, { ...context, model: family });
          }),
        );

      const decorateRuntime = (
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        eventSubscribers: Ref.Ref<
          ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
        >,
        stopRequestedTurns: Set<ProviderTurnId>,
      ): ProviderAdapter.ProviderAdapterV2SessionRuntime => {
        const providerSessionId = runtime.providerSessionId;
        const subscribeEvents = makeEventSubscription(eventSubscribers);
        const turnMetrics = (operation: string, model?: string) =>
          withMetrics({
            counter: providerTurnsTotal,
            ...(operation === "send" ? { timer: providerTurnDuration } : {}),
            attributes: {
              provider: runtime.driver,
              operation,
              modelFamily: normalizeModelMetricLabel(model),
            },
          });
        return {
          ...runtime,
          // Pi replaces its session snapshot as metadata changes.
          get providerSession() {
            return runtime.providerSession;
          },
          subscribeEvents,
          events: Stream.unwrap(
            subscribeEvents.pipe(Effect.map((subscription) => subscription.events)),
          ),
          ensureThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(runtime.ensureThread(input)),
              Effect.tap(() =>
                refreshThreadModel(providerSessionId, input.threadId, input.modelSelection.model),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                  }),
                }),
              ),
            ),
          resumeThread: (input) => {
            const threadId = input.threadId ?? input.providerThread.appThreadId;
            if (threadId === null || threadId === undefined) {
              return runtime.resumeThread(input);
            }
            const providerThreadKey = providerThreadLoadKey({
              providerThread: input.providerThread,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(input.runtimePolicy === undefined ? {} : { runtimePolicy: input.runtimePolicy }),
            });
            return observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
              ),
              Effect.flatMap((loaded) =>
                loaded ? Effect.succeed(input.providerThread) : runtime.resumeThread(input),
              ),
              Effect.tap(() =>
                refreshThreadModel(providerSessionId, threadId, input.modelSelection?.model),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            );
          },
          forkThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.targetThreadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(runtime.forkThread(input)),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.targetThreadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            ),
          startTurn: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              // Failed or stopped starts may omit turn.terminal; clear their turns so sessions can idle.
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                Effect.acquireUseRelease(
                  markBusy(
                    providerSessionId,
                    busyTurnKey(input.providerThread.id, input.runOrdinal),
                    runtime,
                  ).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
                        providerSessionId,
                        cause,
                      }).pipe(Effect.as(true)),
                    ),
                    // A release between attach and markBusy leaves nothing to mark: fail the
                    // start instead of running it on a runtime being torn down.
                    Effect.flatMap((marked) =>
                      marked
                        ? Effect.void
                        : Effect.fail(
                            new ProviderAdapter.ProviderAdapterTurnStartError({
                              driver: runtime.driver,
                              threadId: input.threadId,
                              providerThreadId: input.providerThread.id,
                              runId: input.runId,
                              cause: "The provider session was released while the turn started.",
                            }),
                          ),
                    ),
                  ),
                  () =>
                    runtime.startTurn(input).pipe(turnMetrics("send", input.modelSelection.model)),
                  (_, exit) =>
                    Exit.isFailure(exit)
                      ? observeActivity(
                          providerSessionId,
                          markIdle(providerSessionId, input.providerThread.id, input.runOrdinal),
                        )
                      : Effect.void,
                ),
              ),
            ),
          steerTurn: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(runtime.steerTurn(input).pipe(turnMetrics("steer"))),
            ),
          // A provider starved of memory can stop answering, so no caller may wait on it unbounded.
          interruptTurn: (input) =>
            Effect.sync(() => stopRequestedTurns.add(input.providerTurnId)).pipe(
              Effect.andThen(observeActivity(providerSessionId, touchActivity(providerSessionId))),
              Effect.andThen(
                runtime.interruptTurn(input).pipe(
                  Effect.timeoutOrElse({
                    duration: PROVIDER_INTERRUPT_TIMEOUT_MS,
                    orElse: () =>
                      Effect.fail(
                        new ProviderAdapter.ProviderAdapterInterruptTimeoutError({
                          driver: runtime.driver,
                          providerThreadId: input.providerThread.id,
                          providerTurnId: input.providerTurnId,
                          timeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                        }),
                      ),
                  }),
                  turnMetrics("interrupt"),
                ),
              ),
            ),
          respondToRuntimeRequest: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(
                runtime
                  .respondToRuntimeRequest(input)
                  .pipe(turnMetrics("runtime-request-response")),
              ),
            ),
        };
      };

      const persistProviderSessionUpdate = Effect.fn(
        "ProviderSessionManager.persistProviderSessionUpdate",
      )(
        function* (
          entry: LiveSessionEntry,
          event: Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { readonly type: "provider_session.updated" }
          >,
        ) {
          const current = (yield* Ref.get(sessions)).get(
            sessionKey(entry.runtime.providerSessionId),
          );
          if (current?.runtime !== entry.runtime) {
            return;
          }
          yield* writeProviderSessionEvents({
            runtime: entry.runtime,
            threadIds: current.attachedThreadIds,
            type: "provider-session.updated",
            payload: event.providerSession,
          });
        },
        (effect, entry, _event) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              }),
            ),
          ),
      );

      // The pump serves every thread of the session; each event gets its own thread's context.
      const withEventTraceContext = <A, E, R>(
        entry: LiveSessionEntry,
        event: ProviderAdapter.ProviderAdapterV2Event,
        pump: Effect.Effect<A, E, R>,
      ) =>
        Ref.get(sessions).pipe(
          Effect.flatMap((current) => {
            const latest = current.get(sessionKey(entry.runtime.providerSessionId));
            const attached =
              latest?.runtime === entry.runtime
                ? latest.attachedThreadIds
                : entry.attachedThreadIds;
            const threadId =
              providerEventThreadId(event) ??
              (attached.size === 1 ? attached.values().next().value : undefined);
            const context =
              threadId === undefined
                ? {}
                : (entry.traceContextByThread.get(threadId) ?? { threadId });
            return pump.pipe(TraceContext.withinTraceContext(context));
          }),
        );

      // Every adapter's events pass through the pump, so this covers each one that reports retries.
      const makeRetryBudget = (entry: LiveSessionEntry) => {
        interface RetryWindow {
          item: ProviderRetryItem;
          readonly openedAtMs: number;
          /** The delays the provider announced in this window, waited out before the budget counts. */
          statedWaitMs: number;
          timer: Fiber.Fiber<void> | undefined;
        }
        // A stated delay or reset time is waited out in full; the budget counts after it.
        const waitedMs = (window: RetryWindow) => {
          const resetAt = window.item.failure.resetAt;
          const resetMs = resetAt == null ? Number.NaN : Date.parse(resetAt);
          return Math.max(
            window.statedWaitMs,
            Number.isFinite(resetMs) ? resetMs - window.openedAtMs : 0,
          );
        };
        const windows = new Map<ProviderTurnId, RetryWindow>();
        const exceeded = new Map<
          ProviderTurnId,
          { readonly item: ProviderRetryItem; readonly failure: OrchestrationV2ProviderFailure }
        >();
        const closeWindow = (providerTurnId: ProviderTurnId) => {
          const timer = windows.get(providerTurnId)?.timer;
          windows.delete(providerTurnId);
          return timer === undefined ? Effect.void : Fiber.interrupt(timer);
        };
        const stopExceededRetry = Effect.fn("ProviderSessionManager.stopExceededRetry")(
          function* (window: RetryWindow) {
            const { providerThreadId, providerTurnId, threadId } = window.item;
            // A user's Stop already in flight keeps its interrupted outcome.
            if (
              windows.get(providerTurnId) !== window ||
              entry.stopRequestedTurns.has(providerTurnId)
            )
              return;
            const current = (yield* Ref.get(sessions)).get(
              sessionKey(entry.runtime.providerSessionId),
            );
            if (current?.runtime !== entry.runtime) return;
            const { providerThread } = yield* projectionStore.getProviderControlContext(threadId, {
              providerThreadId,
              providerTurnId,
            });
            if (providerThread === undefined || windows.get(providerTurnId) !== window) return;
            const retriedMs = (yield* Clock.currentTimeMillis) - window.openedAtMs;
            windows.delete(providerTurnId);
            exceeded.set(providerTurnId, {
              item: window.item,
              failure: retryBudgetFailure(window.item.failure, retriedMs, waitedMs(window)),
            });
            yield* Effect.logWarning("orchestration-v2.provider-retry-budget-exceeded", {
              providerSessionId: entry.runtime.providerSessionId,
              providerTurnId,
              retriedMs,
              waitedMs: waitedMs(window),
              limitMs: PROVIDER_RETRY_BUDGET_MS,
            });
            // A stop that ends the turn later still reports the retry failure.
            yield* entry.runtime.interruptTurn({ providerThread, providerTurnId }).pipe(
              Effect.timeoutOrElse({
                duration: PROVIDER_INTERRUPT_TIMEOUT_MS,
                orElse: () =>
                  Effect.logWarning("orchestration-v2.provider-retry-budget-stop-timed-out", {
                    providerSessionId: entry.runtime.providerSessionId,
                    providerTurnId,
                    timeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  }),
              }),
            );
          },
          (effect) =>
            effect.pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.provider-retry-budget-stop-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
        );
        const armTimer = Effect.fnUntraced(function* (window: RetryWindow, nowMs: number) {
          if (window.timer !== undefined) yield* Fiber.interrupt(window.timer);
          const deadlineMs = window.openedAtMs + waitedMs(window) + PROVIDER_RETRY_BUDGET_MS;
          window.timer = yield* Effect.sleep(Duration.millis(Math.max(0, deadlineMs - nowMs))).pipe(
            Effect.andThen(stopExceededRetry(window)),
            Effect.forkIn(entry.scope, { startImmediately: true }),
          );
        });
        const trackRetryRow = Effect.fnUntraced(function* (
          event: Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { readonly type: "turn_item.updated" }
          >,
          retryItem: ProviderRetryItem,
        ) {
          const id = retryItem.providerTurnId;
          const stopped = exceeded.get(id);
          if (stopped !== undefined) {
            // A turn already being stopped for its budget opens no new window.
            if (retryItem.status === "running") return event;
            const failedRow: ProviderAdapter.ProviderAdapterV2Event = {
              ...event,
              turnItem: {
                ...retryItem,
                status: "failed",
                title:
                  stopped.failure.class === "usage_limit"
                    ? "Usage limit reached"
                    : "Provider error",
                failure: stopped.failure,
              },
            };
            return failedRow;
          }
          if (retryItem.status !== "running") {
            yield* closeWindow(id);
            return event;
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const open = windows.get(id);
          if (open === undefined) {
            const window: RetryWindow = {
              item: retryItem,
              openedAtMs: nowMs,
              statedWaitMs: retryItem.retry.retryDelayMs ?? 0,
              timer: undefined,
            };
            windows.set(id, window);
            yield* armTimer(window, nowMs);
            return event;
          }
          const before = waitedMs(open);
          // A new attempt adds its stated delay; a repeated notice of the same attempt adds nothing.
          if (retryItem.retry.attempt !== open.item.retry.attempt) {
            open.statedWaitMs += retryItem.retry.retryDelayMs ?? 0;
          }
          open.item = retryItem;
          if (waitedMs(open) !== before) yield* armTimer(open, nowMs);
          return event;
        });
        // Runs for every provider event, so it stays untraced.
        return Effect.fnUntraced(function* (event: ProviderAdapter.ProviderAdapterV2Event) {
          const retryItem =
            event.type === "turn_item.updated" ? providerRetryItem(event.turnItem) : undefined;
          if (event.type === "turn_item.updated" && retryItem !== undefined) {
            return yield* trackRetryRow(event, retryItem);
          }
          const outputThreadId = providerOutputThreadId(event);
          if (outputThreadId !== undefined) {
            for (const [id, window] of windows) {
              if (window.item.threadId === outputThreadId) yield* closeWindow(id);
            }
            return event;
          }
          if (event.type === "provider_turn.updated") {
            if (event.providerTurn.status === "running") return event;
            yield* closeWindow(event.providerTurn.id);
            if (
              exceeded.get(event.providerTurn.id) === undefined ||
              (event.providerTurn.status !== "interrupted" &&
                event.providerTurn.status !== "cancelled")
            )
              return event;
            const failedTurn: ProviderAdapter.ProviderAdapterV2Event = {
              ...event,
              providerTurn: { ...event.providerTurn, status: "failed" },
            };
            return failedTurn;
          }
          if (event.type !== "turn.terminal") return event;
          const id = event.providerTurnId;
          yield* closeWindow(id);
          entry.stopRequestedTurns.delete(id);
          const stopped = exceeded.get(id);
          exceeded.delete(id);
          if (
            stopped === undefined ||
            (event.status !== "interrupted" && event.status !== "cancelled")
          )
            return event;
          const failedTerminal: ProviderAdapter.ProviderAdapterV2Event = {
            type: "turn.terminal",
            driver: event.driver,
            providerThreadId: event.providerThreadId,
            providerTurnId: id,
            runOrdinal: event.runOrdinal,
            failureItemOrdinal: stopped.item.ordinal,
            status: "failed",
            failure: stopped.failure,
            retry: stopped.item.retry,
            ...(stopped.item.startedAt === null ? {} : { retryStartedAt: stopped.item.startedAt }),
            threadDisposition: event.threadDisposition,
          };
          return failedTerminal;
        });
      };

      const startEventPump = (entry: LiveSessionEntry) => {
        let stoppedByProvider = false;
        let lastSessionStatus = entry.runtime.providerSession.status;
        const applyRetryBudget = makeRetryBudget(entry);
        const pumpEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          Effect.suspend(() => {
            if (shutdownSignal.received) return Effect.void;
            // Live output bypasses persistence and subscribers so floods cannot delay domain events.
            if (event.type === "command_output.delta") {
              return commandOutput.append(event);
            }
            if (event.type === "prompt_suggestion.updated") {
              return SubscriptionRef.update(promptSuggestionStore, (current) => {
                const next = new Map(current);
                next.delete(event.threadId);
                next.set(event.threadId, { runId: event.runId, text: event.text });
                for (const threadId of next.keys()) {
                  if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
                  next.delete(threadId);
                }
                return next;
              });
            }
            // Houston: a query process can exit under a live session, after the run's last event.
            if (event.type === "background_work.lost") {
              return writeLostBackgroundWork(
                {
                  readRuns: (threadId) =>
                    projectionStore
                      .getThreadRecords(threadId, ["runs"])
                      .pipe(Effect.map(({ runs }) => runs)),
                  eventSink,
                  allocateEventId: idAllocator.allocate.event({
                    threadId: event.threadId,
                    providerSessionId: entry.runtime.providerSessionId,
                  }),
                },
                {
                  threadId: event.threadId,
                  providerThreadId: event.providerThreadId,
                  tasks: event.tasks,
                  cause: "provider_exit",
                },
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.lost-background-work-write-failed", {
                    providerSessionId: entry.runtime.providerSessionId,
                    providerThreadId: event.providerThreadId,
                    cause,
                  }),
                ),
              );
            }
            const releaseLiveOutput =
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              !isOrchestrationV2WorkActive(event.turnItem.status)
                ? commandOutput.finish({
                    threadId: event.turnItem.threadId,
                    itemId: event.turnItem.id,
                  })
                : Effect.void;
            // Metadata can change while idle without extending the runtime's lifetime.
            const metadataOnly =
              event.type === "provider_session.updated" &&
              event.providerSession.status === lastSessionStatus;
            if (event.type === "provider_session.updated") {
              lastSessionStatus = event.providerSession.status;
              if (lastSessionStatus === "stopped") stoppedByProvider = true;
            }
            return observeActivity(
              entry.runtime.providerSessionId,
              event.type === "turn.terminal"
                ? markIdle(
                    entry.runtime.providerSessionId,
                    event.providerThreadId,
                    event.runOrdinal,
                  )
                : metadataOnly
                  ? Effect.void
                  : touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
            ).pipe(
              Effect.andThen(
                event.type === "provider_session.updated"
                  ? persistProviderSessionUpdate(entry, event)
                  : Effect.void,
              ),
              Effect.andThen(
                Effect.gen(function* () {
                  if (
                    event.type === "provider_thread.updated" &&
                    event.providerThread.status === "error"
                  ) {
                    const threadId = event.providerThread.appThreadId;
                    yield* Ref.update(sessions, (sessions) => {
                      const key = sessionKey(entry.runtime.providerSessionId);
                      const latest = sessions.get(key);
                      if (latest?.runtime !== entry.runtime || threadId === null) return sessions;
                      const loadedProviderThreadKeyByThread = new Map(
                        latest.loadedProviderThreadKeyByThread,
                      );
                      loadedProviderThreadKeyByThread.delete(threadId);
                      return new Map(sessions).set(key, {
                        ...latest,
                        loadedProviderThreadKeyByThread,
                      });
                    });
                  }
                  // Some providers can block before a run subscriber exists
                  // (project trust, login, or session-switch hooks). Persist
                  // their runless request artifacts directly so the normal Houston
                  // request UI can answer them and unblock session setup.
                  const threadId = sessionScopedRuntimeRequestThreadId(event);
                  if (threadId !== undefined) {
                    yield* Effect.gen(function* () {
                      const current = (yield* Ref.get(sessions)).get(
                        sessionKey(entry.runtime.providerSessionId),
                      );
                      if (current?.runtime !== entry.runtime) return;
                      yield* providerEventIngestor
                        .ingestNormalized({
                          providerSessionId: entry.runtime.providerSessionId,
                          providerInstanceId: entry.runtime.instanceId,
                          threadId,
                          event,
                        })
                        .pipe(
                          Effect.mapError(
                            (cause) =>
                              new ProviderAdapter.ProviderAdapterEventStreamError({
                                driver: entry.runtime.driver,
                                providerSessionId: entry.runtime.providerSessionId,
                                cause,
                              }),
                          ),
                        );
                    }).pipe(entry.requestEventPermit.withPermits(1));
                    return;
                  }
                  yield* publishToSubscribers(entry.eventSubscribers, { type: "event", event });
                  yield* releaseLiveOutput;
                }),
              ),
            );
          });
        return entry.runtime.events.pipe(
          // Several adapters never end their event stream, and a parked pump retains the whole session.
          Stream.interruptWhen(Deferred.await(entry.scopeClosed)),
          // No span per event: the fiber has no parent (withoutTurnContext), so the work an event
          // does starts traces of its own, and an event that only passes through costs none.
          Stream.runForEach((event) =>
            withEventTraceContext(
              entry,
              event,
              applyRetryBudget(event).pipe(Effect.flatMap(pumpEvent)),
            ),
          ),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              if (shutdownSignal.received) return;
              const current = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (current?.runtime !== entry.runtime) {
                return;
              }
              if (stoppedByProvider && Exit.isSuccess(exit)) {
                yield* releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  gracefulSubscribers: true,
                }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
                return;
              }
              // Subscribers read an interrupt as server shutdown, so keep it for that.
              const cause =
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? exit.cause
                  : Cause.fail(
                      new ProviderAdapter.ProviderAdapterEventStreamError({
                        driver: entry.runtime.driver,
                        providerSessionId: entry.runtime.providerSessionId,
                        cause: "Provider event stream ended unexpectedly.",
                      }),
                    );
              yield* publishToSubscribers(entry.eventSubscribers, {
                type: "failure",
                cause,
              });
              yield* Ref.set(entry.eventSubscribers, new Map());
              // lastError is the thread banner, so it gets the same bounded
              // message as a failed turn; the raw cause survives only in the log.
              yield* Effect.logWarning("orchestration-v2.provider-session-runtime-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              });
              yield* releaseEntry({
                providerSessionId: entry.runtime.providerSessionId,
                reason: "runtime_error",
                detail: makeProviderFailure({ cause }).message,
              }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            }),
          ),
          TraceContext.withoutTurnContext,
          Effect.forkIn(layerScope),
        );
      };

      // Shutdown must fit the launcher's 5 s deadline with up to 15 sessions.
      const sessionScopes = yield* Scope.make("parallel");
      const shutdown = Effect.gen(function* () {
        const activeSessions = [...(yield* Ref.get(sessions)).values()];
        yield* Effect.forEach(
          activeSessions,
          (entry) =>
            releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              reason: "server_shutdown",
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        );
      }).pipe(Effect.withSpan("ProviderSessionManager.shutdown"));
      yield* Effect.addFinalizer(() =>
        shutdown.pipe(
          Effect.ensuring(closeScopeWithin(sessionScopes, { reason: "server_shutdown" })),
        ),
      );

      return ProviderSessionManagerV2.of({
        shutdown,
        open: (input) =>
          sessionOpen.withLock(
            input.providerSessionId,
            Effect.gen(function* () {
              const cwd = input.runtimePolicy.cwd;
              if (cwd !== null) {
                const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
                  Effect.map((stat) => stat.type === "Directory"),
                  Effect.catch((error) => Effect.succeed(error.reason._tag !== "NotFound")),
                );
                if (!workspaceIsDirectory) {
                  return yield* new ProviderWorkspaceMissingError({
                    threadId: input.threadId,
                    cwd,
                  });
                }
              }
              const key = sessionKey(input.providerSessionId);
              const live = (yield* Ref.get(sessions)).get(key);
              const existing =
                live !== undefined && (yield* releaseIfToolsChanged(live, input.threadId))
                  ? undefined
                  : live;
              if (existing !== undefined) {
                const attached = existing.attachedThreadIds.has(input.threadId);
                if (!attached && !existing.supportsMultipleProviderThreads) {
                  return yield* new ProviderSessionOpenError({
                    instanceId: input.modelSelection.instanceId,
                    providerSessionId: input.providerSessionId,
                    cause: `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
                  });
                }
                if (!attached) yield* agentScope.clear(input.threadId);
                existing.traceContextByThread.set(
                  input.threadId,
                  yield* TraceContext.currentThreadContext,
                );
                yield* ensureThreadAttached({
                  providerSessionId: input.providerSessionId,
                  threadId: input.threadId,
                  providerInstanceId: existing.runtime.instanceId,
                });
                yield* touchActivity(input.providerSessionId);
                return existing.exposedRuntime;
              }

              const adapter = yield* registry.get(input.modelSelection.instanceId).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderSessionOpenError({
                      instanceId: input.modelSelection.instanceId,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
              );
              const prepared = yield* prepareMcpSession(
                input.threadId,
                input.modelSelection.instanceId,
              );
              const openedTools = prepared.tools;
              const openedToolsKey =
                openedTools === undefined
                  ? undefined
                  : yield* toolsKeyOf(openedTools).pipe(Effect.orElseSucceed(() => undefined));
              const mcpCredentialId = prepared.mcpCredentialId;
              let reservationDropped = mcpCredentialId === undefined;
              const dropReservation = Effect.sync(() => {
                if (!reservationDropped && mcpCredentialId !== undefined) {
                  reservationDropped = true;
                  dropMcpCredentialReservation(input.threadId, mcpCredentialId);
                }
              });
              const sessionScope = yield* Scope.fork(sessionScopes);
              // Added before the adapter's finalizers so it runs after them, but the pump may still
              // drop events the adapter emits while shutting down; their subscribers are already detached.
              const scopeClosed = yield* Deferred.make<void>();
              yield* Scope.addFinalizer(sessionScope, Deferred.done(scopeClosed, Exit.void));
              yield* agentScope.clear(input.threadId);
              const runtime = yield* adapter
                .openSession({
                  threadId: input.threadId,
                  providerSessionId: input.providerSessionId,
                  modelSelection: input.modelSelection,
                  runtimePolicy: input.runtimePolicy,
                  promptSuggestions: promptSuggestionsEnabled,
                  ...(input.resumeFromSession === undefined
                    ? {}
                    : { resumeFromSession: input.resumeFromSession }),
                  ...(input.initialNativeThreadId === undefined
                    ? {}
                    : { initialNativeThreadId: input.initialNativeThreadId }),
                  ...(input.initialProviderItemIdentityVersion === undefined
                    ? {}
                    : {
                        initialProviderItemIdentityVersion:
                          input.initialProviderItemIdentityVersion,
                      }),
                })
                .pipe(
                  Effect.provideService(Scope.Scope, sessionScope),
                  // The session's fibers serve every later turn, not the one opening it.
                  TraceContext.withoutTurnContext,
                  // Bound scope close after cleanup; a wedged finalizer must not hold the open lock or interrupter.
                  Effect.onError(() =>
                    dropReservation.pipe(
                      Effect.andThen(
                        prepared.issued
                          ? clearMcpSession(input.threadId, mcpCredentialId)
                          : Effect.void,
                      ),
                      Effect.ensuring(
                        closeScopeWithin(sessionScope, {
                          providerSessionId: input.providerSessionId,
                          reason: "open_failed",
                        }),
                      ),
                    ),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new ProviderSessionOpenError({
                        instanceId: input.modelSelection.instanceId,
                        providerSessionId: input.providerSessionId,
                        cause,
                      }),
                  ),
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: { provider: adapter.driver, operation: "open" },
                  }),
                );
              const eventSubscribers = yield* Ref.make<
                ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
              >(new Map());
              const stopRequestedTurns = new Set<ProviderTurnId>();
              const exposedRuntime = decorateRuntime(runtime, eventSubscribers, stopRequestedTurns);
              const entry: LiveSessionEntry = {
                attachedThreadIds: new Set([input.threadId]),
                loadedProviderThreadKeyByThread: new Map(),
                mcpCredentialIdByThread:
                  mcpCredentialId === undefined
                    ? new Map()
                    : new Map([[input.threadId, mcpCredentialId]]),
                supportsMultipleProviderThreads:
                  runtime.providerSession.capabilities.sessions
                    .supportsMultipleProviderThreadsPerSession,
                runtime,
                exposedRuntime,
                eventSubscribers,
                requestEventPermit: yield* Semaphore.make(1),
                scope: sessionScope,
                scopeClosed,
                idleGeneration: 0,
                busyTurns: new Set(),
                idleFiber: null,
                pinnedSinceMs: null,
                idleThreadUnloads: new Map(),
                traceContextByThread: new Map([
                  [input.threadId, yield* TraceContext.currentThreadContext],
                ]),
                stopRequestedTurns,
                ...(openedToolsKey === undefined
                  ? {}
                  : { openedTools: { threadId: input.threadId, key: openedToolsKey } }),
              };
              yield* Ref.update(sessions, (current) => {
                const updated = new Map(current);
                updated.set(key, entry);
                return updated;
              });
              yield* dropReservation;
              yield* withActivityError(
                input.providerSessionId,
                writeProviderSessionEvents({
                  runtime,
                  threadIds: [input.threadId],
                  type: "provider-session.attached",
                  payload: runtime.providerSession,
                }),
              ).pipe(
                // Release on interruption too; no event pump or idle timer exists to clean up yet.
                Effect.onError((cause) =>
                  releaseEntry(
                    Cause.hasInterruptsOnly(cause)
                      ? {
                          providerSessionId: input.providerSessionId,
                          reason: "manual_shutdown",
                          detail: "The provider session start was interrupted.",
                        }
                      : {
                          providerSessionId: input.providerSessionId,
                          reason: "runtime_error",
                          detail: "Failed to persist the provider-session attachment.",
                        },
                  ).pipe(logReleaseFailure(input.providerSessionId)),
                ),
              );
              yield* startEventPump(entry);
              yield* scheduleIdleRelease(input.providerSessionId);
              return exposedRuntime;
            }),
          ),
        isLive: (providerSessionId) =>
          Ref.get(sessions).pipe(
            Effect.map((current) => current.has(sessionKey(providerSessionId))),
          ),
        get: Effect.fn("ProviderSessionManager.get")(
          function* (providerSessionId) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined) {
              return Option.none<ProviderAdapter.ProviderAdapterV2SessionRuntime>();
            }
            yield* touchActivity(providerSessionId);
            return Option.some(entry.exposedRuntime);
          },
          (effect, providerSessionId) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderSessionLookupError({
                    providerSessionId,
                    cause,
                  }),
              ),
            ),
        ),
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        closeInstance: Effect.fn("ProviderSessionManager.closeInstance")(
          function* (instanceId) {
            const active = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => entry.runtime.instanceId === instanceId,
            );
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          },
          (effect, instanceId) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderSessionCloseError({
                    providerSessionId: ProviderSessionId.make(
                      `provider-session:provider-instance:${instanceId}`,
                    ),
                    cause,
                  }),
              ),
            ),
        ),
        release: releaseEntry,
        releaseUnlessBusy: Effect.fn("ProviderSessionManager.releaseUnlessBusy")(function* (input) {
          const key = sessionKey(input.providerSessionId);
          const before = (yield* Ref.get(sessions)).get(key);
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: input.reason,
            ...(input.detail === undefined ? {} : { detail: input.detail }),
            keepIfBusyOtherThan: input.ownProviderThreadIds,
          });
          // Identity, not presence: open can install a replacement under the same id meanwhile.
          return before !== undefined && (yield* Ref.get(sessions)).get(key) !== before;
        }),
        otherWorkingThreads: Effect.fn("ProviderSessionManager.otherWorkingThreads")(
          function* (input) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            if (entry === undefined || !entry.supportsMultipleProviderThreads) return [];
            return yield* Effect.filter(
              [...entry.attachedThreadIds].filter((threadId) => threadId !== input.threadId),
              (threadId) =>
                // Runs, not the shell's activeRunId: the shell omits silent runs such as idle
                // compaction. Background work outlives its run and still needs the process.
                Effect.zipWith(
                  projectionStore.getThreadRecords(threadId, ["runs"]),
                  projectionStore.getThreadShell(threadId),
                  ({ runs }, shell) =>
                    runs.some((run) => WORKING_RUN_STATUSES.has(run.status)) ||
                    (shell?.pendingBackgroundTasks?.length ?? 0) > 0,
                ).pipe(
                  // An unreadable thread may still be working; never kill it unseen.
                  Effect.orElseSucceed(() => true),
                ),
            );
          },
        ),
        detach: Effect.fn("ProviderSessionManager.detach")(
          function* (input) {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const projection = yield* Effect.option(
                projectionStore.getThreadRecords(input.threadId, [
                  "providerThreads",
                  "providerTurns",
                ]),
              );
              if (Option.isSome(projection)) {
                const providerThreads = new Map(
                  projection.value.providerThreads
                    .filter((thread) => thread.providerSessionId === input.providerSessionId)
                    .map((thread) => [thread.id, thread] as const),
                );
                detachedProviderThreads = [...providerThreads.values()];
                const activeTurns = projection.value.providerTurns.filter(
                  (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
                );
                yield* Effect.forEach(
                  activeTurns,
                  (turn) =>
                    currentEntry.exposedRuntime
                      .interruptTurn({
                        providerThread: providerThreads.get(turn.providerThreadId)!,
                        providerTurnId: turn.id,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerTurnId: turn.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                  { concurrency: 1, discard: true },
                );
              }
            }
            const detachResult = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                return [
                  Option.none<{
                    readonly entry: LiveSessionEntry;
                    readonly idleUnloadFiber: Fiber.Fiber<void, never> | null;
                  }>(),
                  current,
                ] as const;
              }
              const attachedThreadIds = new Set(entry.attachedThreadIds);
              attachedThreadIds.delete(input.threadId);
              const loadedProviderThreadKeyByThread = new Map(
                entry.loadedProviderThreadKeyByThread,
              );
              loadedProviderThreadKeyByThread.delete(input.threadId);
              // In place: the event pump reads this map through the entry it started with.
              entry.traceContextByThread.delete(input.threadId);
              const mcpCredentialIdByThread =
                input.revokeMcpCredential === true
                  ? (() => {
                      const pruned = new Map(entry.mcpCredentialIdByThread);
                      pruned.delete(input.threadId);
                      return pruned;
                    })()
                  : entry.mcpCredentialIdByThread;
              const idleThreadUnloads = new Map(entry.idleThreadUnloads);
              idleThreadUnloads.delete(input.threadId);
              const updatedEntry = {
                ...entry,
                attachedThreadIds,
                loadedProviderThreadKeyByThread,
                mcpCredentialIdByThread,
                idleThreadUnloads,
              };
              const updated = new Map(current);
              updated.set(key, updatedEntry);
              return [
                Option.some({
                  entry: updatedEntry,
                  idleUnloadFiber: entry.idleThreadUnloads.get(input.threadId)?.fiber ?? null,
                }),
                updated,
              ] as const;
            });
            if (Option.isSome(detachResult)) {
              yield* cancelIdleFiber(detachResult.value.idleUnloadFiber);
            }
            const detached = Option.map(detachResult, (result) => result.entry);
            // Plain detaches preserve credentials held by live shared providers across workspace handoffs.
            if (input.revokeMcpCredential === true) {
              yield* clearMcpSession(input.threadId);
            }
            if (Option.isNone(detached)) {
              return;
            }
            if (
              detached.value.attachedThreadIds.size === 0 &&
              !detached.value.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
                detachedThreadId: input.threadId,
              });
              return;
            }
            const unloadThread = detached.value.exposedRuntime.unloadThread;
            if (detached.value.supportsMultipleProviderThreads && unloadThread !== undefined) {
              // The projection includes native children owned by other app threads;
              // lock each owner so an attached child stays loaded and later attaches wait.
              for (const providerThread of detachedProviderThreads) {
                if (providerThread.nativeThreadRef === null) continue;
                const ownerThreadId = providerThread.appThreadId ?? input.threadId;
                yield* threadAttachment.withLock(
                  threadAttachmentKey({
                    providerSessionId: input.providerSessionId,
                    threadId: ownerThreadId,
                  }),
                  Effect.gen(function* () {
                    const entry = (yield* Ref.get(sessions)).get(key);
                    if (
                      entry?.runtime !== detached.value.runtime ||
                      entry.attachedThreadIds.has(ownerThreadId)
                    ) {
                      return;
                    }
                    yield* unloadThread({ providerThread }).pipe(
                      Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
                      Effect.catchCause((cause) =>
                        Effect.logWarning("orchestration-v2.driver-session.detach-unload-failed", {
                          providerSessionId: input.providerSessionId,
                          threadId: ownerThreadId,
                          providerThreadId: providerThread.id,
                          cause,
                        }),
                      ),
                    );
                  }),
                );
              }
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          },
          (effect, input) =>
            effect.pipe(
              Effect.catchCause((cause) =>
                Effect.fail(
                  new ProviderSessionReleaseError({
                    providerSessionId: input.providerSessionId,
                    reason: "manual_shutdown",
                    cause,
                  }),
                ),
              ),
            ),
        ),
        // Stored suggestions can outlive a deleted thread, so check the thread before serving one.
        subscribePromptSuggestion: (threadId) =>
          SubscriptionRef.changes(promptSuggestionStore).pipe(
            Stream.map((suggestions) => suggestions.get(threadId) ?? null),
            Stream.changes,
            Stream.mapEffect((suggestion) =>
              suggestion === null
                ? Effect.succeed(null)
                : projectionStore.getThread(threadId).pipe(
                    Effect.map((thread) => (thread.deletedAt === null ? suggestion : null)),
                    Effect.orElseSucceed(() => null),
                  ),
            ),
            Stream.changes,
          ),
      } satisfies ProviderSessionManagerV2Shape);
    }),
  );

export const layer = layerWithOptions();
