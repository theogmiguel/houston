import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestDetailView,
  PullRequestOperationError,
  type PullRequestReviewThread,
} from "@houston-app/contracts";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/fonts";
import "~/index.css";
import { setAppearanceMode } from "~/hooks/useTheme";
import { act, render } from "../../../test/render";

const state = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const filePatch = (path: string) =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -40,5 +40,6 @@ export function open(reference: Reference) {",
      "   const panel = readPanel(reference);",
      "-  return panel.show();",
      "+  if (panel.isOpen) return panel;",
      "+  return panel.show({ focus: true });",
      "   // keeps the scroll position",
      "   // and the selected tab",
      " }",
      "",
    ].join("\n");
  const diffAtom = (paths: ReadonlyArray<string>, truncated: boolean) =>
    Atom.make(() =>
      AsyncResult.success({
        patch: paths.map(filePatch).join(""),
        truncated,
        nextCursor: null,
      }),
    );
  return {
    detail: null as PullRequestDetailView | null,
    pending: false,
    error: null as string | null,
    failure: null as unknown,
    queued: false,
    canUpdate: true,
    update: vi.fn(),
    diffAtom,
    diff: diffAtom(["src/panel/open.ts"], false),
    allowed: Atom.make(true),
    denied: Atom.make(false),
  };
});

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/sourceControlActions"), async (original) => ({
  ...(await original()),
  usePreparePullRequestThreadAction: (() => ({
    isAllowed: true,
    run: vi.fn(),
    error: null,
  })) as never,
}));
vi.mock(import("./usePullRequestDetail"), async (original) => ({
  ...(await original()),
  usePullRequestDetail: (() => ({
    canWriteSourceControl: true,
    detailQuery: {
      isPending: state.pending,
      error: state.error,
      failure: state.failure,
      data: state.detail,
      refresh: vi.fn(),
    },
    activityQuery: { isPending: false, refresh: vi.fn(), error: null },
    activity: null,
    sharedSummary: state.detail,
    coreDetail: state.detail,
    detail: state.detail,
  })) as never,
}));
vi.mock(import("~/state/mergeQueue"), async (original) => ({
  ...(await original()),
  useMergeQueueEntry: (() => ({
    snapshot: null,
    entry: state.queued ? { number: 214 } : null,
    error: null,
    isPending: false,
  })) as never,
}));
vi.mock(import("~/state/usePullRequestStack"), async (original) => ({
  ...(await original()),
  usePullRequestStack: (() => ({
    data: null,
    isFresh: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (() => state.diff) as never,
      update: {
        ...actual.pullRequestEnvironment.update,
        permissionAtom: () => (state.canUpdate ? state.allowed : state.denied),
      },
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.update) as never,
}));

import { PullRequestDetailPanel } from "./PullRequestDetailPanel";

const person = (login: string, isBot = false) => ({ login, name: null, avatarUrl: null, isBot });

const check = (
  name: string,
  status: PullRequestCheck["status"],
  description: string | null = null,
): PullRequestCheck => ({
  name,
  status,
  description,
  url: "https://github.com/owner/repo/actions/runs/1",
  startedAt: "2026-09-02T10:00:00Z",
  completedAt: "2026-09-02T10:02:11Z",
});

const remark = (
  id: string,
  login: string,
  at: string,
  body: string,
  over: Partial<PullRequestComment> = {},
): PullRequestComment => ({
  id,
  kind: "issue-comment",
  author: person(login),
  body,
  createdAt: at,
  url: "https://github.com/owner/repo/pull/214",
  path: null,
  reviewState: null,
  ...over,
});

const finding = remark(
  "finding",
  "marina",
  "2026-09-02T11:50:00Z",
  "`show` steals focus from the composer when the panel is already open.",
  { kind: "review-comment", path: "src/panel/open.ts" },
);
const settled = remark(
  "settled",
  "marina",
  "2026-09-01T15:00:00Z",
  "Name this after what it returns.",
  { kind: "review-comment", path: "src/panel/read.ts" },
);
const thread = (
  comment: PullRequestComment,
  line: number,
  isResolved: boolean,
): PullRequestReviewThread => ({
  id: `thread-${comment.id}`,
  path: comment.path!,
  line,
  side: "right",
  isResolved,
  isOutdated: false,
  comments: [comment],
});

const base: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Houston",
  workspaceRoot: "/workspace",
  repository: "owner/houston",
  number: 214,
  title: "Keep the panel's place when a thread reopens it",
  body: "Reopening the panel used to reset it to the first tab.\n\n- remembers the tab per thread\n- leaves focus in the composer",
  url: "https://github.com/owner/houston/pull/214",
  author: person("theo"),
  viewer: "theo",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 128,
  deletions: 34,
  changedFiles: 1,
  headBranch: "fix/panel-place",
  baseBranch: "main",
  createdAt: "2026-09-01T09:00:00Z",
  updatedAt: "2026-09-02T12:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [person("marina")],
  labels: [{ name: "ui", color: "5319e7" }],
  checks: [
    check("Typecheck", "success"),
    check("Unit tests", "success"),
    check("Browser tests", "success"),
  ],
  comments: [
    settled,
    remark("note", "theo", "2026-09-01T16:00:00Z", "Renamed, thanks."),
    finding,
    remark("review", "marina", "2026-09-02T12:00:00Z", "One thing before this goes in.", {
      kind: "review",
      reviewState: "COMMENTED",
    }),
  ],
  commentCount: 4,
  commentsTruncated: false,
  reviewThreads: [thread(finding, 42, false), thread(settled, 12, true)],
  commits: [
    {
      oid: "8f65db6bc2b9e94e8f65db6bc2b9e94e8f65db6b",
      messageHeadline: "fix(web): remember the panel tab per thread",
      committedDate: "2026-09-01T09:30:00Z",
      additions: 41,
      deletions: 9,
    },
  ],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  capabilities: {
    diff: true,
    comment: true,
    search: true,
    actions: ["merge", "close", "draft", "ready", "reopen"],
    mergeMethods: ["squash", "merge", "rebase"],
    review: {
      inlineComment: true,
      reply: true,
      resolve: true,
      verdicts: ["approve", "request-changes", "comment"],
    },
    reviewers: { request: true, listCandidates: true },
    edit: { changeRequest: true, comment: true },
  },
  viewerPermissions: {
    actions: ["merge", "close", "draft", "ready", "reopen"],
    comment: true,
    resolve: true,
    verdicts: ["comment"],
    requestReviewers: true,
  },
};

const environmentId = EnvironmentId.make("environment");

function show(change: Partial<PullRequestDetailView> = {}) {
  localStorage.clear();
  state.detail = { ...base, ...change };
  state.pending = false;
  state.error = null;
  state.failure = null;
  state.queued = false;
  state.canUpdate = true;
  state.update.mockReset();
  state.update.mockResolvedValue({ _tag: "Success", value: undefined });
  state.diff = state.diffAtom(["src/panel/open.ts"], false);
}

async function open(
  size: { width: number; height: number } = { width: 1180, height: 960 },
  initialTab: "summary" | "code" = "summary",
) {
  await page.viewport(size.width, size.height);
  const container = document.createElement("div");
  container.className = "flex bg-background text-foreground";
  container.style.cssText = `height: ${size.height}px; width: ${size.width}px;`;
  const screen = await render(
    <PullRequestDetailPanel
      environmentId={environmentId}
      reference={base}
      context="page"
      initialTab={initialTab}
      shortcutsEnabled={false}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
    />,
    { container },
  );
  await document.fonts.ready;
  return screen;
}

const nextStep = (container: Element) =>
  container
    .querySelector("[data-pull-request-next-step]")
    ?.getAttribute("data-pull-request-next-step");

it("keeps an unsaved description after a failed save", async () => {
  show();
  state.update.mockResolvedValue({ _tag: "Failure", cause: new Error("offline") });
  await using screen = await open();
  await userEvent.click(screen.getByRole("button", { name: "Edit description" }));
  const textarea = screen.container.querySelector("textarea")!;
  await userEvent.clear(textarea);
  await userEvent.type(textarea, "Unsaved description");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(state.update).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(screen.container.querySelector("textarea")!.value).toBe("Unsaved description");
});

it("ticks a description checkbox placed after an attachment and edits from the ticked body", async () => {
  const body = "Intro\n\nhttps://example.com/shot.png\n\n## Test plan\n- [ ] First\n- [ ] Second";
  const ticked = body.replace("- [ ] Second", "- [x] Second");
  show({ body, observedAt: 1 });
  let finishSave = (_result: unknown) => {};
  state.update.mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)));
  await using screen = await open();
  const boxes = () => screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect([...boxes()].map((box) => box.disabled)).toEqual([false, false]);

  await userEvent.click(boxes()[1]!);
  expect(state.update).toHaveBeenCalledWith({
    environmentId: "environment",
    input: expect.objectContaining({ number: 214, body: ticked }),
  });
  expect([...boxes()].map((box) => box.checked)).toEqual([false, true]);
  await act(async () => finishSave({ _tag: "Success", value: undefined }));

  // The host has not been read since the save, so the editor starts from the ticked body.
  await userEvent.click(screen.getByRole("button", { name: "Edit description" }));
  expect(screen.container.querySelector("textarea")!.value).toBe(ticked);
});

it("leaves description checkboxes read-only without the right to edit it", async () => {
  show({ body: "- [ ] First" });
  state.canUpdate = false;
  await using screen = await open();
  expect(screen.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(
    true,
  );
});

it("lists activity in time order, with resolved conversations folded to one line", async () => {
  show();
  await using screen = await open();
  const list = screen.getByRole("list", { name: "Activity" });
  await expect.element(list).toBeVisible();
  const text = list.element().textContent ?? "";
  expect(text.indexOf("remember the panel tab")).toBeLessThan(text.indexOf("Renamed, thanks."));
  expect(text.indexOf("Renamed, thanks.")).toBeLessThan(text.indexOf("One thing before"));
  expect(text).not.toContain("Name this after what it returns.");
  await userEvent.click(screen.getByRole("button", { name: /read\.ts:12, resolved/ }));
  await expect.element(screen.getByText("Name this after what it returns.")).toBeVisible();
});

it("says how to reach a merged pull request without asking for anything", async () => {
  show({ state: "merged", mergedAt: "2026-09-02T12:00:00Z" });
  await using screen = await open();
  expect(nextStep(screen.container)).toBe("merged");
  await expect
    .element(screen.getByRole("button", { name: "Merge", exact: true }))
    .not.toBeInTheDocument();
});

it("mounts only the newest activity of a huge pull request", async () => {
  show({
    comments: [],
    reviewThreads: [],
    commits: Array.from({ length: 2000 }, (_, index) => ({
      oid: index.toString(16).padStart(40, "0"),
      messageHeadline: `Commit number ${index}`,
      committedDate: new Date(Date.UTC(2026, 8, 1, 0, index)).toISOString(),
    })),
  });
  await using screen = await open();
  await expect.element(screen.getByText("Commit number 1999")).toBeInTheDocument();
  const mounted = screen.getByRole("list", { name: "Activity" }).element().children.length;
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(200);
});

it("shows failing checks first and hands one to the thread", async () => {
  show({
    checks: [
      check("Typecheck", "success"),
      check("Browser tests", "failure", "2 tests failed"),
      check("Unit tests", "success"),
    ],
  });
  await using screen = await open();
  expect(nextStep(screen.container)).toBe("failing");
  await userEvent.click(screen.getByRole("button", { name: /^Checks/ }));
  await expect.element(screen.getByText("2 tests failed")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open log" })).toBeVisible();
});

it("keeps the file diff open and keeps Merge in reach on the Files tab", async () => {
  show({ reviewThreads: [], comments: [] });
  await using screen = await open(undefined, "code");
  await expect.element(screen.getByText("src/panel/open.ts").first()).toBeVisible();
  const merge = screen.getByRole("button", { name: /merge/i }).first();
  await expect.element(merge).toBeVisible();
  // A phone leaves it on the Conversation card and gives its row to the diff.
  await page.viewport(390, 844);
  await expect.element(merge).not.toBeInTheDocument();
});

it("gives the loading page the panel's whole width", async () => {
  show();
  Object.assign(state, { detail: null, pending: true });
  await using screen = await open();
  const status = screen.getByRole("status", { name: "Loading pull request" }).element();
  expect(status.getBoundingClientRect().width).toBe(1180);
});

// Photographs wait for paint (theme class, diff viewer), which no DOM event announces.
// oxlint-disable-next-line houston/no-real-time-wait-in-tests, houston/no-frame-waits-in-browser-tests -- capture settling only
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

async function photograph(name: string, theme: "light" | "dark" = "dark") {
  setAppearanceMode(theme);
  await settle();
  const picture = await page.screenshot({ base64: true });
  const base64 = typeof picture === "string" ? picture : (picture as { base64: string }).base64;
  await commands.writeCapture(name, base64);
}

const DESKTOP = { width: 1600, height: 960 };
const PHONE = { width: 390, height: 844 };
const SPLIT = { width: 560, height: 900 };

const failing = [
  check("Browser tests", "failure", "2 tests failed in panel.browser.test.tsx"),
  check("Typecheck", "success"),
  check("Unit tests", "success"),
];
const longTitle =
  "Keep the panel's place when a thread reopens it, including the scroll position of every tab and the fold state of each file";
const manyFiles = Array.from({ length: 60 }, (_, index) => `src/panel/part-${index}.ts`);

const STATES: ReadonlyArray<{
  readonly name: string;
  readonly change?: Partial<PullRequestDetailView>;
  readonly tab?: "code";
  readonly arrange?: () => void;
  readonly checksTab?: true;
  readonly everywhere?: true;
}> = [
  { name: "ready", everywhere: true },
  { name: "files", tab: "code", everywhere: true },
  { name: "failing", change: { checks: failing }, everywhere: true },
  { name: "failing-checks-tab", change: { checks: failing }, checksTab: true, everywhere: true },
  { name: "running", change: { checks: [check("Unit tests", "pending")] } },
  { name: "conflicts", change: { mergeability: "conflicting" } },
  {
    name: "changes-requested",
    change: {
      comments: [
        remark("asked", "marina", "2026-09-02T12:00:00Z", "Please keep the focus.", {
          kind: "review",
          reviewState: "CHANGES_REQUESTED",
        }),
      ],
      reviewThreads: [],
    },
  },
  { name: "draft", change: { isDraft: true } },
  { name: "merged", change: { state: "merged", mergedAt: "2026-09-02T12:00:00Z" } },
  { name: "closed", change: { state: "closed", closedAt: "2026-09-02T12:00:00Z" } },
  { name: "queued", arrange: () => (state.queued = true) },
  { name: "stacked", change: { baseBranch: "feat/panel-tabs" } },
  { name: "empty", change: { body: "", comments: [], reviewThreads: [], commits: [] } },
  {
    name: "long-title",
    change: { title: longTitle, headBranch: `fix/${"panel-keeps-its-place-".repeat(5)}` },
    everywhere: true,
  },
  {
    name: "many-files",
    tab: "code",
    change: { changedFiles: 60 },
    arrange: () => (state.diff = state.diffAtom(manyFiles, false)),
  },
  {
    name: "diff-too-large",
    tab: "code",
    arrange: () => (state.diff = state.diffAtom(["src/panel/open.ts"], true)),
  },
  { name: "loading", arrange: () => Object.assign(state, { detail: null, pending: true }) },
  {
    name: "unavailable",
    arrange: () => Object.assign(state, { detail: null, error: "GitHub could not be reached." }),
  },
  {
    name: "not-found",
    arrange: () =>
      Object.assign(state, {
        detail: null,
        error: "No pull request #214.",
        failure: new PullRequestOperationError({
          operation: "detail",
          detail: "No pull request #214.",
          reason: "not-found",
        }),
      }),
  },
];

it.each(STATES)("photographs $name", async (entry) => {
  if ((await commands.captureDirectory()) === null) return;
  // A skeleton breathes from fully transparent, which a still would catch at random.
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = "* { animation: none !important; }";
  const sizes = [
    { suffix: "", size: DESKTOP },
    ...(entry.everywhere
      ? [
          { suffix: "-phone", size: PHONE },
          { suffix: "-split", size: SPLIT },
        ]
      : []),
  ];
  for (const { suffix, size } of sizes) {
    show(entry.change);
    entry.arrange?.();
    await using screen = await open(size, entry.tab);
    if (entry.checksTab) {
      await userEvent.click(screen.getByRole("button", { name: /^Checks/ }));
    }
    await photograph(`${entry.name}${suffix}-dark`);
    if (entry.everywhere && suffix === "") await photograph(`${entry.name}-light`, "light");
    setAppearanceMode("dark");
  }
  still.remove();
  setAppearanceMode("light");
});
