import {
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type HoustonWorkflowApprovalDetail,
  type HoustonWorkflowApprovals,
  type HoustonWorkflowFileApproval,
  type WorkflowDefinitionFiles,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowStep,
  type WorkflowSummary,
  type ScheduledTask,
} from "@houston-app/contracts";

import type { FakeWorkflows } from "./fakeEnvironment";

/** The instant every fixture is written against: the moment the file loads, so ages read as written. */
export const WORKFLOW_FIXTURE_NOW = new Date().toISOString();
/** The thread whose agent asked for the approvals and started the runs below. */
export const WORKFLOW_ORIGIN_THREAD = "thread-startup";

const minutesAgo = (minutes: number) =>
  new Date(Date.parse(WORKFLOW_FIXTURE_NOW) - minutes * 60_000).toISOString();
const minutesAhead = (minutes: number) => minutesAgo(-minutes);

export const WORKFLOW_SUMMARIES: ReadonlyArray<WorkflowSummary> = [
  { name: "release", version: 3, triggers: ["webhook release"] },
  { name: "triage", version: 1, triggers: ["webhook issues"] },
  { name: "nightly-deps", version: 2, triggers: ["daily at 02:00"] },
  { name: "pr-babysit", version: 1, triggers: ["every 15m"] },
];

const step = (
  name: string,
  kind: WorkflowStep["kind"],
  status: WorkflowStep["status"],
  startedMinutesAgo: number,
  overrides: Partial<WorkflowStep> = {},
): WorkflowStep => ({
  name,
  kind,
  status,
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: minutesAgo(startedMinutesAgo),
  endedAt: status === "running" ? null : minutesAgo(Math.max(0, startedMinutesAgo - 3)),
  ...overrides,
});

const runBase = {
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  endedAt: null,
  originThreadId: WORKFLOW_ORIGIN_THREAD,
} as const;

const detailOf = (
  run: WorkflowRun,
  steps: ReadonlyArray<WorkflowStep>,
  usage: WorkflowRunDetail["usage"],
  questions: ReadonlyArray<WorkflowQuestion> = [],
): WorkflowRunDetail => ({
  run,
  steps,
  references: [],
  questions,
  ...(usage === undefined ? {} : { usage }),
});

export const RUN_ASKING: WorkflowRun = {
  ...runBase,
  runId: "run-release-0412",
  workflow: "release",
  version: 3,
  title: "Release 2.13.2",
  status: "waiting",
  detail: "Waiting for your answer: Ship 2.13.2?",
  progress: {
    done: 3,
    failed: 0,
    step: { name: "confirm-ship", kind: "ask", status: "running", startedAt: minutesAgo(6) },
  },
  startedAt: minutesAgo(41),
  updatedAt: minutesAgo(6),
};

export const RUN_WAITING: WorkflowRun = {
  ...runBase,
  runId: "run-triage-0813",
  workflow: "triage",
  version: 1,
  title: "Triage #812 · export test is flaky",
  status: "waiting",
  detail: "Waiting for a thread to settle",
  progress: {
    done: 2,
    failed: 0,
    step: { name: "export-settled", kind: "wait", status: "running", startedAt: minutesAgo(12) },
  },
  startedAt: minutesAgo(27),
  updatedAt: minutesAgo(12),
};

export const RUN_RUNNING: WorkflowRun = {
  ...runBase,
  runId: "run-docs-0900",
  workflow: "triage",
  version: 1,
  title: "Triage #815 · docs build fails",
  status: "running",
  detail: null,
  progress: {
    done: 1,
    failed: 0,
    step: { name: "classify", kind: "agent", status: "running", startedAt: minutesAgo(2) },
  },
  startedAt: minutesAgo(3),
  updatedAt: minutesAgo(2),
};

export const RUN_PAUSED: WorkflowRun = {
  ...runBase,
  runId: "run-nightly-0317",
  workflow: "nightly-deps",
  version: 2,
  title: "Nightly dependency bump",
  status: "paused",
  detail: "Step bump failed 3 times: pnpm install exited with code 1",
  pauses: 2,
  resumesAt: minutesAhead(18),
  progress: {
    done: 1,
    failed: 1,
    step: { name: "bump", kind: "agent", status: "failed", startedAt: minutesAgo(65) },
  },
  startedAt: minutesAgo(92),
  updatedAt: minutesAgo(9),
};

export const RUN_COMPLETED: WorkflowRun = {
  ...runBase,
  runId: "run-triage-0809",
  workflow: "triage",
  version: 1,
  title: "Triage #809 · typo in onboarding copy",
  status: "completed",
  result: { label: "docs", action: "opened #812" },
  detail: "Labeled docs",
  progress: { done: 2, failed: 0, step: null },
  startedAt: minutesAgo(190),
  updatedAt: minutesAgo(184),
  endedAt: minutesAgo(184),
};

/** Started by a trigger, so no thread owns it. */
const { originThreadId: _origin, ...runBaseWithoutOrigin } = runBase;
export const RUN_FROM_TRIGGER: WorkflowRun = {
  ...runBaseWithoutOrigin,
  runId: "run-trigger-0301",
  workflow: "nightly-deps",
  version: 2,
  title: "Nightly dependency bump · scheduled",
  status: "completed",
  detail: "14 packages bumped",
  progress: { done: 3, failed: 0, step: null },
  startedAt: minutesAgo(600),
  updatedAt: minutesAgo(590),
  endedAt: minutesAgo(590),
};

/** A trigger's run that stopped on a failing step: no thread owns it, so it opens in a dialog. */
export const RUN_TRIGGER_PAUSED: WorkflowRun = {
  ...runBaseWithoutOrigin,
  runId: "run-trigger-paused",
  workflow: "nightly-deps",
  version: 2,
  title: "Nightly dependency bump · scheduled",
  status: "paused",
  detail: "Step bump failed 3 times: pnpm install exited with code 1",
  pauses: 1,
  progress: {
    done: 1,
    failed: 1,
    step: { name: "bump", kind: "step", status: "failed", startedAt: minutesAgo(30) },
  },
  startedAt: minutesAgo(40),
  updatedAt: minutesAgo(30),
};

const LONG_NAME = "reconcile-every-lockfile-across-the-monorepo-and-every-nested-example-package";
/** Names and messages far longer than a row, to see them wrap or cut. */
export const RUN_LONG: WorkflowRun = {
  ...runBase,
  runId: "run-long",
  workflow: "nightly-deps-with-a-very-long-workflow-name-for-the-whole-monorepo",
  version: 2,
  title:
    "Nightly dependency bump across the desktop host, the web renderer, the server, the contracts package and every example project in the monorepo",
  status: "paused",
  detail:
    "Step reconcile failed 3 times: pnpm install exited with code 1 while resolving the peer dependency graph for the web renderer and the desktop host at the same time",
  pauses: 2,
  progress: {
    done: 1,
    failed: 1,
    step: { name: LONG_NAME, kind: "agent", status: "failed", startedAt: minutesAgo(65) },
  },
  startedAt: minutesAgo(92),
  updatedAt: minutesAgo(9),
};

export const QUESTION_SHIP: WorkflowQuestion = {
  runId: RUN_ASKING.runId,
  name: "confirm-ship",
  kind: "release-gate",
  askedAt: minutesAgo(6),
  thread: { threadId: "thread-release-verify", environmentId: null },
  request: {
    title: "Ship 2.13.2?",
    choices: ["ship", "hold"],
    choiceDetails: [
      { value: "ship", description: "Publish the installers and tag the release." },
      { value: "hold", description: "Leave the release as it is.", requireReason: true },
    ],
    links: [
      { label: "Release notes", url: "https://github.com/houston/houston/releases/tag/v2.13.2" },
    ],
  },
};

const LONG_ERROR = Array.from(
  { length: 24 },
  (_, line) => `ERR_PNPM_PEER_DEP_ISSUES  line ${line + 1}: unmet peer react@^19.2.0, found 19.1.4`,
).join("\n");

export const RUN_DETAILS: Readonly<Record<string, WorkflowRunDetail>> = {
  [RUN_ASKING.runId]: detailOf(
    RUN_ASKING,
    [
      step("build", "step", "completed", 41, { detail: "pnpm build · 3m 12s" }),
      step("write-notes", "agent", "completed", 37, {
        threadId: "thread-release-notes",
        said: "Drafted notes for 14 commits. Two breaking changes called out.",
      }),
      step("verify-artifacts", "agent", "completed", 21, {
        threadId: "thread-release-verify",
        said: "Linux and Windows installers launch and report 2.13.2.",
      }),
      step("confirm-ship", "ask", "running", 6, { detail: "Ship 2.13.2?" }),
    ],
    { tokens: 148_000, budget: 400_000 },
    [QUESTION_SHIP],
  ),
  [RUN_WAITING.runId]: detailOf(
    RUN_WAITING,
    [
      step("classify", "agent", "completed", 27, {
        threadId: "thread-triage-classify",
        said: "Flaky test, not a product bug. Needs a fix on the export fixture.",
      }),
      step("start-fix", "agent", "completed", 24, {
        threadId: "thread-flaky",
        said: "Started a fix in a worktree and handed over the failing log.",
      }),
      step("export-settled", "wait", "running", 12, {
        waitKind: "thread",
        detail: "Thread settles, held for 5 minutes · gives up in 1h 48m",
        threadId: "thread-flaky",
      }),
    ],
    { tokens: 52_000, budget: 400_000 },
  ),
  [RUN_RUNNING.runId]: detailOf(
    RUN_RUNNING,
    [
      step("fetch-issue", "step", "completed", 3, { detail: "gh issue view 815" }),
      step("classify", "agent", "running", 2, { threadId: "thread-triage-classify" }),
    ],
    { tokens: 0, budget: null },
  ),
  [RUN_PAUSED.runId]: detailOf(
    RUN_PAUSED,
    [
      step("list-outdated", "step", "completed", 92, { detail: "14 packages behind" }),
      step("bump", "agent", "failed", 65, {
        attempts: 3,
        threadId: "thread-bump-deps",
        detail: LONG_ERROR,
      }),
    ],
    { tokens: 311_000, budget: 400_000 },
  ),
  [RUN_COMPLETED.runId]: detailOf(
    RUN_COMPLETED,
    [
      step("classify", "agent", "completed", 190, { threadId: "thread-triage-classify" }),
      step("label", "step", "completed", 186, { detail: "Labeled docs" }),
    ],
    { tokens: 0, budget: null },
  ),
  [RUN_TRIGGER_PAUSED.runId]: detailOf(
    RUN_TRIGGER_PAUSED,
    [
      step("list-outdated", "step", "completed", 40, { detail: "14 packages behind" }),
      step("bump", "step", "failed", 30, { attempts: 3, detail: LONG_ERROR }),
    ],
    { tokens: 0, budget: null },
  ),
  [RUN_LONG.runId]: detailOf(
    RUN_LONG,
    [
      step("list-outdated", "step", "completed", 92, {
        detail: `14 packages behind: ${"@tanstack/react-router, @tanstack/react-query, react, react-dom, vite, vitest, typescript, effect, ".repeat(2)}`,
      }),
      step(LONG_NAME, "agent", "failed", 65, {
        attempts: 3,
        threadId: "thread-bump-deps",
        detail: LONG_ERROR,
      }),
    ],
    { tokens: 398_000, budget: 400_000 },
  ),
  [RUN_FROM_TRIGGER.runId]: detailOf(
    RUN_FROM_TRIGGER,
    [step("bump", "step", "completed", 600, { detail: "14 packages bumped" })],
    { tokens: 0, budget: null },
  ),
};

const RELEASE_HASH = "9f3c1d7a52e84b06c1a7d03e5b9f28a4c6d1e0b7f35a82c94d7e61b0a3f5c8d2";
const OLD_RELEASE_HASH = "41b7e90c3d5a68f2e1c4079ab36d58e2f90c71a4b3d6e85f20c91a7b4e63d0f8";
const BABYSIT_HASH = "d41d8cd98f00b204e9800998ecf8427ed41d8cd98f00b204e9800998ecf8427e";
const LONG_HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

const file = (
  overrides: Partial<HoustonWorkflowFileApproval> & { readonly name: string },
): HoustonWorkflowFileApproval => ({
  state: "approved",
  hash: "c0a8d1e7",
  files: [overrides.name],
  approvedHash: "c0a8d1e7",
  approvedAt: minutesAgo(60 * 24 * 12),
  runtimeModes: [],
  permissions: [],
  offMachine: [],
  enabled: true,
  pendingRequest: null,
  ...overrides,
});

export const REQUEST_RELEASE = {
  name: "release.ts",
  hash: RELEASE_HASH,
  code: "WF-111",
  requestedAt: minutesAgo(4),
  expiresAt: minutesAhead(6),
  requestedBy: WORKFLOW_ORIGIN_THREAD,
  stale: false,
  thenStart: { workflow: "release", input: { tag: "v2.13.2", notify: ["#releases"] } },
} as const;

export const FILE_RELEASE = file({
  name: "release.ts",
  state: "changed",
  hash: RELEASE_HASH,
  files: ["release.ts", "lib/notes.ts"],
  approvedHash: OLD_RELEASE_HASH,
  runtimeModes: ["auto"],
  permissions: ["threads:send", "threads:interrupt", "mergeQueue:enqueue"],
  offMachine: ["webhook", "github:write", "mergeQueue"],
  pendingRequest: REQUEST_RELEASE,
});

export const FILE_BABYSIT = file({
  name: "pr-babysit.ts",
  state: "pending",
  hash: BABYSIT_HASH,
  approvedHash: null,
  approvedAt: null,
  runtimeModes: ["full-access"],
  permissions: ["threads:send", "computed"],
  offMachine: ["github:write"],
  pendingRequest: {
    name: "pr-babysit.ts",
    hash: BABYSIT_HASH,
    code: "WF-222",
    requestedAt: minutesAgo(2),
    expiresAt: minutesAhead(8),
    requestedBy: WORKFLOW_ORIGIN_THREAD,
    stale: false,
    thenStart: { workflow: "pr-babysit", input: null },
  },
});

export const FILE_LONG = file({
  name: "reconcile-lockfiles.ts",
  state: "pending",
  hash: LONG_HASH,
  approvedHash: null,
  approvedAt: null,
  runtimeModes: ["auto"],
  permissions: [],
  pendingRequest: {
    name: "reconcile-lockfiles.ts",
    hash: LONG_HASH,
    code: "WF-333",
    requestedAt: minutesAgo(1),
    expiresAt: minutesAhead(9),
    requestedBy: WORKFLOW_ORIGIN_THREAD,
    stale: false,
    thenStart: {
      workflow: "reconcile",
      input: {
        packages: Array.from({ length: 30 }, (_, index) => `@houston-app/package-${index + 1}`),
      },
    },
  },
});

const requestFrom = (name: string, hash: string) => ({
  name,
  hash,
  code: "WF-444",
  requestedAt: minutesAgo(1),
  expiresAt: minutesAhead(9),
  requestedBy: WORKFLOW_ORIGIN_THREAD,
  stale: false,
  thenStart: null,
});
/** A request made from a terminal: no thread to read it in, so Needs you sends a person to Settings. */
export const FILE_FROM_TERMINAL = file({
  name: "deploy.ts",
  state: "pending",
  hash: "7e57",
  approvedHash: null,
  approvedAt: null,
  pendingRequest: { ...requestFrom("deploy.ts", "7e57"), requestedBy: null },
});
/** A request whose file the server never answers a review for: the card stays on its loading line. */
export const FILE_UNREAD = file({
  name: "slow.ts",
  state: "pending",
  hash: "5105",
  approvedHash: null,
  approvedAt: null,
  pendingRequest: requestFrom("slow.ts", "5105"),
});
/** A request whose file the server cannot read. */
export const FILE_BROKEN = file({
  name: "broken.ts",
  state: "pending",
  hash: "b20c",
  approvedHash: null,
  approvedAt: null,
  pendingRequest: requestFrom("broken.ts", "b20c"),
});

/** A request for a version of the file that is not the one the server reads for the review. */
export const FILE_MOVED = file({
  name: "release.ts",
  state: "pending",
  hash: RELEASE_HASH,
  approvedHash: null,
  approvedAt: null,
  pendingRequest: { ...REQUEST_RELEASE, hash: "e4e4e4e4e4e4" },
});

export const FILE_TRIAGE = file({
  name: "triage.ts",
  runtimeModes: ["approval-required"],
  offMachine: ["webhook"],
});
export const FILE_NIGHTLY = file({ name: "nightly-deps.ts", runtimeModes: ["auto"] });
export const FILE_DIGEST = file({ name: "digest.ts", enabled: false });
export const FILE_REVOKED = file({
  name: "old-cleanup.ts",
  state: "revoked",
  approvedHash: null,
  approvedAt: null,
});

const RELEASE_OLD = `const { workflow, agent, ask } = Houston;

export default workflow(
  "release",
  { version: 2, payload: Schema.Struct({ tag: Schema.String }) },
  Effect.fn(function* ({ tag }) {
    yield* step("build", () => run("pnpm build"));
    yield* agent("write-notes", { prompt: notesPrompt(tag), runtime: "approval-required" });
    const answer = yield* ask("confirm-ship", { title: \`Ship \${tag}?\` });
    if (answer.choice === "ship") yield* step("publish", () => run("pnpm publish"));
  }),
);
`;

const RELEASE_NEW = `const { workflow, agent, ask, threads, mergeQueue } = Houston;

export default workflow(
  "release",
  {
    version: 3,
    payload: Schema.Struct({ tag: Schema.String }),
    permissions: { threads: ["send", "interrupt"] },
  },
  Effect.fn(function* ({ tag }) {
    yield* step("build", () => run("pnpm build"));
    yield* agent("write-notes", { prompt: notesPrompt(tag), runtime: "auto" });
    yield* agent("verify-artifacts", { prompt: verifyPrompt(tag), runtime: "auto" });
    const answer = yield* ask("confirm-ship", {
      title: \`Ship \${tag}?\`,
      choices: ["ship", "hold"],
    });
    if (answer.choice === "ship") {
      yield* step("publish", () => run("pnpm publish"));
      yield* mergeQueue.enqueue("land-changelog", changelogPullRequest);
    }
  }),
);
`;

const NOTES_HELPER = `export const notesPrompt = (tag: string) =>
  \`Write release notes for \${tag}. Group breaking changes first.\`;
`;

export const DETAIL_RELEASE: HoustonWorkflowApprovalDetail = {
  approval: FILE_RELEASE,
  current: [
    { path: "release.ts", source: RELEASE_NEW, flags: [] },
    { path: "lib/notes.ts", source: NOTES_HELPER, flags: [] },
  ],
  approved: [
    { path: "release.ts", source: RELEASE_OLD, flags: [] },
    { path: "lib/notes.ts", source: NOTES_HELPER, flags: [] },
  ],
  warnings: [],
};

const FLAGGED_SOURCE = `export default Houston.workflow("pr-babysit", { version: 1 }, Effect.fn(function* () {
  // check the checks\\u{202E} yield* threads.send("x", "y", "z");\\u{202C}
  yield* step("poll", () => run("gh pr checks"));
}));
`;

export const DETAIL_BABYSIT: HoustonWorkflowApprovalDetail = {
  approval: FILE_BABYSIT,
  current: [{ path: "pr-babysit.ts", source: FLAGGED_SOURCE, flags: ["bidi"] }],
  approved: null,
  warnings: [
    "pr-babysit.ts holds 2 bidirectional control characters, shown as \\u{202E} and \\u{202C}.",
  ],
};

const LONG_SOURCE = `export default Houston.workflow("reconcile", { version: 1 }, Effect.fn(function* ({ packages }) {\n${Array.from(
  { length: 140 },
  (_, line) =>
    `  yield* step("reconcile-${line + 1}", () => run("pnpm --filter ${"@houston-app/some-package-with-a-long-name"}-${line + 1} install --lockfile-only"));`,
).join("\n")}\n}));\n`;

export const DETAIL_LONG: HoustonWorkflowApprovalDetail = {
  approval: FILE_LONG,
  current: [{ path: "reconcile-lockfiles.ts", source: LONG_SOURCE, flags: [] }],
  approved: null,
  warnings: [],
};

/** A file that does not parse: nothing to read, and the problem as the only warning. */
export const FILE_UNPARSED = file({
  name: "unparsed.ts",
  state: "pending",
  hash: "d00dd00dd00d",
  approvedHash: null,
  approvedAt: null,
  pendingRequest: requestFrom("unparsed.ts", "d00dd00dd00d"),
});
export const DETAIL_UNPARSED: HoustonWorkflowApprovalDetail = {
  approval: FILE_UNPARSED,
  current: [],
  approved: null,
  warnings: ["unparsed.ts does not parse: line 12, unexpected token."],
};

const DEFINITION: WorkflowDefinitionFiles = {
  directory: "/home/user/.houston/workflows",
  single: false,
  revision: 1,
  problem: null,
  files: [
    { name: "release.ts", source: "", workflows: ["release@3"], problems: [] },
    { name: "triage.ts", source: "", workflows: ["triage@1"], problems: [] },
    { name: "nightly-deps.ts", source: "", workflows: ["nightly-deps@2"], problems: [] },
    { name: "pr-babysit.ts", source: "", workflows: ["pr-babysit@1"], problems: [] },
  ],
  problems: [],
};

export interface WorkflowScenario {
  readonly files: ReadonlyArray<HoustonWorkflowFileApproval>;
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions?: ReadonlyArray<WorkflowQuestion>;
  /** Reviews to serve in place of the default ones, by file name. */
  readonly details?: FakeWorkflows["details"];
}

/** The fake server's workflow state for one scenario. */
export function workflowFixture(scenario: WorkflowScenario): FakeWorkflows {
  const approvals: HoustonWorkflowApprovals = {
    directory: "/home/user/.houston/workflows",
    files: scenario.files,
  };
  return {
    approvals,
    snapshot: {
      workflows: WORKFLOW_SUMMARIES,
      runs: scenario.runs,
      questions: scenario.questions ?? [],
    },
    runs: RUN_DETAILS,
    details: {
      "release.ts": DETAIL_RELEASE,
      "pr-babysit.ts": DETAIL_BABYSIT,
      "reconcile-lockfiles.ts": DETAIL_LONG,
      "broken.ts": "unreadable",
      ...scenario.details,
    },
    definition: DEFINITION,
  };
}

export const ALL_FILES = [
  FILE_RELEASE,
  FILE_TRIAGE,
  FILE_NIGHTLY,
  FILE_BABYSIT,
  FILE_DIGEST,
  FILE_REVOKED,
] as const;

/** A scheduled task for the Automations page, which lists these above the workflow files. */
export const SCHEDULED_TASKS: ReadonlyArray<ScheduledTask> = [
  {
    id: ScheduledTaskId.make("nightly-issues"),
    title: "Review open issues every morning",
    prompt: "Review the issues opened since yesterday and label them.",
    enabled: true,
    schedule: { type: "interval", everyMs: 86_400_000 },
    projectId: ProjectId.make("project-render"),
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-09-17T00:00:00.000Z",
    updatedAt: "2026-09-17T00:00:00.000Z",
    nextRunAt: minutesAhead(60 * 9),
    lastRunAt: minutesAgo(60 * 15),
    lastRunStatus: "succeeded",
    lastRunError: null,
    runCount: 12,
  },
];
