// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import {
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  type RunId,
  type ServerProvider,
  ThreadId,
} from "@houston-app/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@houston-app/provider-core/server/subagentProjection";
import { resolveProjectSettings } from "@houston-app/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@houston-app/shared/usageLimits";
import * as Digest from "effect/crypto/Digest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { hasReadOnlyRun } from "../houston/sideThreads.ts";
import {
  markReadOnlyThread,
  WORKFLOW_THREAD_PREFIX,
} from "../houston/workflows/readOnlyThreads.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";
import {
  type AgentUsage,
  isProjectPath,
  launchOnContinue,
  runtimeModeProblem,
  USAGE_REPORTING_DRIVERS,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import { type IssueAddress, linkedPullRequestReferences, WorkflowForge } from "./WorkflowForge.ts";
import { withoutRoutineSpans } from "@houston-app/shared/observability";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
const ISSUE_LINK_TIMEOUT = Duration.seconds(30);

// A message refused before it was stored says why (such as its length), so the script can fix it.
const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isLaunchError = Schema.is(ThreadLaunch.ThreadLaunchError);
const refusalOf = (cause: unknown): string | undefined =>
  isRejected(cause)
    ? typeof cause.cause === "string"
      ? cause.cause
      : undefined
    : isLaunchError(cause)
      ? refusalOf(cause.cause)
      : undefined;

/**
 * Why an agent step cannot use the provider it named, or undefined when it can. The step's run
 * pauses with this text, so it names the provider and what that provider lacks.
 */
export const providerProblem = (
  instanceId: string,
  model: string,
  configured: ReadonlyArray<ServerProvider>,
): string | undefined => {
  const found = configured.find((provider) => provider.instanceId === instanceId);
  const used = `so an agent step cannot run model ${model} on it`;
  if (found === undefined) {
    const known = configured.map((provider) => provider.instanceId).join(", ") || "none";
    return `Provider ${instanceId} is not configured on this server (configured: ${known}), ${used}. Add it in Settings, or give the step a \`model\` on a configured provider.`;
  }
  const name = `${found.displayName ?? found.driver} (${instanceId})`;
  if (!found.enabled) {
    return `Provider ${name} is disabled in Settings, ${used}. Enable it, or give the step a \`model\` on another provider.`;
  }
  if (!found.installed) {
    return `Provider ${name} is not installed, ${used}. Install it, or give the step a \`model\` on another provider.`;
  }
  if (found.availability === "unavailable") {
    return `Provider ${name} is unavailable${found.unavailableReason === undefined ? "" : `: ${found.unavailableReason}`}, ${used}.`;
  }
  return undefined;
};

/**
 * Why a step with a token budget may not run on `instanceId`, or undefined when it may: only
 * providers whose adapters report each turn's token usage can have a budget counted.
 */
export const usageProblem = (
  instanceId: string,
  configured: ReadonlyArray<ServerProvider>,
): string | undefined => {
  const found = configured.find((provider) => provider.instanceId === instanceId);
  if (found === undefined || USAGE_REPORTING_DRIVERS.includes(found.driver)) return undefined;
  return `Provider ${found.displayName ?? found.driver} (${instanceId}) does not report token usage per turn, so a token budget cannot be counted on it. Providers that report it: ${USAGE_REPORTING_DRIVERS.join(", ")}. Drop the budget or give the step a \`model\` on one of those.`;
};

/** What a provider turn cost, from the usage it recorded. */
export const usageOfTurn = (
  turn: { readonly turnTokenUsage?: unknown } | undefined,
): AgentUsage => {
  const usage = turn?.turnTokenUsage as
    | {
        readonly usageStatus: "complete" | "partial" | "unavailable";
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly hasSubagents: boolean;
      }
    | undefined;
  if (usage === undefined || usage.usageStatus === "unavailable") {
    return { status: "unavailable", totalTokens: 0 };
  }
  const inputTokens = usage.inputTokens;
  const outputTokens = usage.outputTokens;
  return {
    // The figures count the main agent: helpers it started have turns of their own.
    status: usage.usageStatus === "complete" && !usage.hasSubagents ? "complete" : "partial",
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0),
  };
};

/**
 * What a run attempt cost: the usage of every provider turn it made, added up. An attempt makes
 * several when the provider continues after a tool call or a steer, and each counts. A turn that
 * reported nothing leaves the sum partial, so a budget counts what was seen and says it is a
 * floor; an attempt none of whose turns reported anything is unavailable.
 */
export const usageOfAttempt = (
  turns: ReadonlyArray<{
    readonly runAttemptId?: string | null;
    readonly turnTokenUsage?: unknown;
  }>,
  attemptId: string | null,
): AgentUsage => {
  const own = turns.filter((turn) => turn.runAttemptId === attemptId);
  const usages = own.map((turn) => usageOfTurn(turn));
  const seen = usages.filter((usage) => usage.status !== "unavailable");
  if (seen.length === 0) return { status: "unavailable", totalTokens: 0 };
  const sum = (field: "inputTokens" | "outputTokens") => {
    const parts = seen.flatMap((usage) => usage[field] ?? []);
    return parts.length === 0 ? {} : { [field]: parts.reduce((a, b) => a + b, 0) };
  };
  return {
    status:
      seen.length === usages.length && seen.every((usage) => usage.status === "complete")
        ? "complete"
        : "partial",
    ...sum("inputTokens"),
    ...sum("outputTokens"),
    totalTokens: seen.reduce((total, usage) => total + usage.totalTokens, 0),
  };
};

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${refusalOf(cause) ?? (cause instanceof Error ? cause.message : String(cause))}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const digest = yield* Digest.Digest;
  const linked = yield* WorkflowAgentLinks.make;
  const sql = yield* SqlClient.SqlClient;
  // Where the server has the adapters, a provider with no read-only mode is refused when the step
  // starts. Without them the runtime policy refuses it when the thread's first turn does.
  const adapters = yield* Effect.serviceOption(ProviderAdapterRegistry.ProviderAdapterRegistryV2);
  const forge = yield* WorkflowForge;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const scope = yield* Effect.scope;
  // The step records its turn only once `start` returns, so a slow or down tracker must not
  // hold that up or cost the step its agent.
  const showIssue = (issue: IssueAddress | undefined, threadId: string) =>
    issue === undefined
      ? Effect.void
      : forge.issues.read(issue).pipe(
          Effect.flatMap((detail) =>
            threadIssues.link({
              threadId: ThreadId.make(threadId),
              ref: {
                projectId: detail.projectId,
                tracker: detail.tracker,
                host: detail.host,
                scope: detail.scope,
                key: detail.key,
              },
              url: detail.url,
              displayKey: detail.displayKey,
              title: detail.title,
              source: "agent",
            }),
          ),
          Effect.timeout(ISSUE_LINK_TIMEOUT),
          Effect.catch((error) =>
            Effect.logWarning("Could not link a workflow agent's thread to its issue", {
              threadId,
              cause: error,
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.logWarning("Stopped linking a workflow agent's thread to its issue", {
              threadId,
            }),
          ),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
  // What the agent opened or linked while it worked is part of what its step touched.
  const noteLinked = (threadId: ThreadId, sinceMillis: number | undefined) =>
    threads.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : Effect.forEach(linkedPullRequestReferences(shell, sinceMillis), noteReference, {
              discard: true,
            }),
      ),
      Effect.ignore,
    );
  const here = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  /** The linked environment a step names, or nothing when it names this one. */
  const elsewhere = (environment: string | undefined) =>
    environment === here ? undefined : environment;

  // Thread, message and command ids all derive from the step's key, so a start that is asked for
  // again after a crash finds the turn it already started.
  const idOf = Effect.fn("WorkflowAgentThreads.idOf")(function* (key: string) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(key))
      .pipe(Effect.mapError(failed("Could not derive the turn's id")));
    return `${WORKFLOW_THREAD_PREFIX}${Hex.encode(hash)}`;
  });

  const projectDefaults = Effect.fn("WorkflowAgentThreads.projectDefaults")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project)) {
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} was not found.` });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings")),
    );
    return {
      defaults: resolveProjectSettings(current, projectId, project.value).settings,
      ceiling: current.workflowMaxRuntimeMode,
    };
  });

  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  const agents = WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      const id = yield* idOf(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined) {
        const tooMuch = runtimeModeProblem({
          requested: input.launch?.runtimeMode,
          projectDefault: undefined,
          ceiling: (yield* settings.getSettings.pipe(
            Effect.mapError(failed("Could not read settings")),
          )).workflowMaxRuntimeMode,
          where: `environment ${environment}`,
        });
        if (tooMuch !== undefined) {
          return yield* new WorkflowAgentError({ reason: tooMuch, final: true });
        }
        if (input.readOnly === true) {
          return yield* new WorkflowAgentError({
            reason: `A read-only agent cannot be enforced in linked environment ${environment}: its sandbox is set by that machine. Drop readOnly, or run the step in this environment.`,
            final: true,
          });
        }
        if (input.usageRequired === true) {
          return yield* new WorkflowAgentError({
            reason: `A token budget cannot be counted for a turn in linked environment ${environment}: its token usage is not readable from here. Drop the budget, or run the step in this environment.`,
            final: true,
          });
        }
        return yield* linked.start(input, environment, id, here);
      }
      const commandId = CommandId.make(id);
      const messageId = MessageId.make(id);
      const outputSchema =
        input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema };

      if (input.thread !== undefined) {
        if (input.launch !== undefined) return yield* launchOnContinue;
        const threadId = ThreadId.make(input.thread);
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the thread to continue")));
        if (shell === null || shell.deletedAt !== null) {
          return yield* new WorkflowAgentError({
            reason: `Thread ${input.thread} no longer exists, so it cannot be continued.`,
          });
        }
        // A thread whose provider is gone cannot take the message: say which provider, and why.
        const problem = providerProblem(
          shell.modelSelection.instanceId,
          shell.modelSelection.model,
          yield* providers.getProviders,
        );
        if (problem !== undefined) return yield* new WorkflowAgentError({ reason: problem });
        const noUsage =
          input.usageRequired === true
            ? usageProblem(shell.modelSelection.instanceId, yield* providers.getProviders)
            : undefined;
        if (noUsage !== undefined) {
          return yield* new WorkflowAgentError({ reason: noUsage, final: true });
        }
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: input.prompt,
            attachments: [],
            mode: "queue",
            ...outputSchema,
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the thread")));
        yield* showIssue(input.issue, threadId);
        return { threadId, turnId: sent.run.id };
      }

      if (input.project === undefined) {
        return yield* new WorkflowAgentError({
          reason: "An agent step needs a `project` to start in, or a `thread` to continue.",
        });
      }
      const projectId = yield* projectIdOf(input.project);
      const { defaults, ceiling } = yield* projectDefaults(projectId);
      const tooMuch = runtimeModeProblem({
        requested: input.launch?.runtimeMode,
        projectDefault: defaults.defaultRuntimeMode,
        ceiling,
        where: `project ${input.project}`,
      });
      if (tooMuch !== undefined)
        return yield* new WorkflowAgentError({ reason: tooMuch, final: true });
      const modelSelection: ModelSelection | undefined =
        input.model === undefined
          ? (resolveNewThreadModelSelection({
              defaultSelection: defaults.defaultModelSelection,
              fallbackSelection: defaults.fallbackModelSelection,
              providers: yield* providers.getProviders,
              settings: defaults,
              projectId,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            }).selection ?? undefined)
          : {
              instanceId: ProviderInstanceId.make(input.model.instanceId),
              model: input.model.model,
              ...(input.model.options === undefined ? {} : { options: input.model.options }),
            };
      if (modelSelection === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Project ${input.project} has no default model. Give the agent step a \`model\`.`,
        });
      }
      // The step's own `model` and a project's default are both a provider that may be gone.
      const problem = providerProblem(
        modelSelection.instanceId,
        modelSelection.model,
        yield* providers.getProviders,
      );
      if (problem !== undefined) return yield* new WorkflowAgentError({ reason: problem });
      const noUsage =
        input.usageRequired === true
          ? usageProblem(modelSelection.instanceId, yield* providers.getProviders)
          : undefined;
      if (noUsage !== undefined) {
        return yield* new WorkflowAgentError({ reason: noUsage, final: true });
      }
      if (input.readOnly === true) {
        // A provider with no read-only mode would run the thread with write access.
        const capabilities = yield* Option.match(adapters, {
          onNone: () => Effect.void,
          onSome: (registry) =>
            registry.get(modelSelection.instanceId).pipe(
              Effect.flatMap((adapter) => adapter.getCapabilities()),
              Effect.mapError(
                failed(`Could not read what provider ${modelSelection.instanceId} can do`),
              ),
            ),
        });
        if (capabilities !== undefined && !hasReadOnlyRun(capabilities)) {
          return yield* new WorkflowAgentError({
            reason: `Provider ${modelSelection.instanceId} has no read-only run (its capabilities declare no sandbox, permission mode or permission rules that stop writes), so agent step "${input.origin.step}" cannot run read-only on it. Drop readOnly or give the step a \`model\` on a provider that has one.`,
            final: true,
          });
        }
        // Before the launch: the thread's first turn resolves its policy as soon as it starts.
        yield* markReadOnlyThread(sql, id, input.origin.runId).pipe(
          Effect.mapError(failed("Could not mark the thread read-only")),
        );
      }
      const launched = yield* launches
        .launch({
          commandId,
          threadId: ThreadId.make(id),
          projectId,
          title: input.title,
          modelSelection,
          runtimeMode: input.launch?.runtimeMode ?? defaults.defaultRuntimeMode,
          interactionMode: input.launch?.interactionMode ?? "default",
          workspaceStrategy: input.launch?.workspace ?? { type: "root" },
          initialMessage: { messageId, text: input.prompt, attachments: [], ...outputSchema },
          createdBy: "system",
          creationSource: "server",
          workflowRun: { environmentId: here, ...input.origin },
        })
        .pipe(Effect.mapError(failed("Could not start the thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${launched.threadId} started without a turn for its first message.`,
        });
      }
      yield* showIssue(input.issue, launched.threadId);
      return { threadId: launched.threadId, turnId: run.id };
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      const environment = elsewhere(turn.environment);
      if (environment !== undefined) return yield* linked.result(turn, environment, options);
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null || shell.deletedAt !== null) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      }
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let quietSince = -1;
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            runId: turn.turnId as RunId,
            timeoutMs: Duration.toMillis(WAIT_SLICE),
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        let run = waited.run;
        if (waited.timedOut || run === null) continue;
        // The run that holds the result. The newest turn of a chain does not, once the server
        // re-prompted an agent whose turn ended without it.
        let holder = run.outputSchema === undefined ? undefined : run;
        const quiet = options?.quiet;
        // The server settles a result a turn owes: the agent's `output`, or an `outputError` after
        // it re-prompted an agent that ended without one. A wait for either is bounded only by the
        // step's own time limit, and ends the moment either exists, so it cannot spin.
        while (run.status === "completed" && holder !== undefined) {
          const owed: ThreadManagement.ThreadManagementWaitResult = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: run.id,
              untilOutput: true,
              timeoutMs: Duration.toMillis(quiet ?? WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn's result")));
          if (owed.run === null) break;
          run = owed.run;
          holder = owed.outputRun ?? holder;
          if (!owed.timedOut) break;
          // Quiet is counted from the thread's last turn, so one under way is waited out first.
          if (quiet === undefined) continue;
          const latest = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              timeoutMs: Duration.toMillis(WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the thread")));
          if (latest.run === null || latest.run.id === run.id) break;
          if (!latest.timedOut && latest.run.ordinal <= quietSince) break;
          quietSince = latest.timedOut ? quietSince : latest.run.ordinal;
        }
        yield* noteLinked(threadId, turn.startedAt);
        if (run.status !== "completed") {
          // Interrupted or cancelled is someone stopping it; the rest is the turn dying. Its
          // tokens were spent all the same, so a budget counts what the attempt reported.
          const ending = run.status === "failed" ? ("failed" as const) : ("stopped" as const);
          const spent =
            run.activeAttemptId === null
              ? undefined
              : yield* threads
                  .getThreadRecords(threadId, ["providerTurns"], {
                    providerTurnAttemptIds: [run.activeAttemptId],
                  })
                  .pipe(
                    Effect.map((records) =>
                      usageOfAttempt(records.providerTurns, run.activeAttemptId),
                    ),
                    Effect.mapError(failed("Could not read the turn's usage")),
                  );
          return {
            ending,
            detail: run.status,
            reply: "",
            ...(spent === undefined ? {} : { usage: spent }),
          };
        }
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
            turnItemRunId: run.id,
            turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
            providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
          })
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply: subagentResultForRun(records, run).text,
          usage: usageOfAttempt(records.providerTurns, run.activeAttemptId),
          ...(holder?.output === undefined ? {} : { output: holder.output.value }),
          ...(holder?.outputError === undefined ? {} : { outputError: holder.outputError.message }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target, options) {
      const environment = elsewhere(target.environment);
      if (environment !== undefined)
        return yield* linked.interrupt(target.threadId, environment, target.turnId, options);
      const thread = target.threadId;
      const threadId = ThreadId.make(thread);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${target.turnId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(target.turnId === undefined
            ? {}
            : { runId: target.turnId as RunId, followRestart: true }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
  // Thread launches and sends are user work, not engine bookkeeping, so they are never sampled.
  return WorkflowAgents.of({
    start: Effect.fnUntraced(function* (input) {
      return yield* withoutRoutineSpans(agents.start(input));
    }),
    result: Effect.fnUntraced(function* (turn, options) {
      return yield* withoutRoutineSpans(agents.result(turn, options));
    }),
    interrupt: Effect.fnUntraced(function* (target, options) {
      return yield* withoutRoutineSpans(agents.interrupt(target, options));
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);
