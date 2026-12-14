import type {
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProviderInteractionMode,
  RuntimeMode,
} from "@houston-app/contracts";
import { isRuntimeModeAbove } from "@houston-app/contracts";
import { isWindowsDrivePath } from "@houston-app/shared/path";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { IssueAddress } from "./WorkflowForge.ts";

export class WorkflowAgentError extends Schema.TaggedError<WorkflowAgentError>()(
  "WorkflowAgentError",
  { reason: Schema.String, final: Schema.optional(Schema.Boolean) },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface AgentModel {
  readonly instanceId: string;
  readonly model: string;
  /** The model's own options, such as reasoning effort, as `{ id, value }` pairs. */
  readonly options?: ModelSelection["options"];
}

/** How a new thread starts, as `houston_thread_launch` takes it. Unset fields follow the project. */
export interface AgentLaunch {
  /** Where its files are: the project's checkout by default, or a worktree of its own. */
  readonly workspace?: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
}

export const AgentTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  /** The linked environment the thread is in. Absent for this one. */
  environment: Schema.optional(Schema.String),
  /** When the step's first turn started, which its time limit counts from. */
  startedAt: Schema.optional(Schema.Number),
  /** Why no turn was started, for a step that takes that as an answer. The ids are then empty. */
  failed: Schema.optional(Schema.String),
});
export type AgentTurn = typeof AgentTurn.Type;

/**
 * What a turn cost in tokens, as the provider reported it. `partial` is a provider that gave only
 * some of the figures, or whose agent started helpers whose own turns are not counted;
 * `unavailable` is one that reported nothing, with `totalTokens` then 0.
 */
export const AgentUsage = Schema.Struct({
  status: Schema.Literals(["complete", "partial", "unavailable"]),
  inputTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.optional(Schema.Number),
  totalTokens: Schema.Number,
});
export type AgentUsage = typeof AgentUsage.Type;

/**
 * The drivers whose adapters record `turnTokenUsage` on a provider turn, so a budget can be
 * counted. Others record none, so a budget cannot hold on them: cursor, grok, kiro, fx and pi
 * report no per-turn figures, and an ACP registry agent reports them only when it is the one that
 * does (a turn of any other ends the step with the usage it lacked).
 */
export const USAGE_REPORTING_DRIVERS: ReadonlyArray<string> = [
  "codex",
  "claudeAgent",
  "opencode",
  "muse",
  "antigravity",
];

export const AgentResult = Schema.Struct({
  /**
   * How the turn ended. `stopped` is someone ending it on purpose, which is not a reason to try
   * again; `failed` is the turn dying underneath the agent.
   */
  ending: Schema.Literals(["completed", "failed", "stopped"]),
  detail: Schema.String,
  reply: Schema.String,
  /** What the agent submitted against the output schema, when it did. */
  output: Schema.optional(Schema.Json),
  /**
   * Why a turn that was asked for a result will not get one, as the server recorded it: its
   * submissions were rejected too often, its turns ended without one, or its agent could not call
   * the tool. Absent when there is a result or none was asked for.
   */
  outputError: Schema.optional(Schema.String),
  /** What the turn cost; absent for a turn that did not complete, or on a machine that cannot say. */
  usage: Schema.optional(AgentUsage),
});
export type AgentResult = typeof AgentResult.Type;

/** What a continued thread says to options that only shape a new one. */
export const launchOnContinue = new WorkflowAgentError({
  reason:
    "`workspace`, `runtimeMode` and `interactionMode` shape a new thread. A continued `thread` keeps how it started.",
});

/**
 * Why a step may not start a thread in `requested`, or undefined when it may. A step gets the
 * project's own default mode unless it asks for another, and may ask for no more than that default
 * or the user's `workflowMaxRuntimeMode`, whichever is higher. A thread elsewhere has a default
 * this server cannot see, so there only the setting allows an explicit mode above the lowest.
 */
export const runtimeModeProblem = (input: {
  readonly requested: RuntimeMode | undefined;
  readonly projectDefault: RuntimeMode | undefined;
  readonly ceiling: RuntimeMode | null;
  readonly where: string;
}): string | undefined => {
  const { requested, projectDefault, ceiling } = input;
  if (requested === undefined) return undefined;
  const floor = projectDefault ?? "approval-required";
  if (!isRuntimeModeAbove(requested, floor)) return undefined;
  if (ceiling !== null && !isRuntimeModeAbove(requested, ceiling)) return undefined;
  const most = ceiling !== null && isRuntimeModeAbove(ceiling, floor) ? ceiling : floor;
  return `An agent step asked for runtime mode "${requested}" in ${input.where}, but workflows may start threads in at most "${most}" (the project's default is ${projectDefault === undefined ? "not known here" : `"${projectDefault}"`}; the workflowMaxRuntimeMode setting is ${ceiling === null ? "not set" : `"${ceiling}"`}). Raise workflowMaxRuntimeMode in the settings to allow more.`;
};

/** A project named by its folder instead of its id. */
export const isProjectPath = (project: string) =>
  project.startsWith("/") || isWindowsDrivePath(project);

/** Where agent steps run. The server implements it with threads; tests stand in for it. */
export class WorkflowAgents extends Context.Service<
  WorkflowAgents,
  {
    /** Start a turn. The same `key` is the same turn, however often it is asked for. */
    readonly start: (input: {
      readonly key: string;
      /** The run and step this turn is for, which a new thread is marked with. */
      readonly origin: { readonly runId: string; readonly workflow: string; readonly step: string };
      readonly title: string;
      readonly prompt: string;
      readonly outputSchema: Readonly<Record<string, Schema.Json>> | undefined;
      readonly model: AgentModel | undefined;
      /** The project a new thread is made in: its id, or its folder. Not needed to continue `thread`. */
      readonly project: string | undefined;
      /** The linked environment to run in. Absent for this one. */
      readonly environment: string | undefined;
      /** Continue this thread instead of starting one. */
      readonly thread: string | undefined;
      /** An issue the thread is about, which it is linked to. */
      readonly issue?: IssueAddress | undefined;
      /** How a new thread starts. Refused with `thread`, which keeps how it started. */
      readonly launch?: AgentLaunch | undefined;
      /** A token budget applies, so a provider that reports no usage is refused. */
      readonly usageRequired?: boolean | undefined;
      /** The new thread runs in the provider's read-only sandbox with no user MCP servers. */
      readonly readOnly?: boolean | undefined;
    }) => Effect.Effect<AgentTurn, WorkflowAgentError>;
    /**
     * Wait for the turn to end and return what it produced. A turn asked for a result (`owesOutput`)
     * is waited for until the server settles it as the `output` or an `outputError`; the server
     * re-prompts, so this never does. With `quiet`, a turn that ended with neither is waited on past
     * where the server holds back, until the thread has done nothing for `quiet`.
     */
    readonly result: (
      turn: AgentTurn,
      options?: {
        readonly quiet?: Duration.Duration | undefined;
        /** The turn was sent with an output schema, so its result is waited for. */
        readonly owesOutput?: boolean | undefined;
      },
    ) => Effect.Effect<AgentResult, WorkflowAgentError>;
    /**
     * Stop whatever the thread is doing, when its run is cancelled. `ended` when there was nothing
     * to stop: the turn had already ended.
     */
    readonly interrupt: (
      thread: {
        readonly threadId: string;
        readonly environment?: string | undefined;
        /** The step's own turn. With it, a turn of someone else's on the same thread is left alone. */
        readonly turnId?: string | undefined;
      },
      options?: { readonly once?: boolean },
    ) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
  }
>()("@houston-app/cli/workflows/WorkflowAgents") {}
