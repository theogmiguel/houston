import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@houston-app/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import {
  type EnvironmentId,
  IssueTrackerKind,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@houston-app/contracts";

/** The states a sample thread can be in; each maps to the status the sidebar card derives. */
export type PreviewStatus =
  | "working"
  | "waiting"
  | "input"
  | "approval"
  | "failed"
  | "done"
  | "idle"
  | "hold";

interface PreviewSpec {
  readonly title: number;
  readonly status: PreviewStatus;
  readonly project: 0 | 1;
  readonly branch: string | null;
  readonly pullRequest: {
    readonly number: number;
    readonly state: "open" | "merged" | "closed";
    readonly draft: boolean;
  } | null;
  readonly issues: number;
  readonly tags: ReadonlyArray<string>;
  readonly minutesAgo: number;
  /** Runs on the second machine, when the preview shows several. */
  readonly remote: boolean;
  /** Running subagents; a thread waiting on them reads as Waiting, as in the sidebar. */
  readonly subagents: number;
}

export interface PreviewThread {
  readonly thread: EnvironmentThreadShell;
  readonly projectTitle: string;
  readonly remote: boolean;
  readonly subagents: number;
  readonly shelf: "snoozed" | null;
}

/** Sample copy, passed through `t()` by the caller. */
export const PREVIEW_TITLES = [
  "Add dynamic workflows to the mobile app",
  "Quick question about the sidebar",
  "Fix the flaky deploy check",
  "Rename the settings sections",
  "Speed up the build cache",
  "Review the onboarding copy",
  "Upgrade the editor to the new API",
  "Find out why the sidebar jumps when the window is resized in split view",
] as const;

export const PREVIEW_PROJECTS = ["houston", "website"] as const;

const BRANCHES = [
  "feat/mobile-workflows",
  "fix/deploy-check",
  "feature/settings-rename",
  "perf/build-cache",
  "fix/sidebar-jumps-when-the-window-is-resized-in-split-view",
] as const;

/** A fixed set covering every state, so the first look at the preview shows each one. */
const EXAMPLES: ReadonlyArray<PreviewSpec> = [
  {
    title: 0,
    status: "working",
    project: 0,
    branch: BRANCHES[0],
    pullRequest: { number: 642, state: "open", draft: false },
    issues: 2,
    tags: ["mobile"],
    minutesAgo: 4,
    remote: false,
    subagents: 0,
  },
  {
    title: 3,
    status: "input",
    project: 1,
    branch: BRANCHES[2],
    pullRequest: null,
    issues: 0,
    tags: [],
    minutesAgo: 12,
    remote: true,
    subagents: 0,
  },
  {
    title: 2,
    status: "done",
    project: 0,
    branch: BRANCHES[1],
    pullRequest: { number: 630, state: "merged", draft: false },
    issues: 1,
    tags: ["ci", "flaky"],
    minutesAgo: 35,
    remote: false,
    subagents: 0,
  },
  {
    title: 6,
    status: "approval",
    project: 1,
    branch: BRANCHES[3],
    pullRequest: { number: 660, state: "open", draft: true },
    issues: 0,
    tags: [],
    minutesAgo: 50,
    remote: true,
    subagents: 0,
  },
  {
    title: 5,
    status: "hold",
    project: 1,
    branch: null,
    pullRequest: null,
    issues: 0,
    tags: [],
    minutesAgo: 180,
    remote: false,
    subagents: 0,
  },
  {
    title: 4,
    status: "waiting",
    project: 0,
    branch: BRANCHES[3],
    pullRequest: null,
    issues: 3,
    tags: [],
    minutesAgo: 9,
    remote: true,
    subagents: 2,
  },
  {
    title: 7,
    status: "failed",
    project: 0,
    branch: BRANCHES[4],
    pullRequest: { number: 501, state: "closed", draft: false },
    issues: 0,
    tags: [],
    minutesAgo: 300,
    remote: false,
    subagents: 0,
  },
  {
    title: 1,
    status: "idle",
    project: 0,
    branch: null,
    pullRequest: null,
    issues: 0,
    tags: [],
    minutesAgo: 2880,
    remote: false,
    subagents: 0,
  },
];

const STATUSES: ReadonlyArray<PreviewStatus> = [
  "working",
  "waiting",
  "input",
  "approval",
  "failed",
  "done",
  "hold",
  "idle",
  "idle",
];
const SAMPLE_TAGS = ["mobile", "ci", "docs", "design"] as const;

/** A new mix of sample threads, for checking a layout against threads it was not tuned for. */
function randomSpecs(random: () => number): ReadonlyArray<PreviewSpec> {
  const pick = <T>(values: ReadonlyArray<T>) => values[Math.floor(random() * values.length)]!;
  // Each title once, in a random order.
  const titles = PREVIEW_TITLES.map((_, index) => index).toSorted(() => random() - 0.5);
  return titles.map((title) => {
    const status = pick(STATUSES);
    const running =
      status === "working" || status === "waiting" || status === "input" || status === "approval";
    return {
      title,
      status,
      project: random() < 0.6 ? 0 : 1,
      branch: random() < 0.7 ? pick(BRANCHES) : null,
      pullRequest:
        random() < 0.5
          ? {
              number: 600 + Math.floor(random() * 300),
              state: pick(["open", "open", "merged", "closed"] as const),
              draft: random() < 0.2,
            }
          : null,
      issues: random() < 0.4 ? 1 + Math.floor(random() * 3) : 0,
      tags: random() < 0.4 ? [pick(SAMPLE_TAGS)] : [],
      // A run in progress started minutes ago; anything else may be days old.
      minutesAgo: running ? 1 + Math.floor(random() * 45) : Math.floor(2 + random() * 4000),
      remote: random() < 0.4,
      subagents: status === "waiting" ? 1 + Math.floor(random() * 3) : 0,
    };
  });
}

const iso = (now: number, minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

function previewThread(
  spec: PreviewSpec,
  index: number,
  context: {
    readonly environmentId: EnvironmentId;
    readonly providerInstanceIds: ReadonlyArray<ProviderInstanceId>;
    readonly resolve: (source: string) => string;
    readonly now: number;
  },
): PreviewThread {
  const { environmentId, now } = context;
  // Samples take turns across the providers, so a column of marks shows more than one.
  const providerInstanceId =
    context.providerInstanceIds[index % context.providerInstanceIds.length]!;
  const projectId = ProjectId.make(`preview-project-${spec.project}`);
  const id = ThreadId.make(`preview-thread-${index}`);
  const title = context.resolve(PREVIEW_TITLES[spec.title] ?? "");
  const at = (minutesAgo: number) => iso(now, minutesAgo);
  const dt = (minutesAgo: number) => DateTime.makeUnsafe(iso(now, minutesAgo));
  const ran = spec.status !== "idle" || spec.minutesAgo < 600;
  const running =
    spec.status === "working" ||
    spec.status === "waiting" ||
    spec.status === "input" ||
    spec.status === "approval";
  // Seen after the run ended, except where the status needs the run to be unseen.
  const unseen = spec.status === "done" || spec.status === "failed";
  const shell = {
    id,
    projectId,
    title,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "preview" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: spec.branch,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: ran ? RunId.make(`preview-run-${index}`) : null,
    activeRunId: running ? RunId.make(`preview-run-${index}`) : null,
    // A finished run is "completed"; "idle" would read as a live session waiting for its next turn.
    status: running ? "running" : spec.status === "failed" ? "failed" : "completed",
    latestRunStartedAt: dt(spec.minutesAgo),
    // Waiting counts from when the agent's own turn ended, while its subagents work on.
    latestRunCompletedAt: running && spec.status !== "waiting" ? null : dt(spec.minutesAgo),
    pendingBackgroundTasks: Array.from({ length: spec.subagents }, (_, task) => ({
      taskId: `preview-task-${index}-${task}`,
      kind: "subagent" as const,
    })),
    lastError: spec.status === "failed" ? "The build cache could not be restored." : null,
    pendingRuntimeRequest:
      spec.status === "input" || spec.status === "approval"
        ? {
            id: RuntimeRequestId.make(`preview-request-${index}`),
            kind: spec.status === "input" ? "user_input" : "dynamic_tool_call",
            createdAt: dt(spec.minutesAgo),
          }
        : null,
    latestVisibleMessage: null,
    latestUserMessageAt: dt(spec.minutesAgo),
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: dt(spec.minutesAgo + 30),
    updatedAt: dt(spec.minutesAgo),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: spec.status === "hold" ? DateTime.makeUnsafe(iso(now, -120)) : null,
    snoozedAt: spec.status === "hold" ? dt(spec.minutesAgo) : null,
    tags: spec.tags,
    lastVisitedAt: unseen ? dt(spec.minutesAgo + 5) : dt(Math.max(0, spec.minutesAgo - 1)),
    deletedAt: null,
    pullRequests: spec.pullRequest
      ? [
          {
            host: "github.com",
            repository: "example/houston",
            number: spec.pullRequest.number,
            url: `https://github.com/example/houston/pull/${spec.pullRequest.number}`,
            source: "manual",
            linkedAt: at(spec.minutesAgo),
            snapshot: {
              state: spec.pullRequest.state,
              title,
              headBranch: spec.branch ?? "main",
              baseBranch: "main",
              isDraft: spec.pullRequest.draft,
              updatedAt: at(spec.minutesAgo),
              syncedAt: at(spec.minutesAgo),
            },
            stack: null,
          },
        ]
      : [],
    issues: Array.from({ length: spec.issues }, (_, issue) => ({
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "example/houston",
      key: String(41 + issue),
      projectId,
      url: `https://github.com/example/houston/issues/${41 + issue}`,
      source: "manual" as const,
      linkedAt: at(spec.minutesAgo),
      displayKey: `#${41 + issue}`,
      title,
    })),
  } as unknown as OrchestrationV2ThreadShell;
  return {
    thread: presentThreadShell(environmentId, shell),
    projectTitle: PREVIEW_PROJECTS[spec.project],
    remote: spec.remote,
    subagents: spec.subagents,
    shelf: spec.status === "hold" ? "snoozed" : null,
  };
}

/** Sample threads for the layout editor: the fixed examples, or a random mix when given a seed. */
export function previewThreads(input: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly resolve: (source: string) => string;
  readonly now: number;
  readonly random: (() => number) | null;
}): ReadonlyArray<PreviewThread> {
  const specs = input.random === null ? EXAMPLES : randomSpecs(input.random);
  return specs.map((spec, index) => previewThread(spec, index, input));
}
