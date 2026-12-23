import { EnvironmentId, ThreadId, type ProjectEntry } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { setAppearanceMode } from "~/hooks/useTheme";

import { render } from "../../../test/render";

const CODE = `import { useRef } from "react";

export function PaneTabBar() {
  const strip = useRef(null);
  return <div ref={strip} />;
}
`;
const entries: readonly ProjectEntry[] = [
  { path: "apps", kind: "directory" },
  { path: "apps/PaneTabBar.tsx", kind: "file" },
  { path: "docs", kind: "directory" },
  { path: "README.md", kind: "file" },
];
const directory = {
  entries,
  load: () => Promise.resolve(),
  refresh: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories: new Set<string>(),
};

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => "files-screen-test" as never,
}));
vi.mock(import("~/hooks/useWorkspaceMutationRefresh"), () => ({
  useWorkspaceMutationRefresh: vi.fn(),
}));
vi.mock(import("~/state/vcs"), async (original) => ({
  ...(await original()),
  vcsEnvironment: { status: () => null } as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { workingTree: { files: [{ path: "apps/PaneTabBar.tsx", status: "modified" }] } },
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("~/state/queries"), async (original) => ({
  ...(await original()),
  useProjectPathSearch: (() => ({
    entries: [],
    isPending: false,
    error: null,
    truncated: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("./useDirectoryEntries"), () => ({
  useDirectoryEntries: () => directory as never,
}));
vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: (_environmentId: unknown, _cwd: unknown, path: string | null) => {
    const data =
      path === null
        ? null
        : { relativePath: path, contents: CODE, byteLength: CODE.length, truncated: false };
    return {
      data,
      diskData: data,
      error: null,
      isPending: false,
      readError: null,
      isNotFile: false,
      isFile: true,
      refresh: vi.fn(),
    };
  },
  useProjectEntriesQuery: (() => ({ data: { entries }, error: null, isPending: false })) as never,
}));

import FilePreviewPanel from "./FilePreviewPanel";

const environmentId = EnvironmentId.make("files-screen-test");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const captureDir = import.meta.env.VITE_HOUSTON_CAPTURE_DIR;

async function screen(
  width: number,
  relativePath: string | null,
  onOpenFile: (path: string) => void = () => {},
) {
  await page.viewport(width < 500 ? width : 1440, 900);
  return render(
    <div className="flex flex-col bg-background" style={{ width, height: 880 }}>
      <FilePreviewPanel
        environmentId={environmentId}
        cwd="/workspace"
        projectName="Houston"
        relativePath={relativePath}
        threadRef={threadRef}
        composerDraftTarget={threadRef}
        keybindings={[]}
        availableEditors={["zed"]}
        openInShortcutEnabled={false}
        revealLine={null}
        revealRequestId={0}
        onOpenFile={onOpenFile}
        onNavigateFolder={vi.fn()}
        folderTrail={undefined}
        onPendingChange={vi.fn()}
        selectedFilePending={false}
        workspaceMutationId={null}
      />
    </div>,
  );
}

function tokenColors() {
  return [...document.querySelectorAll("diffs-container")]
    .flatMap((host) => [...(host.shadowRoot?.querySelectorAll("span") ?? [])])
    .map((span) => getComputedStyle(span).color)
    .join();
}

async function capture(name: string) {
  if (!captureDir) return;
  await vi.waitFor(() => expect(document.body.textContent).not.toContain("Loading code"), 5000);
  // The diff workers colour code by the app's theme, which the class alone does not change.
  for (const theme of ["dark", "light"] as const) {
    const before = tokenColors();
    setAppearanceMode(theme);
    if (before) await vi.waitFor(() => expect(tokenColors()).not.toBe(before), 5000);
    await page.screenshot({ path: `${captureDir}/${name}-${theme}.png` });
  }
  setAppearanceMode("system");
}

describe("file screen", () => {
  it("puts the tree beside the file in a wide pane, changed files first", async () => {
    await using _screen = await screen(1312, "apps/PaneTabBar.tsx");
    const tree = page.getByRole("tree");
    await expect.element(tree).toBeVisible();
    await expect.element(page.getByText("Changed", { exact: true })).toBeVisible();
    await expect.element(page.getByText("All files", { exact: true })).toBeVisible();
    const rows = [...document.querySelectorAll('[data-item-path="apps/PaneTabBar.tsx"]')];
    expect(rows.map((row) => row.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    await expect.element(page.getByRole("button", { name: "Open in editor" })).toBeVisible();
    await capture("file");

    await page.getByRole("button", { name: "File menu" }).click();
    for (const name of ["Refresh files", "Expand all folders", "Go to project root"]) {
      await expect.element(page.getByRole("menuitem", { name })).toBeVisible();
    }
    await capture("file-menu");
  });

  it("keeps the tree one click away in a narrow pane and closes it on a choice", async () => {
    const onOpenFile = vi.fn();
    await using _screen = await screen(620, "apps/PaneTabBar.tsx", onOpenFile);
    await expect.element(page.getByRole("tree")).not.toBeInTheDocument();
    await capture("file-narrow");

    await page.getByRole("button", { name: "Show file explorer" }).click();
    await expect.element(page.getByRole("tree")).toBeVisible();
    await capture("file-narrow-tree");
    await page.getByRole("treeitem", { name: "README.md" }).click();
    expect(onOpenFile).toHaveBeenCalledWith("README.md");
    await expect.element(page.getByRole("tree")).not.toBeInTheDocument();
  });

  it("is the same screen with no file chosen", async () => {
    await using _screen = await screen(1312, null);
    await expect.element(page.getByRole("tree")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "File menu" })).toBeVisible();
    // The tree takes the whole pane until a file is chosen.
    expect(document.querySelector("aside")!.getBoundingClientRect().width).toBe(1312);
    await capture("files-tab");
  });

  it("fits a phone", async () => {
    await using _screen = await screen(390, "apps/PaneTabBar.tsx");
    await expect.element(page.getByRole("button", { name: "Show file explorer" })).toBeVisible();
    await capture("file-phone");
  });
});
