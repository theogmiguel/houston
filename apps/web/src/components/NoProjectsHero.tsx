import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ServerProvider } from "@houston-app/contracts";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FolderPlusIcon,
  GitForkIcon,
  InfoIcon,
  SettingsIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { openAddProjectDialog } from "./AddProjectDialog";
import { isDesktopHost } from "../env";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { newProjectId } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useProjectScans } from "../onboarding/useProjectScans";
import {
  getOnboardingProviderState,
  selectOnboardingProvidersByDriver,
} from "../onboarding/providerReadiness.logic";
import {
  useEnvironmentHttpBaseUrl,
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { waitForProject } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { primaryServerProvidersAtom } from "../state/server";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { useHouston1Import } from "./settings/useHouston1Import";
import { Glyph } from "./ui/glyph";
import { Button } from "./ui/button";
import {
  FirstRunColumn,
  FirstRunFolderList,
  FirstRunFolderPlaceholder,
  FirstRunFolderRow,
  FirstRunNote,
  FirstRunTitle,
} from "./ui/first-run";
import { SidebarInset } from "./ui/sidebar";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Text } from "./ui/text";
import { HoustonMark } from "./HoustonWordmark";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const PROVIDER_LABELS: Partial<Record<string, string>> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  cursor: "Cursor",
  grok: "Grok",
  pi: "Pi",
  muse: "Muse Code",
  fx: "fx",
};

function providerLabel(provider: Pick<ServerProvider, "driver" | "displayName">): string {
  return PROVIDER_LABELS[provider.driver] || provider.displayName || provider.driver;
}

/** How many providers are ready, need a sign-in or a fix, or are not installed. */
function summarizeProviders(providers: ReadonlyArray<ServerProvider>) {
  const ready: string[] = [];
  let needsAttention = 0;
  let notInstalled = 0;
  for (const provider of providers) {
    const state = getOnboardingProviderState(provider);
    if (state === "ready") ready.push(providerLabel(provider));
    else if (state === "install" || (state === "disabled" && !provider.installed))
      notInstalled += 1;
    else if (state === "signIn" || state === "attention") needsAttention += 1;
  }
  return { ready, needsAttention, notInstalled };
}

/** One line that says where providers stand; the settings page it links to has the detail. */
export function providerStatusLine(providers: ReadonlyArray<ServerProvider>): string {
  if (providers.length === 0) return "No providers found";
  const { ready, needsAttention, notInstalled } = summarizeProviders(providers);
  const parts: string[] = [];
  if (ready.length > 0) {
    parts.push(
      ready.length <= 2 ? `${ready.join(" and ")} ready` : `${ready.length} providers ready`,
    );
  }
  if (needsAttention > 0)
    parts.push(`${needsAttention} need${needsAttention === 1 ? "s" : ""} attention`);
  if (notInstalled > 0) parts.push(`${notInstalled} not installed`);
  return parts.length > 0 ? parts.join(" · ") : "Checking providers…";
}

/** Folders listed: enough to hold the ones in current use without pushing the buttons away. */
const FOUND_FOLDER_LIMIT = 4;

const HOME_DIRECTORY = /^(?:\/home|\/Users)\/[^/]+(?=\/|$)|^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/u;

/** The home directory is noise in a list of the folders under it. */
export function tildePath(path: string): string {
  return path.replace(HOME_DIRECTORY, "~");
}

/** The folders agents have worked in, from the scan onboarding runs, newest first. */
function useFoundFolders() {
  const { environments } = useEnvironments();
  const operable = useEnvironmentsWithScope(
    environments.filter((environment) => environment.connection.phase === "connected"),
    AuthOrchestrationOperateScope,
  );
  const writable = [...operable];
  const scans = useProjectScans(writable);
  const folders = scans
    .flatMap((scan) =>
      (scan.data?.candidates ?? []).map((candidate) => ({
        ...candidate,
        environmentId: scan.environmentId,
      })),
    )
    .toSorted((a, b) => (b.lastActiveAt ?? "").localeCompare(a.lastActiveAt ?? ""))
    .slice(0, FOUND_FOLDER_LIMIT);
  const connecting = environments.some(
    (environment) =>
      environment.connection.phase !== "connected" && environment.connection.phase !== "offline",
  );
  const scanning =
    folders.length === 0 &&
    (scans.some((scan) => scan.isPending) || (writable.length === 0 && connecting));
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  return { folders, scanning, labels: writable.length > 1 ? labels : null };
}

type FoundFolder = ReturnType<typeof useFoundFolders>["folders"][number];

/** Adds a found folder as a project and opens a new thread in it. */
function useAddFoundFolder() {
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const openThread = useNewThreadHandler();
  const [adding, setAdding] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const add = async (folder: FoundFolder) => {
    setAdding(folder.path);
    setFailure(null);
    const projectId = newProjectId();
    const result = await createProject({
      environmentId: folder.environmentId,
      input: {
        projectId,
        title: folder.title,
        workspaceRoot: folder.path,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const reason = error instanceof Error ? error.message : "The server refused it.";
        setFailure(`Could not add ${folder.path}. ${reason}`);
      }
      setAdding(null);
      return;
    }
    const projectRef = scopeProjectRef(folder.environmentId, projectId);
    await waitForProject(projectRef);
    await openThread(projectRef);
    setAdding(null);
  };
  return { add, adding, failure };
}

export function NoProjectsHero() {
  const contentArea = workspaceAreaProps("home", 1, "Home");
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const navigate = useNavigate();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryProviders = useAtomValue(primaryServerProvidersAtom);
  const houston1 = useHouston1Import(primaryEnvironmentId);
  const found = useFoundFolders();
  const { add, adding, failure } = useAddFoundFolder();
  const houston1Projects =
    primaryEnvironmentId !== null && houston1.statuses.tasks?.state === "available"
      ? (houston1.statuses.tasks.workspaceCount ?? 0)
      : 0;
  const canImportHouston1 = houston1Projects > 0;
  const houston1Tasks =
    houston1.statuses.tasks?.state === "available" ? (houston1.statuses.tasks.taskCount ?? 0) : 0;
  const houston1ImportLabel = `Import ${[
    `${houston1Projects} ${houston1Projects === 1 ? "project" : "projects"}`,
    ...(houston1Tasks > 0 ? [`${houston1Tasks} ${houston1Tasks === 1 ? "task" : "tasks"}`] : []),
  ].join(" and ")} from Houston 1`;
  const providers =
    (primaryEnvironmentId === null
      ? undefined
      : providersByEnvironment.get(primaryEnvironmentId)) ?? primaryProviders;
  const byDriver = selectOnboardingProvidersByDriver(providers);
  const knownProviders = [...byDriver.values()];
  const statusLine = providerStatusLine(knownProviders);
  const summary = summarizeProviders(knownProviders);
  const providersOk = summary.needsAttention === 0 && summary.ready.length > 0;
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);
  const openProviderSetup = () => {
    void navigate({ to: "/settings/connections" });
  };
  const serverAddress = (() => {
    if (environmentHttpBaseUrl === null) return null;
    try {
      return new URL(environmentHttpBaseUrl).host;
    } catch {
      return null;
    }
  })();

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader desktop={isDesktopHost} />
        <FirstRunColumn>
          <div className="flex flex-col gap-1.5">
            <HoustonMark className="mb-2 size-9" />
            <FirstRunTitle>Pick a folder to work in</FirstRunTitle>
            <Text as="p" tone="muted">
              Agents run in it on this machine, and keep running when you close the window.
            </Text>
          </div>
          {found.scanning ? (
            <FirstRunFolderPlaceholder />
          ) : found.folders.length > 0 ? (
            <FirstRunFolderList role="group" aria-label="Folders on this machine">
              {found.folders.map((folder) => {
                const machine = found.labels?.get(folder.environmentId);
                const when =
                  folder.lastActiveAt === null ? "" : formatRelativeTimeLabel(folder.lastActiveAt);
                return (
                  <FirstRunFolderRow
                    key={`${folder.environmentId}:${folder.path}`}
                    name={folder.title}
                    path={tildePath(folder.path)}
                    title={folder.path}
                    detail={[machine, when].filter(Boolean).join(" · ")}
                    disabled={adding !== null}
                    onClick={() => void add(folder)}
                  />
                );
              })}
            </FirstRunFolderList>
          ) : null}
          {failure === null ? null : (
            <Text as="p" variant="caption" tone="danger" role="alert">
              {failure}
            </Text>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => openAddProjectDialog({ action: "open-folder" })}>
              <FolderPlusIcon className="size-4" />
              Choose a folder
            </Button>
            <Button variant="outline" onClick={() => openAddProjectDialog({ action: "clone" })}>
              <GitForkIcon className="size-4" />
              Clone a repository
            </Button>
            {scratchTargetEnvironmentId === null ? null : (
              <Button
                variant="ghost"
                onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
              >
                No project
              </Button>
            )}
          </div>
          {canImportHouston1 ? (
            <div className="flex flex-col items-start gap-1.5">
              <Button
                variant="outline"
                disabled={houston1.busy}
                onClick={() => void houston1.run()}
              >
                {houston1.busy ? "Importing…" : houston1ImportLabel}
              </Button>
              {houston1.failure === null ? null : (
                <Text as="p" variant="caption" tone="danger" role="alert">
                  {houston1.failure}
                </Text>
              )}
            </div>
          ) : null}
          <div className="-ms-2.5 flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={openProviderSetup}>
              {providersOk ? (
                <Glyph icon={CheckIcon} tone="success" className="size-4" />
              ) : (
                <CircleAlertIcon className="size-4 text-(--warn)" />
              )}
              {statusLine}
              <ChevronRightIcon className="size-3.5" />
            </Button>
            <Popover>
              <PopoverTrigger
                render={
                  <Button variant="ghost" size="icon-xs" aria-label="Where your prompts go" />
                }
              >
                <InfoIcon className="size-4" />
              </PopoverTrigger>
              <PopoverPopup side="top" className="w-72">
                <FirstRunNote>
                  The server listens on {serverAddress ?? "this machine"} only. Each agent sends
                  your prompts and the files it reads to its own provider; Houston sends nothing
                  else.
                </FirstRunNote>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 -ms-2"
                  onClick={() => void navigate({ to: "/welcome", hash: "setup" })}
                >
                  <SettingsIcon className="size-4" />
                  Set up Houston
                </Button>
              </PopoverPopup>
            </Popover>
          </div>
        </FirstRunColumn>
      </div>
    </SidebarInset>
  );
}
