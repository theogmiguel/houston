import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@houston-app/contracts";
import {
  CircleDotIcon,
  FolderTreeIcon,
  GitCompareIcon,
  GlobeIcon,
  ListChecksIcon,
  MessageSquareTextIcon,
  SquareTerminalIcon,
  TabletSmartphoneIcon,
} from "lucide-react";

import { useBrowserDefaults } from "../browser/browserDefaults";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import {
  LayoutLauncherColumn,
  LayoutLauncherColumns,
  LayoutLauncherRow,
} from "../components/ui/layout-launcher";
import { useT } from "../i18n/useT";
import { shortcutLabelForCommand } from "../keybindings";
import { useQuietThreadShell } from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { resolveRowPullRequest } from "../threads/rowPullRequest";
import {
  findLayoutSurfaceTabs,
  findLayoutTab,
  THREAD_TERMINAL_SURFACE_ID,
  type LayoutPageContent,
} from "./layoutModel";
import { useLayoutPane } from "./layoutPaneContext";
import { useLayoutStore } from "./layoutStore";
import { useOpenLayoutPage } from "./pageNavigation";
import { openLayoutSurfaceAt } from "./surfaceSync";
import { useThreadSurfaceOpeners, type LauncherSurfaceKind } from "./useThreadSurfaceOpeners";

const SURFACES: ReadonlyArray<{
  kind: LauncherSurfaceKind;
  label: string;
  icon: typeof GitCompareIcon;
  detail?: string;
}> = [
  { kind: "diff", label: "Changes", icon: GitCompareIcon },
  { kind: "files", label: "Files", icon: FolderTreeIcon },
  { kind: "terminal", label: "Terminal", icon: SquareTerminalIcon },
  { kind: "browser", label: "Browser", icon: GlobeIcon },
  { kind: "pull-request", label: "Pull request", icon: PullRequestGlyph.pullRequest },
  { kind: "pull-requests", label: "Linked pull requests", icon: PullRequestGlyph.link },
  {
    kind: "device",
    label: "Device",
    icon: TabletSmartphoneIcon,
    detail: "iOS Simulators and Android emulators.",
  },
  { kind: "side-chat", label: "Side chat", icon: MessageSquareTextIcon },
];

/** The app-wide command that already opens a surface, where one exists. */
const SURFACE_COMMANDS: Partial<Record<LauncherSurfaceKind, "diff.toggle" | "terminal.toggle">> = {
  diff: "diff.toggle",
  terminal: "terminal.toggle",
};

/** Kinds whose open is a store change the layout sync answers at once; the rest finish later. */
const IMMEDIATE_SURFACES: ReadonlySet<LauncherSurfaceKind> = new Set([
  "diff",
  "files",
  "terminal",
  "pull-request",
  "pull-requests",
  "device",
]);

/** What can open besides a new thread: a thread's surfaces, then the pages. */
export function LauncherOpeners({
  threadRef,
  tabId,
}: {
  /** The thread the surfaces belong to; without one only the pages are offered. */
  readonly threadRef: ScopedThreadRef | null;
  /** A launcher tab to turn into what opens; null opens it beside. */
  readonly tabId: string | null;
}) {
  const t = useT();
  const { paneId } = useLayoutPane();
  const openPage = useOpenLayoutPage();
  const focusedWorkspaceId = useLayoutStore((state) => state.layout.focusedWorkspaceId);

  const showPage = (kind: LayoutPageContent["kind"]) =>
    void openPage(
      kind,
      paneId !== null
        ? { kind: "pane", paneId }
        : { kind: "column", workspaceId: focusedWorkspaceId, index: 0 },
      tabId ?? undefined,
    );

  return (
    <LayoutLauncherColumns>
      {threadRef === null ? null : (
        <LauncherSurfaces threadRef={threadRef} tabId={tabId} paneId={paneId} />
      )}
      <LayoutLauncherColumn title={t("Open a page")}>
        <LayoutLauncherRow
          icon={<PullRequestGlyph.pullRequest aria-hidden className="size-4" />}
          label={t("Pull requests")}
          onSelect={() => showPage("pull-requests")}
        />
        <LayoutLauncherRow
          icon={<CircleDotIcon aria-hidden className="size-4" />}
          label={t("Issues")}
          onSelect={() => showPage("issues")}
        />
        <LayoutLauncherRow
          icon={<ListChecksIcon aria-hidden className="size-4" />}
          label={t("Tasks")}
          onSelect={() => showPage("tasks")}
        />
      </LayoutLauncherColumn>
    </LayoutLauncherColumns>
  );
}

function LauncherSurfaces({
  threadRef,
  tabId,
  paneId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string | null;
  readonly paneId: string | null;
}) {
  const t = useT();
  const openers = useThreadSurfaceOpeners(threadRef);
  const shell = useQuietThreadShell(threadRef);
  const pullRequest = shell === null ? null : resolveRowPullRequest(shell);
  const profiles = useBrowserDefaults().profiles;
  const focusedWorkspaceId = useLayoutStore((state) => state.layout.focusedWorkspaceId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const show = (kind: LauncherSurfaceKind, browserProfileId?: string) => {
    openLayoutSurfaceAt(
      threadRef,
      tabId !== null && paneId !== null
        ? { kind: "pane", paneId, replaceTabId: tabId }
        : { kind: "workspace", workspaceId: focusedWorkspaceId },
      () => openers.open(kind, browserProfileId),
    );
    if (!IMMEDIATE_SURFACES.has(kind)) return;
    // A surface that already had a tab is focused instead of placed, which leaves the launcher.
    const store = useLayoutStore.getState();
    if (kind === "terminal") {
      const terminal = findLayoutSurfaceTabs(store.layout, threadRef).find(
        ({ tab }) =>
          tab.content.kind === "surface" && tab.content.surfaceId === THREAD_TERMINAL_SURFACE_ID,
      );
      if (terminal) store.focusTab(terminal.tab.id);
    }
    if (tabId !== null && findLayoutTab(store.layout, (tab) => tab.id === tabId)) {
      store.closeTab(tabId);
    }
  };

  const rows = SURFACES.flatMap(({ kind, label, icon: Icon, detail }) => {
    if (!openers.surfaces[kind].available) return [];
    const row = {
      key: kind as string,
      icon: <Icon aria-hidden className="size-4" />,
      label: kind === "pull-request" && pullRequest !== null ? `#${pullRequest.number}` : t(label),
      detail: detail === undefined ? undefined : t(detail),
      shortcut: shortcutLabelForCommand(keybindings, SURFACE_COMMANDS[kind] ?? null),
      onSelect: () => show(kind),
    };
    if (kind === "browser" && profiles.length > 1) {
      return profiles.map((profile) => ({
        ...row,
        key: `browser:${profile.id}`,
        label: t("Browser in {name}", { name: profile.name }),
        shortcut: null,
        onSelect: () => show("browser", profile.id),
      }));
    }
    return [row];
  });

  if (rows.length === 0) return null;

  return (
    <LayoutLauncherColumn title={t("Open beside this thread")}>
      {rows.map(({ key, ...row }) => (
        <LayoutLauncherRow key={key} {...row} />
      ))}
    </LayoutLauncherColumn>
  );
}
