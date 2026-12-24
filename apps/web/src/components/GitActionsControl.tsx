import {
  ThreadDetailsDeliveryFrame,
  ThreadDetailsNoPrDelivery,
  ThreadDetailsPrDelivery,
  type DeliveryGit,
} from "./chat/ThreadDetailsDelivery";
import { ThreadDetailsIssueRows } from "./chat/ThreadDetailsIssueRows";
import { ThreadDetailsPrRows, useStopWatching } from "./chat/ThreadDetailsPrRows";
import { ThreadDetailsGroup } from "./chat/ThreadDetailsSection";
import { useT } from "~/i18n/useT";
import {
  ThreadDetailsRowButton,
  ThreadDetailsRowContent,
  ThreadDetailsRowDiffCount,
} from "./ui/thread-details-row";
import {
  DELIVERY_ACTIVITY_CLS,
  DELIVERY_ELAPSED_CLS,
  DELIVERY_ERROR_CLS,
  DELIVERY_GLYPH_CLS,
  DELIVERY_SKELETON_BUTTON_CLS,
  DELIVERY_SKELETON_LINE_CLS,
  DELIVERY_SKELETON_TITLE_CLS,
  DELIVERY_TITLE_CLS,
} from "./ui/thread-details-recipes";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  SourceControlProviderKind,
  type ScopedThreadRef,
} from "@houston-app/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import type {
  GitRunStackedActionResult,
  GitStackedAction,
  SourceControlCloneProtocol,
  SourceControlProviderDiscoveryItem,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryVisibility,
  VcsStatusResult,
} from "@houston-app/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useDeadlinePassed } from "../hooks/useDeadline";
import { useNowSecond } from "../hooks/useNowSecond";
import { flushSync } from "react-dom";
import {
  CheckIcon,
  ChevronDownIcon,
  CloudDownloadIcon,
  CloudUploadIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitCompareIcon,
  LockIcon,
  GlobeIcon,
} from "lucide-react";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup } from "~/components/ui/radio-group";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import {
  buildMenuItems,
  formatGitActionElapsed,
  GIT_ACTION_SUCCESS_VISIBLE_MS,
  type GitActionProgressPresentation,
  type GitActionIconName,
  type GitActionMenuItem,
  type DefaultBranchConfirmableAction,
  requiresDefaultBranchConfirmation,
  resolveChangesTotals,
  resolveDefaultBranchActionDialogCopy,
  resolveFeatureBranchUnavailableReason,
  resolveGitActionProgressPresentation,
  resolveGitActionResultToastTiming,
  resolveLiveThreadBranchUpdate,
  resolveThreadBranchMetadataPatch,
  resolveQuickAction,
  resolveThreadBranchUpdate,
} from "./GitActionsControl.logic";
import { WizardPopup, WizardHeader, WizardSteps, WizardPanel, WizardFooter } from "./ui/wizard";
import { StartTruncatedPath } from "./StartTruncatedPath";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { MenuItem, MenuItemLabel } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Textarea } from "~/components/ui/textarea";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import {
  useGitStackedAction,
  useSourceControlActionRunning,
  useSourceControlPublishRepositoryAction,
  useVcsInitAction,
  useVcsPullAction,
} from "../state/sourceControlActions";
import { useProject, useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import { resolveThreadCurrentPullRequestLink } from "@houston-app/client-runtime/thread-pull-requests";
import { useSupportsMultiplePullRequests } from "~/hooks/useSupportsMultiplePullRequests";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useRightPanelStore } from "~/rightPanelStore";
import { useLinkedThreadPullRequest } from "./ThreadStatusIndicators";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { BranchesWorktreesDialog } from "./ui/branches-worktrees-dialog";
import { vcsActionManager, vcsEnvironment, vcsStatusRevalidation } from "~/state/vcs";
import { useLayoutPane } from "~/layout/layoutPaneContext";
import { useRetainedValue } from "./Sidebar.logic";
import { useVcsStatusRefreshOnPaneVisible } from "~/hooks/useVcsStatusRefreshOnPaneVisible";
import { randomUUID } from "~/lib/utils";
import { resolvePathLinkTarget } from "@houston-app/shared/fileLinks";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "./chat/threadDetailsPanelStyles";
import { getSourceControlPresentation, sourceControlIcon } from "~/sourceControlPresentation";
import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { formatDiffCount } from "@houston-app/client-runtime/diff-count";
import { useOpenLink } from "~/browser/useOpenLink";
import { RepositorySelectionRow } from "./ui/repository-list";
import { selectActiveRepositoryKey, useActiveRepositoryStore } from "~/state/activeRepository";
import { useThreadRepositories } from "~/state/threadRepositories";
import {
  branchLabel,
  isMultiRepository,
  repositoryErrorMessage,
  resolveGitActionsRepository,
  type RepositoryChoice,
} from "./diffs/multiRepositoryChanges.logic";

interface GitActionsControlProps {
  gitCwd: string | null;
  activeThreadRef: ScopedThreadRef | null;
  draftId?: DraftId;
  /** The pull request, its facts and linked issues. */
  showDelivery?: boolean;
  showActions?: boolean;
  showChanges?: boolean;
  /** Renders only a Commit button for `gitCwd`, with the dialogs it opens. */
  commitButtonOnly?: boolean;
  onOpenChanges?: () => void;
  onComposerFocusRequest?: (() => void) | undefined;
  /** Drawn between the delivery block and the changes rows. */
  between?: ReactNode;
}

interface PendingDefaultBranchAction {
  action: DefaultBranchConfirmableAction;
  branchName: string;
  includesCommit: boolean;
  commitMessage?: string;
  onConfirmed?: () => void;
  filePaths?: string[];
}

interface RunGitActionWithToastInput {
  action: GitStackedAction;
  commitMessage?: string;
  onConfirmed?: () => void;
  skipDefaultBranchPrompt?: boolean;
  statusOverride?: VcsStatusResult | null;
  featureBranch?: boolean;
  filePaths?: string[];
}

interface InlineGitActionSuccess {
  readonly title: string;
  readonly description: string | null;
  readonly scopeKey: string;
  readonly expiresAtMs: number;
}

const inlineSuccessExpiresAt = () => Date.now() + GIT_ACTION_SUCCESS_VISIBLE_MS;

type RefreshVcsStatus = (target: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly input: { readonly cwd: string };
}) => Promise<unknown>;

function requestVcsStatusRefresh(
  refresh: RefreshVcsStatus,
  environmentId: ScopedThreadRef["environmentId"] | null,
  cwd: string | null,
): void {
  if (environmentId === null || cwd === null) {
    return;
  }
  void refresh({ environmentId, input: { cwd } });
}
const RUNNING_SOURCE_CONTROL_ACTIONS = ["runStackedAction", "pull", "publishRepository"] as const;

const PUBLISH_PROVIDER_OPTIONS = sourceControlClients.definitions.map((definition) => ({
  value: definition.kind,
  label: definition.pickerLabel,
  description: definition.publishDescription,
  pathPlaceholder: definition.repositoryPathHint,
  definition,
  Icon: sourceControlIcon(definition),
}));

function publishProviderOption(provider: SourceControlProviderKind) {
  return (
    PUBLISH_PROVIDER_OPTIONS.find((option) => option.value === provider) ??
    PUBLISH_PROVIDER_OPTIONS[0]!
  );
}

function getPublishProviderReadiness(input: {
  provider: SourceControlProviderKind;
  sourceControlProviders: ReadonlyArray<SourceControlProviderDiscoveryItem>;
}): { readonly ready: boolean; readonly hint: string | null } {
  const discovered = input.sourceControlProviders.find(
    (provider) => provider.kind === input.provider,
  );
  if (!discovered) {
    return {
      ready: false,
      hint: "Provider status unavailable. Open Settings -> Connections -> Source control and issue trackers and rescan.",
    };
  }
  if (discovered.status !== "available") {
    return { ready: false, hint: discovered.installHint };
  }
  if (discovered.auth.status === "unauthenticated") {
    return {
      ready: false,
      hint:
        Option.getOrNull(discovered.auth.detail) ??
        `${discovered.label} is not authenticated. Open Settings -> Connections -> Source control and issue trackers for setup guidance.`,
    };
  }
  return { ready: true, hint: null };
}

function getMenuActionDisabledReason({
  item,
  gitStatus,
  isBusy,
  hasPrimaryRemote,
}: {
  item: GitActionMenuItem;
  gitStatus: VcsStatusResult | null;
  isBusy: boolean;
  hasPrimaryRemote: boolean;
}): string | null {
  if (!item.disabled) return null;
  if (isBusy) return "Git action in progress.";
  if (!gitStatus) return "Git status is unavailable.";

  const hasBranch = gitStatus.refName !== null;
  const hasChanges = gitStatus.hasWorkingTreeChanges;
  const isAhead = gitStatus.aheadCount > 0;
  const isBehind = gitStatus.behindCount > 0;
  const terminology = getSourceControlPresentation(gitStatus.sourceControlProvider).terminology;

  if (item.id === "commit") {
    if (!hasChanges) {
      return "Worktree is clean. Make changes before committing.";
    }
    return "Commit is currently unavailable.";
  }

  if (item.id === "push") {
    if (!hasBranch) {
      return "Detached HEAD: check out a branch before pushing.";
    }
    if (hasChanges) {
      return "Commit or stash local changes before pushing.";
    }
    if (isBehind) {
      return "Branch is behind upstream. Pull/rebase before pushing.";
    }
    if (!gitStatus.hasUpstream && !hasPrimaryRemote) {
      return 'Add an "origin" remote before pushing.';
    }
    if (!isAhead) {
      return "No local commits to push.";
    }
    return "Push is currently unavailable.";
  }

  if (!hasBranch) {
    return `Detached HEAD: check out a branch before creating a ${terminology.singular}.`;
  }
  if (!gitStatus.hasUpstream && !hasPrimaryRemote) {
    return `Add an "origin" remote before creating a ${terminology.singular}.`;
  }
  if ((gitStatus.aheadOfDefaultCount ?? gitStatus.aheadCount) <= 0) {
    return `No local commits to include in a ${terminology.singular}.`;
  }
  if (isBehind) {
    return `Branch is behind upstream. Pull/rebase before creating a ${terminology.singular}.`;
  }
  return `Create ${terminology.singular} is currently unavailable.`;
}

const COMMIT_DIALOG_TITLE = "Commit changes";
const COMMIT_DIALOG_DESCRIPTION =
  "Review and confirm your commit. Leave the message blank to auto-generate one.";

function GitActionItemIcon({
  icon,
  SourceControlIcon,
}: {
  icon: GitActionIconName;
  SourceControlIcon: ReturnType<typeof getSourceControlPresentation>["Icon"];
}) {
  if (icon === "commit") return <GitCommitIcon />;
  if (icon === "push") return <CloudUploadIcon />;
  return <SourceControlIcon />;
}

/** A status line under the git actions menu items. */
function GitMenuNote({ error = false, children }: { error?: boolean; children: ReactNode }) {
  return (
    <p className={cn("px-2 py-1.5 text-xs", error ? "text-destructive" : "text-warning")}>
      {children}
    </p>
  );
}

function GitActionElapsedTime({
  startedAtMs,
  className,
}: {
  startedAtMs: number | null;
  className?: string;
}) {
  return startedAtMs === null ? null : (
    <RunningGitActionElapsedTime startedAtMs={startedAtMs} className={className} />
  );
}

function RunningGitActionElapsedTime({
  startedAtMs,
  className,
}: {
  startedAtMs: number;
  className: string | undefined;
}) {
  const nowMs = useNowSecond();
  const elapsed = formatGitActionElapsed(startedAtMs, nowMs);
  if (!elapsed) {
    return null;
  }

  return <p className={className}>{elapsed}</p>;
}

function GitActionProgressButtonContent({ progress }: { progress: GitActionProgressPresentation }) {
  const hasOutput = progress.output !== null;

  return (
    <div
      aria-atomic="false"
      aria-live="polite"
      className={cn(
        "grid min-w-0 flex-1 items-center",
        "grid-cols-[auto_minmax(0,1fr)] grid-rows-[1.5rem] gap-x-3",
      )}
      role="status"
    >
      <Spinner aria-hidden="true" className="row-start-1 -mx-0.5 shrink-0" />
      <p className={cn("row-start-1 min-w-0 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
        {progress.status}
      </p>
      <div
        className={cn(
          "col-start-2 grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
          hasOutput ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <Tooltip>
            <TooltipTrigger
              render={
                <p className="truncate pt-0.5 text-left text-2xs font-normal text-muted-foreground" />
              }
            >
              {progress.output}
            </TooltipTrigger>
            <TooltipPopup side="bottom" className="max-w-96 break-words">
              {progress.output}
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

function GitActionSuccessButtonContent({ success }: { success: InlineGitActionSuccess }) {
  const hasDescription = success.description !== null;

  return (
    <div
      aria-live="polite"
      className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[1.5rem] items-center gap-x-3"
      role="status"
    >
      <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success" />
      <p className={cn("min-w-0 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
        {success.title}
      </p>
      <div
        className={cn(
          "col-start-2 grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
          hasDescription ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <Tooltip>
            <TooltipTrigger
              render={
                <p className="truncate pt-0.5 text-left text-2xs font-normal text-muted-foreground" />
              }
            >
              {success.description}
            </TooltipTrigger>
            <TooltipPopup side="bottom" className="max-w-96 break-words">
              {success.description}
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

interface PublishRepositoryDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: ScopedThreadRef["environmentId"] | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly gitCwd: string;
}

function PublishRepositoryDialog(props: PublishRepositoryDialogProps) {
  const openLink = useOpenLink(props.threadRef);
  const navigate = useNavigate();
  const sourceControlDiscovery = useEnvironmentQuery(
    props.environmentId === null
      ? null
      : sourceControlEnvironment.discovery({
          environmentId: props.environmentId,
          input: {},
        }),
  );
  const [selectedPublishProvider, setSelectedPublishProvider] =
    useState<SourceControlProviderKind | null>(null);
  const [publishRepositoryOverride, setPublishRepositoryOverride] = useState<string | null>(null);
  const [publishVisibility, setPublishVisibility] =
    useState<SourceControlRepositoryVisibility>("private");
  const [publishRemoteName, setPublishRemoteName] = useState("origin");
  const [publishProtocol, setPublishProtocol] = useState<SourceControlCloneProtocol>("ssh");
  const [publishWizardStep, setPublishWizardStep] = useState(0);
  const [publishAdvancedOpen, setPublishAdvancedOpen] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishResult, setPublishResult] = useState<SourceControlPublishRepositoryResult | null>(
    null,
  );
  const sourceControlScope = {
    environmentId: props.environmentId,
    cwd: props.gitCwd,
  };
  const publishRepositoryAction = useSourceControlPublishRepositoryAction(sourceControlScope);
  const publishAccountByProvider = new Map<string, string | null>();
  for (const provider of sourceControlDiscovery.data?.sourceControlProviders ?? []) {
    publishAccountByProvider.set(provider.kind, Option.getOrNull(provider.auth.account));
  }
  const publishSourceControlProviders = sourceControlDiscovery.data?.sourceControlProviders ?? [];
  const publishReadinessByProvider = new Map(
    PUBLISH_PROVIDER_OPTIONS.map((option) => [
      option.value,
      getPublishProviderReadiness({
        provider: option.value,
        sourceControlProviders: publishSourceControlProviders,
      }),
    ]),
  );
  const publishProviderReadiness = (provider: SourceControlProviderKind) =>
    publishReadinessByProvider.get(provider) ?? { ready: false, hint: null };
  const hasReadyPublishProvider = PUBLISH_PROVIDER_OPTIONS.some(
    (option) => publishProviderReadiness(option.value).ready,
  );
  const sortedPublishProviderOptions = PUBLISH_PROVIDER_OPTIONS.toSorted((left, right) => {
    const leftReady = publishProviderReadiness(left.value).ready;
    const rightReady = publishProviderReadiness(right.value).ready;
    if (leftReady !== rightReady) {
      return leftReady ? -1 : 1;
    }
    return left.label.localeCompare(right.label);
  });
  const firstReadyPublishProvider = sortedPublishProviderOptions.find(
    (option) => publishProviderReadiness(option.value).ready,
  )?.value;
  const publishProvider =
    selectedPublishProvider !== null && publishProviderReadiness(selectedPublishProvider).ready
      ? selectedPublishProvider
      : (firstReadyPublishProvider ??
        selectedPublishProvider ??
        sourceControlClients.get(undefined).kind);
  const selectedPublishProviderReadiness = publishProviderReadiness(publishProvider);
  const publishAccount = publishAccountByProvider.get(publishProvider) ?? null;
  const publishRepositoryPrefill = publishAccount ? `${publishAccount}/` : "";
  const publishRepository = publishRepositoryOverride ?? publishRepositoryPrefill;
  const currentPublishProvider = publishProviderOption(publishProvider);
  const publishHost = currentPublishProvider.definition.publishHost(
    Option.getOrNull(
      sourceControlDiscovery.data?.sourceControlProviders.find(
        (provider) => provider.kind === publishProvider,
      )?.auth.host ?? Option.none(),
    ),
  );
  const publishPathPlaceholder = currentPublishProvider.pathPlaceholder;
  const publishProviderLabel = currentPublishProvider.label;
  const publishWizardSteps = ["Provider", "Repository", "Summary"] as const;
  const publishWizardStepSummaries = [
    publishProviderLabel,
    publishResult?.repository.nameWithOwner ?? null,
    null,
  ] as const;

  const publishRepositoryParts = publishRepository.trim().split("/");
  const publishRepositoryOwner = publishRepositoryParts[0]?.trim() ?? "";
  const publishRepositoryName = publishRepositoryParts.slice(1).join("/").trim();
  const canSubmitPublishRepository =
    publishRepositoryAction.isAllowed &&
    selectedPublishProviderReadiness.ready &&
    !publishRepositoryAction.isPending &&
    publishRepositoryOwner.length > 0 &&
    publishRepositoryName.length > 0;

  const submitPublishRepository = () => {
    if (!canSubmitPublishRepository) {
      return;
    }

    setPublishError(null);

    void (async () => {
      const result = await publishRepositoryAction.run({
        provider: publishProvider,
        repository: publishRepository.trim(),
        visibility: publishVisibility,
        remoteName: publishRemoteName.trim() || "origin",
        protocol: publishProtocol,
      });

      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setPublishError(error instanceof Error ? error.message : "An error occurred.");
        }
        return;
      }

      flushSync(() => {
        setPublishResult(result.value);
        setPublishWizardStep(2);
      });
    })();
  };

  const resetState = () => {
    setPublishRemoteName("origin");
    setPublishRepositoryOverride(null);
    setPublishWizardStep(0);
    setPublishAdvancedOpen(false);
    setPublishError(null);
    setPublishResult(null);
  };

  const handleOpenChange = (open: boolean) => {
    props.onOpenChange(open);
    if (!open) {
      resetState();
    }
  };

  const openSourceControlSettings = () => {
    handleOpenChange(false);
    void navigate({ to: "/settings/source-control" });
  };

  return (
    <Dialog open={props.open} onOpenChange={handleOpenChange}>
      <WizardPopup>
        <WizardHeader
          title="Publish repository"
          description="Pick where to host it, then point us at a repo to push to."
        >
          <WizardSteps
            steps={publishWizardSteps}
            currentStep={publishWizardStep}
            summaries={publishWizardStepSummaries}
            showSummaries
            isStepDisabled={(index) =>
              publishWizardStep === 2 ||
              index >= publishWizardSteps.length - 1 ||
              index > publishWizardStep
            }
            onStepChange={setPublishWizardStep}
          />
        </WizardHeader>

        <WizardPanel>
          <div className={cn("space-y-2", publishWizardStep !== 0 && "hidden")}>
            <span id="publish-provider-cards-label" className="text-xs font-medium text-foreground">
              Provider
            </span>
            <RadioGroup
              value={publishProvider}
              onValueChange={(value) => {
                setSelectedPublishProvider(value as SourceControlProviderKind);
                setPublishRepositoryOverride(null);
              }}
              aria-labelledby="publish-provider-cards-label"
              className="grid grid-cols-2"
            >
              {sortedPublishProviderOptions.map((option) => {
                const readiness = publishProviderReadiness(option.value);
                const isSelected = publishProvider === option.value && readiness.ready;
                if (!readiness.ready) {
                  return (
                    <div
                      key={option.value}
                      className="relative flex cursor-not-allowed items-center gap-3 rounded-lg border border-border bg-background px-3 py-3 text-left opacity-64 dark:border-transparent dark:bg-foreground/[0.035]"
                    >
                      <option.Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {option.label}
                      </span>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="warning-outline"
                              size="micro"
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                openSourceControlSettings();
                              }}
                            >
                              Setup Required
                            </Button>
                          }
                        />
                        <TooltipPopup side="top" align="end">
                          {readiness.hint ??
                            "Open Settings -> Connections -> Source control and issue trackers to configure this provider."}
                        </TooltipPopup>
                      </Tooltip>
                    </div>
                  );
                }

                return (
                  <RadioPrimitive.Root
                    key={option.value}
                    value={option.value}
                    className={cn(
                      "relative flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-3 text-left outline-none transition-[background-color,border-color,box-shadow]",
                      "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                      isSelected
                        ? "border-primary bg-background shadow-sm ring-2 ring-inset ring-primary/35 dark:border-transparent dark:bg-primary/10 dark:shadow-none dark:ring-1 dark:ring-primary/30"
                        : "border-border bg-background hover:border-foreground/20 hover:bg-muted/50 dark:border-transparent dark:bg-foreground/[0.035] dark:hover:bg-hover",
                    )}
                  >
                    <option.Icon className="size-5 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {option.label}
                    </span>
                  </RadioPrimitive.Root>
                );
              })}
            </RadioGroup>
          </div>

          <div className={cn("space-y-5", publishWizardStep !== 1 && "hidden")}>
            <div className="space-y-2">
              <label
                htmlFor="publish-repository-path"
                className="text-xs font-medium text-foreground"
              >
                Repository
              </label>
              <div className="flex items-stretch overflow-hidden rounded-md border border-input bg-background focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring">
                <span className="flex shrink-0 items-center gap-1.5 border-r border-input bg-muted/50 px-2.5 font-mono text-xs text-muted-foreground">
                  <currentPublishProvider.Icon className="size-3.5" />
                  {publishHost}/
                </span>
                <input
                  id="publish-repository-path"
                  name="publish-repository-path"
                  value={publishRepository}
                  onChange={(event) => {
                    setPublishRepositoryOverride(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      submitPublishRepository();
                    }
                  }}
                  placeholder={publishPathPlaceholder}
                  disabled={publishRepositoryAction.isPending}
                  className="w-full bg-transparent px-3 py-2 font-mono text-sm placeholder:text-muted-foreground/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <span
                id="publish-visibility-cards-label"
                className="text-xs font-medium text-foreground"
              >
                Visibility
              </span>
              <RadioGroup
                value={publishVisibility}
                onValueChange={(value) =>
                  setPublishVisibility(value as SourceControlRepositoryVisibility)
                }
                aria-labelledby="publish-visibility-cards-label"
                disabled={publishRepositoryAction.isPending}
                className="grid grid-cols-2"
              >
                {[
                  {
                    value: "private" as const,
                    label: "Private",
                    description: "Only invited people",
                    Icon: LockIcon,
                  },
                  {
                    value: "public" as const,
                    label: "Public",
                    description: "Anyone on the web",
                    Icon: GlobeIcon,
                  },
                ].map((option) => {
                  const isSelected = publishVisibility === option.value;
                  return (
                    <RadioPrimitive.Root
                      key={option.value}
                      value={option.value}
                      className={cn(
                        "relative flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow]",
                        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                        isSelected
                          ? "border-primary bg-background shadow-sm ring-2 ring-inset ring-primary/35 dark:border-transparent dark:bg-primary/10 dark:shadow-none dark:ring-1 dark:ring-primary/30"
                          : "border-border bg-background hover:border-foreground/20 hover:bg-muted/50 dark:border-transparent dark:bg-foreground/[0.035] dark:hover:bg-hover",
                      )}
                    >
                      <option.Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium text-foreground">
                          {option.label}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {option.description}
                        </span>
                      </span>
                    </RadioPrimitive.Root>
                  );
                })}
              </RadioGroup>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setPublishAdvancedOpen((prev) => !prev)}
                aria-expanded={publishAdvancedOpen}
                className="flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 transition-transform",
                    publishAdvancedOpen ? "" : "-rotate-90",
                  )}
                />
                Advanced
              </button>
              {publishAdvancedOpen ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1.5" htmlFor="publish-remote-name">
                    <span className="text-xs font-medium text-foreground">Remote</span>
                    <Input
                      id="publish-remote-name"
                      value={publishRemoteName}
                      onChange={(event) => setPublishRemoteName(event.target.value)}
                      placeholder="origin"
                      disabled={publishRepositoryAction.isPending}
                    />
                  </label>
                  <div className="space-y-1.5">
                    <span
                      id="publish-protocol-label"
                      className="text-xs font-medium text-foreground"
                    >
                      Protocol
                    </span>
                    <ToggleGroup
                      value={[publishProtocol]}
                      onValueChange={(next) => {
                        const protocol = next[0];
                        if (protocol === "ssh" || protocol === "https") {
                          setPublishProtocol(protocol);
                        }
                      }}
                      aria-labelledby="publish-protocol-label"
                      disabled={publishRepositoryAction.isPending}
                    >
                      <Toggle value="ssh">SSH</Toggle>
                      <Toggle value="https">HTTPS</Toggle>
                    </ToggleGroup>
                  </div>
                </div>
              ) : null}
            </div>

            {publishRepositoryAction.isPending ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 rounded-md border border-input bg-muted/40 px-3 py-2 text-xs text-muted-foreground dark:border-transparent dark:bg-foreground/[0.035]"
              >
                <Spinner size="sm" aria-hidden />
                Publishing repository to {publishProviderLabel}...
              </div>
            ) : null}
            {publishError && !publishRepositoryAction.isPending ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                <p className="font-medium">Publish failed</p>
                <p className="mt-0.5 text-destructive/90">{publishError}</p>
              </div>
            ) : null}
          </div>

          <div className={cn("space-y-4", publishWizardStep !== 2 && "hidden")}>
            {publishResult ? (
              <>
                <div className="flex flex-col items-center gap-2 py-1 text-center">
                  <span className="grid size-8 place-items-center rounded-full bg-success/15 text-success">
                    <CheckIcon className="size-4" aria-hidden />
                  </span>
                  <h3 className="text-sm font-semibold text-foreground">
                    {publishResult.status === "pushed"
                      ? "Repository published"
                      : "Repository created"}
                  </h3>
                  <p className="max-w-xs text-pretty text-xs text-muted-foreground">
                    {publishResult.status === "pushed"
                      ? `${publishResult.branch} is now live on ${publishProviderLabel}.`
                      : `Remote "${publishResult.remoteName}" is set up. Make a commit and push it to share your code.`}
                  </p>
                </div>
                <div className="flex items-center gap-2 rounded-lg border border-input bg-muted/40 px-3 py-2 dark:border-transparent dark:bg-foreground/[0.035]">
                  <currentPublishProvider.Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                    {publishResult.repository.nameWithOwner}
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    void openLink(publishResult.repository.url).catch(() => undefined);
                  }}
                >
                  Open on {publishProviderLabel}
                </Button>
              </>
            ) : (
              <div className="rounded-md border border-input bg-background px-3 py-2 text-xs text-muted-foreground dark:border-transparent dark:bg-foreground/[0.035]">
                Publish result unavailable.
              </div>
            )}
          </div>
        </WizardPanel>

        <WizardFooter>
          {publishWizardStep === 2 ? (
            <Button onClick={() => handleOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={publishRepositoryAction.isPending}
                onClick={() => {
                  if (publishWizardStep === 0) {
                    handleOpenChange(false);
                    return;
                  }
                  setPublishWizardStep((step) => Math.max(0, step - 1));
                }}
              >
                {publishWizardStep === 0 ? "Cancel" : "Back"}
              </Button>
              {publishWizardStep < 1 ? (
                <Button
                  disabled={!hasReadyPublishProvider || !selectedPublishProviderReadiness.ready}
                  onClick={() => setPublishWizardStep((step) => Math.min(1, step + 1))}
                >
                  Next
                </Button>
              ) : (
                <Button disabled={!canSubmitPublishRepository} onClick={submitPublishRepository}>
                  {publishRepositoryAction.isPending ? (
                    <>
                      <Spinner size="sm" aria-hidden />
                      Publishing...
                    </>
                  ) : (
                    "Publish"
                  )}
                </Button>
              )}
            </>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}

function RepositoryActionRow({
  environmentId,
  repository,
  selected,
  onSelect,
}: {
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly repository: RepositoryChoice;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const statusQuery = useEnvironmentQuery(
    repository.error === undefined
      ? vcsEnvironment.status({
          environmentId,
          // The row shows the branch and change totals, both local reads.
          input: { cwd: repository.root, includeRemote: false },
        })
      : null,
  );
  const worktreesQuery = useEnvironmentQuery(
    repository.detached && repository.error === undefined
      ? vcsEnvironment.listWorktrees({ environmentId, input: { cwd: repository.root } })
      : null,
  );
  const headSha =
    worktreesQuery.data?.worktrees.find((worktree) => worktree.path === repository.root)?.headSha ??
    worktreesQuery.data?.worktrees.find((worktree) => worktree.isDetached)?.headSha ??
    null;
  const status = statusQuery.data;
  const branch = branchLabel(
    {
      branch: status?.refName ?? repository.branch,
      detached: repository.detached || status?.refName === null,
    },
    headSha,
  );
  const totals = resolveChangesTotals(status);
  return (
    <RepositorySelectionRow
      name={repository.name}
      branch={branch}
      insertions={totals?.insertions ?? 0}
      deletions={totals?.deletions ?? 0}
      selected={selected}
      {...(repository.error === undefined
        ? {}
        : { errorMessage: repositoryErrorMessage(repository) })}
      onSelect={onSelect}
    />
  );
}

export default function GitActionsControl({
  gitCwd: requestedGitCwd,
  activeThreadRef,
  draftId,
  showDelivery = true,
  showActions = true,
  showChanges = true,
  onOpenChanges,
  onComposerFocusRequest,
  between,
  commitButtonOnly = false,
}: GitActionsControlProps) {
  const t = useT();
  const { visible: paneVisible } = useLayoutPane();
  const updateThreadMetadata = useAtomCommand(
    threadEnvironment.updateMetadata,
    "thread branch metadata update",
  );
  const activeEnvironmentId = activeThreadRef?.environmentId ?? null;
  const canWriteSourceControl = useEnvironmentScope(
    activeEnvironmentId,
    AuthSourceControlWriteScope,
  );
  const canOperateThread = useEnvironmentScope(activeEnvironmentId, AuthOrchestrationOperateScope);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(activeEnvironmentId));
  const openInPreferredEditor = useOpenInPreferredEditor(
    activeEnvironmentId,
    serverConfig?.availableEditors ?? [],
  );
  const threadToastData = activeThreadRef ? { threadRef: activeThreadRef } : undefined;
  const activeServerThreadShell = useQuietThreadShell(activeThreadRef);
  const activeDraftThread = useComposerDraftStore((store) =>
    draftId
      ? store.getDraftSession(draftId)
      : activeThreadRef
        ? store.getDraftThreadByRef(activeThreadRef)
        : null,
  );
  const activeServerThreadProjection = useQuietThreadProjection(
    activeDraftThread !== null && activeServerThreadShell === null ? null : activeThreadRef,
  );
  const activeServerThread =
    activeServerThreadShell ?? activeServerThreadProjection?.projection.thread ?? null;
  const isLocalDraftThread = activeDraftThread !== null && activeServerThread === null;
  const canChangeThreadBranch = canWriteSourceControl && (isLocalDraftThread || canOperateThread);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const activeRepositoryKey = useActiveRepositoryStore((state) =>
    selectActiveRepositoryKey(state, activeThreadRef),
  );
  const repositoryProjectId = activeServerThread?.projectId ?? activeDraftThread?.projectId ?? null;
  const threadWorktreePath =
    activeServerThread?.worktreePath ?? activeDraftThread?.worktreePath ?? null;
  const threadRepositories = useThreadRepositories(
    activeThreadRef && repositoryProjectId
      ? {
          environmentId: activeThreadRef.environmentId,
          projectId: repositoryProjectId,
          worktreePath: threadWorktreePath,
        }
      : null,
  );
  const repositories = threadRepositories.repositories;
  const multiRepository = isMultiRepository(repositories);
  const selectedRepository = multiRepository
    ? resolveGitActionsRepository(repositories, activeRepositoryKey)
    : null;
  const gitCwd = commitButtonOnly ? requestedGitCwd : (selectedRepository?.root ?? requestedGitCwd);
  const successScopeKey = `${activeEnvironmentId ?? ""}\u0000${gitCwd ?? ""}`;
  const [isCommitDialogOpen, setIsCommitDialogOpen] = useState(false);
  const [isAmendDialog, setIsAmendDialog] = useState(false);
  const [dialogCommitMessage, setDialogCommitMessage] = useState("");
  const [excludedFiles, setExcludedFiles] = useState<ReadonlySet<string>>(new Set());
  const [isEditingFiles, setIsEditingFiles] = useState(false);
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [isGitToolsOpen, setIsGitToolsOpen] = useState(false);
  const [inlineSuccess, setInlineSuccess] = useState<InlineGitActionSuccess | null>(null);
  const [pendingDefaultBranchAction, setPendingDefaultBranchAction] =
    useState<PendingDefaultBranchAction | null>(null);
  const sourceControlScope = { environmentId: activeEnvironmentId, cwd: gitCwd };
  const vcsActionState = useAtomValue(vcsActionManager.stateAtom(sourceControlScope));
  const inlineSuccessExpired = useDeadlinePassed(inlineSuccess?.expiresAtMs ?? null);
  const visibleInlineSuccess =
    inlineSuccess?.scopeKey === successScopeKey && !inlineSuccessExpired ? inlineSuccess : null;

  const persistThreadBranchSync = (branch: string | null, manualSelection = false) => {
    if (!activeThreadRef) {
      return;
    }

    if (activeServerThread) {
      if (
        !readEnvironmentScope(activeThreadRef.environmentId, AuthOrchestrationOperateScope) ||
        activeServerThread.branch === branch
      ) {
        return;
      }

      void updateThreadMetadata({
        environmentId: activeThreadRef.environmentId,
        input: {
          threadId: activeThreadRef.threadId,
          ...resolveThreadBranchMetadataPatch(branch, activeServerThread.branch),
        },
      });

      return;
    }

    if (!activeDraftThread || activeDraftThread.branch === branch) {
      return;
    }

    setDraftThreadContext(draftId ?? activeThreadRef, {
      branch,
      worktreePath: activeDraftThread.worktreePath,
      environmentSelection: manualSelection
        ? "manual"
        : (activeDraftThread.environmentSelection ??
          (activeDraftThread.branch ? "manual" : "auto")),
    });
  };
  const persistLiveThreadBranch = useEffectEvent((branch: string | null) => {
    persistThreadBranchSync(branch);
  });

  const syncThreadBranchAfterGitAction = (result: GitRunStackedActionResult) => {
    // A multi-repository thread's branch belongs to its first repository; another repository's
    // action must not rewrite it.
    if (multiRepository && selectedRepository?.key !== repositories[0]?.key) return;
    const branchUpdate = resolveThreadBranchUpdate(result);
    if (!branchUpdate) {
      return;
    }

    persistThreadBranchSync(branchUpdate.branch, true);
  };

  const liveGitStatusQuery = useEnvironmentQuery(
    activeEnvironmentId !== null && gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: activeEnvironmentId,
          // A pane nobody is looking at reads local status only; showing it restores the
          // remote subscription.
          input: { cwd: gitCwd, includeRemote: paneVisible },
        })
      : null,
  );
  const refreshVcsStatus = useAtomCommand(vcsEnvironment.refreshStatus, {
    reportFailure: false,
  });
  // Resubscribing remote is served the cached remote part; re-read it on show so
  // ahead/behind, upstream and the push/pull enabled state are never stale.
  useVcsStatusRefreshOnPaneVisible(paneVisible, activeEnvironmentId, gitCwd);
  const gitStatus = useRetainedValue(
    activeEnvironmentId !== null && gitCwd !== null ? `${activeEnvironmentId}:${gitCwd}` : null,
    liveGitStatusQuery.data,
  );
  const gitStatusError = liveGitStatusQuery.error;
  const sourceControlPresentation = getSourceControlPresentation(gitStatus?.sourceControlProvider);
  const changeRequestTerminology = sourceControlPresentation.terminology;
  const SourceControlIcon = sourceControlPresentation.Icon;
  const isRepo = gitStatus?.isRepo ?? true;
  const hasPrimaryRemote = gitStatus?.hasPrimaryRemote ?? false;
  const gitStatusForActions = gitStatus;
  const changesTotals = resolveChangesTotals(gitStatusForActions);

  const allFiles = gitStatusForActions?.workingTree.files ?? [];
  // Changed-file paths are repository-relative, so they must resolve against
  // the worktree root from the same status snapshot, not the project cwd.
  const workingTreeRoot = gitStatusForActions?.workingTree.rootPath ?? null;
  const selectedFiles = allFiles.filter((f) => !excludedFiles.has(f.path));
  const allSelected = excludedFiles.size === 0;
  const noneSelected = selectedFiles.length === 0;

  const linkedStatus = useLinkedThreadPullRequest(
    activeEnvironmentId,
    activeServerThreadShell?.linkedPullRequest,
    true,
    activeServerThreadShell?.pullRequests,
    activeServerThreadShell?.branchPullRequest,
  );
  const supportsMultiplePullRequests = useSupportsMultiplePullRequests(activeEnvironmentId);
  const pullRequestLinks = activeServerThreadShell?.pullRequests ?? [];
  const currentPullRequestLink = supportsMultiplePullRequests
    ? resolveThreadCurrentPullRequestLink(pullRequestLinks)
    : null;
  const threadBranch = activeServerThread?.branch ?? activeDraftThread?.branch ?? null;
  const branchPullRequest =
    threadBranch === null || gitStatus?.refName === threadBranch ? (gitStatus?.pr ?? null) : null;
  const displayedPr =
    linkedStatus?.pr ?? (currentPullRequestLink === null ? branchPullRequest : null);
  const prNumber = currentPullRequestLink?.number ?? displayedPr?.number;
  const prUrl = currentPullRequestLink?.url ?? displayedPr?.url;
  const project = useProject(
    activeEnvironmentId !== null && repositoryProjectId !== null
      ? scopeProjectRef(activeEnvironmentId, repositoryProjectId)
      : null,
  );
  // A branch pull request can come from any of the project's repositories, so its URL, not the
  // project, names the repository that actions run against.
  const prReference =
    currentPullRequestLink ??
    (prUrl === undefined
      ? null
      : (sourceControlClients.parseChangeRequestUrl(prUrl)?.link ?? null));
  const openPrLink = useOpenPrLink(activeThreadRef ?? undefined);
  const stopWatching = useStopWatching(activeThreadRef);

  const initAction = useVcsInitAction(sourceControlScope);
  const runImmediateGitAction = useGitStackedAction(sourceControlScope);
  const pullAction = useVcsPullAction(sourceControlScope);
  const amendCommitAction = useAtomCommand(vcsEnvironment.amendCommit, { reportFailure: false });
  const fetchAction = useAtomCommand(vcsEnvironment.fetch, { reportFailure: false });
  const isGitActionRunning = useSourceControlActionRunning(
    sourceControlScope,
    RUNNING_SOURCE_CONTROL_ACTIONS,
  );
  const isSelectingWorktreeBase =
    !activeServerThread &&
    activeDraftThread?.envMode === "worktree" &&
    activeDraftThread.worktreePath === null;

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- persists the draft thread branch when the live git status subscription reports a different branch
  useEffect(() => {
    if (isGitActionRunning || isSelectingWorktreeBase || activeServerThread) {
      return;
    }

    const branchUpdate = resolveLiveThreadBranchUpdate({
      threadBranch: activeDraftThread?.branch ?? null,
      gitStatus: gitStatusForActions,
    });
    if (!branchUpdate) {
      return;
    }

    persistLiveThreadBranch(branchUpdate.branch);
  }, [
    activeServerThread,
    activeDraftThread?.branch,
    gitStatusForActions,
    isGitActionRunning,
    isSelectingWorktreeBase,
  ]);

  const isDefaultRef = gitStatusForActions?.isDefaultRef ?? false;

  const gitActionMenuItems = buildMenuItems(
    gitStatusForActions,
    isGitActionRunning,
    hasPrimaryRemote,
  );
  const quickAction = resolveQuickAction(
    gitStatusForActions,
    isGitActionRunning,
    isDefaultRef,
    hasPrimaryRemote,
  );
  const repositoryUnavailableReason = selectedRepository?.error
    ? repositoryErrorMessage(selectedRepository)
    : null;
  const quickActionDisabledReason =
    repositoryUnavailableReason ??
    (!canWriteSourceControl
      ? "This connection cannot change source control."
      : quickAction.disabled
        ? (quickAction.hint ?? "This action is currently unavailable.")
        : null);
  const repositoryActionLabel =
    multiRepository && selectedRepository
      ? `${t(quickAction.label)} · ${selectedRepository.name}`
      : t(quickAction.label);
  const gitActionProgress = resolveGitActionProgressPresentation(vcsActionState);
  // A fresh draft or a thread with no turns hides delivery and changes until there is work.
  const quietEmptyDraft =
    (draftId !== undefined || activeServerThreadShell?.latestRun === null) &&
    gitActionProgress === null &&
    !gitStatusError &&
    quickAction.disabled &&
    !changesTotals?.insertions &&
    !changesTotals?.deletions;
  const pendingDefaultBranchActionCopy = pendingDefaultBranchAction
    ? resolveDefaultBranchActionDialogCopy({
        action: pendingDefaultBranchAction.action,
        branchName: pendingDefaultBranchAction.branchName,
        includesCommit: pendingDefaultBranchAction.includesCommit,
        terminology: changeRequestTerminology,
      })
    : null;
  // Keep enabled until live status loads; the server rejects stale requests.
  const featureBranchUnavailableReason = pendingDefaultBranchAction
    ? resolveFeatureBranchUnavailableReason({
        branchName: pendingDefaultBranchAction.branchName,
        hasWorkingTreeChanges: gitStatus?.hasWorkingTreeChanges ?? true,
      })
    : null;

  useAtomMount(
    vcsStatusRevalidation(
      // Returning to the window revalidates only checkouts a pane is showing; a kept chat off
      // screen would otherwise refetch on every focus.
      paneVisible && activeEnvironmentId !== null && gitCwd !== null
        ? { environmentId: activeEnvironmentId, cwd: gitCwd }
        : null,
    ),
  );

  async function runGitActionWithToast({
    action,
    commitMessage,
    onConfirmed,
    skipDefaultBranchPrompt = false,
    statusOverride,
    featureBranch = false,
    filePaths,
  }: RunGitActionWithToastInput) {
    if (
      activeEnvironmentId === null ||
      !readEnvironmentScope(activeEnvironmentId, AuthSourceControlWriteScope) ||
      (featureBranch &&
        !isLocalDraftThread &&
        !readEnvironmentScope(activeEnvironmentId, AuthOrchestrationOperateScope))
    )
      return;
    const actionStatus = statusOverride ?? gitStatusForActions;
    const actionBranch = actionStatus?.refName ?? null;
    const actionIsDefaultBranch = featureBranch ? false : isDefaultRef;
    const actionCanCommit =
      action === "commit" || action === "commit_push" || action === "commit_push_pr";
    const includesCommit =
      actionCanCommit &&
      (action === "commit" || !!actionStatus?.hasWorkingTreeChanges || featureBranch);
    if (
      !skipDefaultBranchPrompt &&
      requiresDefaultBranchConfirmation(action, actionIsDefaultBranch) &&
      actionBranch
    ) {
      if (
        action !== "push" &&
        action !== "create_pr" &&
        action !== "commit_push" &&
        action !== "commit_push_pr"
      ) {
        return;
      }
      setPendingDefaultBranchAction({
        action,
        branchName: actionBranch,
        includesCommit,
        ...(commitMessage ? { commitMessage } : {}),
        ...(onConfirmed ? { onConfirmed } : {}),
        ...(filePaths ? { filePaths } : {}),
      });
      return;
    }
    onConfirmed?.();
    setInlineSuccess(null);

    const scopedToastData = threadToastData ? { ...threadToastData } : undefined;
    const actionId = randomUUID();

    const result = await runImmediateGitAction.run({
      actionId,
      action,
      ...(commitMessage ? { commitMessage } : {}),
      ...(featureBranch ? { featureBranch } : {}),
      ...(filePaths ? { filePaths } : {}),
      ...(activeServerThread ? { threadId: activeServerThread.id } : {}),
      ...(activeDraftThread ? { projectId: activeDraftThread.projectId } : {}),
    });

    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) {
        return;
      }

      const error = squashAtomCommandFailure(result);
      const errorToastTiming = resolveGitActionResultToastTiming("error");
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Action failed",
          description: error instanceof Error ? error.message : "An error occurred.",
          timeout: errorToastTiming.timeout,
          ...(scopedToastData !== undefined ? { data: scopedToastData } : {}),
        }),
      );
      return;
    }

    const actionResult = result.value;
    syncThreadBranchAfterGitAction(actionResult);
    const createdPullRequest = actionResult.pr.status === "created";
    setInlineSuccess({
      title: createdPullRequest
        ? `Created ${changeRequestTerminology.shortLabel}`
        : actionResult.toast.title,
      description: createdPullRequest ? null : (actionResult.toast.description ?? null),
      scopeKey: successScopeKey,
      expiresAtMs: inlineSuccessExpiresAt(),
    });
  }

  const continuePendingDefaultBranchAction = (featureBranch: boolean) => {
    if (!pendingDefaultBranchAction || !canWriteSourceControl) return;
    if (featureBranch && (!canChangeThreadBranch || featureBranchUnavailableReason !== null))
      return;
    const { action, commitMessage, onConfirmed, filePaths } = pendingDefaultBranchAction;
    setPendingDefaultBranchAction(null);
    void runGitActionWithToast({
      action,
      ...(commitMessage ? { commitMessage } : {}),
      ...(onConfirmed ? { onConfirmed } : {}),
      ...(filePaths ? { filePaths } : {}),
      featureBranch,
      skipDefaultBranchPrompt: true,
    });
  };

  const closeCommitDialog = () => {
    setIsCommitDialogOpen(false);
    setIsAmendDialog(false);
    setDialogCommitMessage("");
    setExcludedFiles(new Set());
    setIsEditingFiles(false);
  };
  const runAmendAction = () => {
    if (!isCommitDialogOpen || activeEnvironmentId === null || gitCwd === null) return;
    const commitMessage = dialogCommitMessage.trim();
    if (commitMessage.length === 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Write a message to amend",
          description: "Amending rewrites the last commit, so it needs a message.",
          ...(threadToastData !== undefined ? { data: threadToastData } : {}),
        }),
      );
      return;
    }
    closeCommitDialog();
    void (async () => {
      setInlineSuccess(null);
      const result = await amendCommitAction({
        environmentId: activeEnvironmentId,
        input: { cwd: gitCwd, message: commitMessage },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Amend failed",
            description: error instanceof Error ? error.message : "An error occurred.",
            ...(threadToastData !== undefined ? { data: threadToastData } : {}),
          }),
        );
        return;
      }
      setInlineSuccess({
        title: "Amended",
        description: `Rewrote ${result.value.commitSha.slice(0, 7)}.`,
        scopeKey: successScopeKey,
        expiresAtMs: inlineSuccessExpiresAt(),
      });
    })();
  };
  const runFetch = () => {
    if (activeEnvironmentId === null || gitCwd === null) return;
    void (async () => {
      setInlineSuccess(null);
      const result = await fetchAction({
        environmentId: activeEnvironmentId,
        input: { cwd: gitCwd },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Fetch failed",
            description: error instanceof Error ? error.message : "An error occurred.",
            ...(threadToastData !== undefined ? { data: threadToastData } : {}),
          }),
        );
        return;
      }
      setInlineSuccess({
        title: "Fetched",
        description: `${result.value.remoteName}: ${result.value.summary}`,
        scopeKey: successScopeKey,
        expiresAtMs: inlineSuccessExpiresAt(),
      });
    })();
  };
  const runDialogActionOnNewBranch = () => {
    if (!isCommitDialogOpen) return;
    const commitMessage = dialogCommitMessage.trim();

    setIsCommitDialogOpen(false);
    setDialogCommitMessage("");
    setExcludedFiles(new Set());
    setIsEditingFiles(false);

    void runGitActionWithToast({
      action: "commit",
      ...(commitMessage ? { commitMessage } : {}),
      ...(!allSelected ? { filePaths: selectedFiles.map((f) => f.path) } : {}),
      featureBranch: true,
      skipDefaultBranchPrompt: true,
    });
  };

  const runQuickAction = () => {
    if (quickAction.kind === "open_publish") {
      setIsPublishDialogOpen(true);
      return;
    }
    if (quickAction.kind === "run_pull") {
      void (async () => {
        setInlineSuccess(null);
        const result = await pullAction.run();
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) {
            return;
          }
          const error = squashAtomCommandFailure(result);
          const errorToastTiming = resolveGitActionResultToastTiming("error");
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Pull failed",
              description: error instanceof Error ? error.message : "An error occurred.",
              timeout: errorToastTiming.timeout,
              ...(threadToastData !== undefined ? { data: threadToastData } : {}),
            }),
          );
          return;
        }

        const pullResult = result.value;
        const title = pullResult.status === "pulled" ? "Pulled" : "Already up to date";
        const description =
          pullResult.status === "pulled"
            ? `Updated ${pullResult.refName} from ${pullResult.upstreamRef ?? "upstream"}`
            : `${pullResult.refName} is already synchronized.`;
        setInlineSuccess({
          title,
          description,
          scopeKey: successScopeKey,
          expiresAtMs: inlineSuccessExpiresAt(),
        });
      })();
      return;
    }
    if (quickAction.kind === "show_hint") {
      toastManager.add({
        type: "info",
        title: quickAction.label,
        description: quickAction.hint,
        data: threadToastData,
      });
      return;
    }
    if (quickAction.action) {
      void runGitActionWithToast({ action: quickAction.action });
    }
  };

  const openCommitDialog = () => {
    setExcludedFiles(new Set());
    setIsEditingFiles(false);
    setIsAmendDialog(false);
    setIsCommitDialogOpen(true);
  };

  const openDialogForMenuItem = (item: GitActionMenuItem) => {
    if (item.disabled) return;
    if (item.dialogAction === "push") {
      void runGitActionWithToast({ action: "push" });
      return;
    }
    if (item.dialogAction === "create_pr") {
      void runGitActionWithToast({ action: "create_pr" });
      return;
    }
    openCommitDialog();
  };

  const runDialogAction = () => {
    if (!isCommitDialogOpen) return;
    const commitMessage = dialogCommitMessage.trim();
    setIsCommitDialogOpen(false);
    setDialogCommitMessage("");
    setExcludedFiles(new Set());
    setIsEditingFiles(false);
    void runGitActionWithToast({
      action: "commit",
      ...(commitMessage ? { commitMessage } : {}),
      ...(!allSelected ? { filePaths: selectedFiles.map((f) => f.path) } : {}),
    });
  };

  const openChangedFileInEditor = (filePath: string) => {
    if (workingTreeRoot === null) {
      toastManager.add({
        type: "error",
        title: "Editor opening is unavailable.",
        data: threadToastData,
      });
      return;
    }
    const target = resolvePathLinkTarget(filePath, workingTreeRoot);
    void (async () => {
      const result = await openInPreferredEditor(target);
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to open file",
          description: error instanceof Error ? error.message : "An error occurred.",
          ...(threadToastData !== undefined ? { data: threadToastData } : {}),
        }),
      );
    })();
  };

  const canPublishRepository =
    canWriteSourceControl && isRepo && gitStatusForActions !== null && !hasPrimaryRemote;

  const initializeGit = () => {
    void (async () => {
      const result = await initAction.run();
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Git initialization failed",
          description: error instanceof Error ? error.message : "An error occurred.",
          ...(threadToastData !== undefined ? { data: threadToastData } : {}),
        }),
      );
    })();
  };
  const gitItems = (
    <>
      {gitActionMenuItems.map((item) => {
        const disabledReason = getMenuActionDisabledReason({
          item,
          gitStatus: gitStatusForActions,
          isBusy: isGitActionRunning,
          hasPrimaryRemote,
        });
        if (item.disabled && disabledReason) {
          return (
            <Popover key={`${item.id}-${item.label}`}>
              <PopoverTrigger
                openOnHover
                nativeButton={false}
                render={<span className="block w-full cursor-not-allowed" />}
              >
                <MenuItem className="w-full" disabled>
                  <GitActionItemIcon icon={item.icon} SourceControlIcon={SourceControlIcon} />
                  <MenuItemLabel>{item.label}</MenuItemLabel>
                </MenuItem>
              </PopoverTrigger>
              <PopoverPopup tooltipStyle side="left" align="center">
                {disabledReason}
              </PopoverPopup>
            </Popover>
          );
        }

        return (
          <MenuItem
            key={`${item.id}-${item.label}`}
            disabled={!canWriteSourceControl || item.disabled}
            onClick={() => {
              openDialogForMenuItem(item);
            }}
          >
            <GitActionItemIcon icon={item.icon} SourceControlIcon={SourceControlIcon} />
            <MenuItemLabel>{item.label}</MenuItemLabel>
          </MenuItem>
        );
      })}
      {isRepo ? (
        <MenuItem
          disabled={!canWriteSourceControl || isGitActionRunning || gitStatusForActions === null}
          onClick={() => {
            setExcludedFiles(new Set());
            setIsEditingFiles(false);
            setDialogCommitMessage("");
            setIsAmendDialog(true);
            setIsCommitDialogOpen(true);
          }}
        >
          <GitCommitIcon />
          <MenuItemLabel>Amend last commit…</MenuItemLabel>
        </MenuItem>
      ) : null}
      <MenuItem
        disabled={!canWriteSourceControl || isGitActionRunning || !hasPrimaryRemote}
        onClick={runFetch}
      >
        <CloudDownloadIcon />
        <MenuItemLabel>Fetch</MenuItemLabel>
      </MenuItem>
      <MenuItem
        disabled={!canWriteSourceControl || isGitActionRunning}
        onClick={() => setIsGitToolsOpen(true)}
      >
        <GitBranchIcon />
        <MenuItemLabel>Branches and worktrees…</MenuItemLabel>
      </MenuItem>
      {canPublishRepository ? (
        <MenuItem
          disabled={isGitActionRunning}
          onClick={() => {
            setIsPublishDialogOpen(true);
          }}
        >
          <CloudUploadIcon />
          <MenuItemLabel>Publish repository…</MenuItemLabel>
        </MenuItem>
      ) : null}
      {gitStatusForActions?.refName === null && (
        <GitMenuNote>
          Detached HEAD: create and check out a branch to enable push and{" "}
          {changeRequestTerminology.singular} actions.
        </GitMenuNote>
      )}
      {gitStatusForActions &&
        gitStatusForActions.refName !== null &&
        !gitStatusForActions.hasWorkingTreeChanges &&
        gitStatusForActions.behindCount > 0 &&
        gitStatusForActions.aheadCount === 0 && (
          <GitMenuNote>Behind upstream. Pull/rebase first.</GitMenuNote>
        )}
      {gitStatusError && <GitMenuNote error>{gitStatusError}</GitMenuNote>}
    </>
  );

  if (!gitCwd) return <>{between}</>;

  const filesChanged = allFiles.length;
  const hasLocalChanges = gitStatusForActions?.hasWorkingTreeChanges ?? false;
  // A clean checkout with nothing to do offers no button, only the menu.
  const idle = quickAction.kind === "show_hint" && !hasLocalChanges && !isGitActionRunning;
  const git: DeliveryGit = {
    activity: !showActions ? null : gitActionProgress ? (
      <div className={DELIVERY_ACTIVITY_CLS}>
        <GitActionProgressButtonContent progress={gitActionProgress} />
        <GitActionElapsedTime
          startedAtMs={gitActionProgress.startedAtMs}
          className={DELIVERY_ELAPSED_CLS}
        />
      </div>
    ) : visibleInlineSuccess ? (
      <div className={DELIVERY_ACTIVITY_CLS}>
        <GitActionSuccessButtonContent success={visibleInlineSuccess} />
      </div>
    ) : null,
    action:
      !showActions || idle
        ? null
        : {
            label: repositoryActionLabel,
            actionable:
              quickActionDisabledReason === null &&
              quickAction.kind !== "show_hint" &&
              !isGitActionRunning,
            unsaved: hasLocalChanges || (gitStatusForActions?.aheadCount ?? 0) > 0,
            disabled: isGitActionRunning,
            disabledReason: quickActionDisabledReason,
            run: runQuickAction,
          },
    menu: showActions && isRepo ? gitItems : null,
    menuDisabled: isGitActionRunning,
    onMenuOpen: () => requestVcsStatusRefresh(refreshVcsStatus, activeEnvironmentId, gitCwd),
  };

  const provider = sourceControlPresentation.providerName;
  const branch = gitStatusForActions?.refName ?? null;
  const plural = (count: number, one: string, many: string) =>
    t(count === 1 ? one : many, { count, branch: branch ?? "" });
  const delivery = !isRepo ? (
    <ThreadDetailsDeliveryFrame
      glyph={<GitBranchIcon aria-hidden className={DELIVERY_GLYPH_CLS} />}
      title={
        showDelivery ? (
          <span className={DELIVERY_TITLE_CLS}>{t("Not a git repository")}</span>
        ) : null
      }
      line={t("Initialize Git to track changes here.")}
      git={{ ...git, menu: null }}
      primary={
        showActions
          ? {
              label: initAction.isPending ? t("Initializing…") : t("Initialize Git"),
              disabled: !canWriteSourceControl || initAction.isPending,
              onClick: initializeGit,
            }
          : null
      }
    />
  ) : quietEmptyDraft ? null : gitStatusForActions === null ? (
    showDelivery ? (
      <div className="flex flex-col gap-2.5 px-2 py-0.5" aria-busy={!gitStatusError}>
        {gitStatusError ? (
          <p className={DELIVERY_ERROR_CLS}>{gitStatusError}</p>
        ) : (
          <div className="flex min-h-10 flex-col justify-center gap-2" aria-label={t("Loading")}>
            <span className={DELIVERY_SKELETON_TITLE_CLS} />
            <span className={DELIVERY_SKELETON_LINE_CLS} />
          </div>
        )}
        <span className={DELIVERY_SKELETON_BUTTON_CLS} />
      </div>
    ) : null
  ) : showDelivery &&
    activeThreadRef !== null &&
    activeEnvironmentId !== null &&
    prNumber !== undefined &&
    prUrl !== undefined ? (
    <ThreadDetailsPrDelivery
      key={prUrl}
      environmentId={activeEnvironmentId}
      threadRef={activeThreadRef}
      {...(draftId ? { draftId } : {})}
      shell={activeServerThreadShell}
      pr={displayedPr}
      number={prNumber}
      url={prUrl}
      reference={prReference}
      provider={linkedStatus?.sourceControlProvider ?? gitStatusForActions.sourceControlProvider}
      project={project}
      git={git}
      showActions={showActions}
      onOpen={openPrLink}
      onActed={() => requestVcsStatusRefresh(refreshVcsStatus, activeEnvironmentId, gitCwd)}
      onStopWatching={stopWatching(currentPullRequestLink)}
      onComposerFocusRequest={onComposerFocusRequest}
    />
  ) : (
    <ThreadDetailsNoPrDelivery
      showFacts={showDelivery}
      title={hasPrimaryRemote ? t("Nothing on {provider} yet", { provider }) : t("No remote yet")}
      line={
        !hasPrimaryRemote
          ? t("Publish the repository to open a pull request.")
          : branch === null
            ? t("Detached HEAD")
            : hasLocalChanges
              ? plural(
                  filesChanged,
                  "{count} file changed on {branch}",
                  "{count} files changed on {branch}",
                )
              : gitStatusForActions.behindCount > 0
                ? plural(
                    gitStatusForActions.behindCount,
                    "{count} commit behind on {branch}",
                    "{count} commits behind on {branch}",
                  )
                : gitStatusForActions.aheadCount > 0
                  ? plural(
                      gitStatusForActions.aheadCount,
                      "{count} commit to push on {branch}",
                      "{count} commits to push on {branch}",
                    )
                  : t("No changes on {branch}", { branch })
      }
      git={git}
    />
  );

  const merged = displayedPr?.state === "merged";
  const tree = gitStatusForActions?.workingTree;
  const against = gitStatusForActions?.branchChanges;

  const commitDialog = (
    <Dialog
      open={isCommitDialogOpen}
      onOpenChange={(open) => {
        if (!open) closeCommitDialog();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {isAmendDialog ? t("Amend last commit") : t(COMMIT_DIALOG_TITLE)}
          </DialogTitle>
          <DialogDescription>
            {isAmendDialog
              ? t(
                  "Amending rewrites the most recent commit. It is refused once that commit is on the branch's remote.",
                )
              : t(COMMIT_DIALOG_DESCRIPTION)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3 rounded-xl bg-muted/40 p-3 text-sm ring-1 ring-foreground/5 dark:bg-foreground/[0.035] dark:ring-foreground/5">
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
              <span className="text-muted-foreground">{t("Branch")}</span>
              <span className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {gitStatusForActions?.refName ?? "(detached HEAD)"}
                </span>
                {isDefaultRef && (
                  <span className="text-right text-warning">{t("Default branch")}</span>
                )}
              </span>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {isEditingFiles && allFiles.length > 0 && (
                    <Checkbox
                      checked={allSelected}
                      indeterminate={!allSelected && !noneSelected}
                      onCheckedChange={() => {
                        setExcludedFiles(
                          allSelected ? new Set(allFiles.map((f) => f.path)) : new Set(),
                        );
                      }}
                    />
                  )}
                  <span className="text-muted-foreground">Files</span>
                  {!allSelected && !isEditingFiles && (
                    <span className="text-muted-foreground">
                      ({selectedFiles.length} of {allFiles.length})
                    </span>
                  )}
                </div>
                {allFiles.length > 0 && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setIsEditingFiles((prev) => !prev)}
                  >
                    {isEditingFiles ? "Done" : "Edit"}
                  </Button>
                )}
              </div>
              {!gitStatusForActions || allFiles.length === 0 ? (
                <p className="font-medium">none</p>
              ) : (
                <div className="space-y-2">
                  <div className="h-44 rounded-lg bg-card ring-1 ring-foreground/5 dark:bg-white/[0.025] dark:ring-foreground/5">
                    <ScrollArea>
                      <div className="space-y-1 p-1">
                        {allFiles.map((file) => {
                          const isExcluded = excludedFiles.has(file.path);
                          return (
                            <div
                              key={file.path}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1 font-mono hover:bg-hover/50"
                            >
                              {isEditingFiles && (
                                <Checkbox
                                  checked={!excludedFiles.has(file.path)}
                                  onCheckedChange={() => {
                                    setExcludedFiles((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(file.path)) {
                                        next.delete(file.path);
                                      } else {
                                        next.add(file.path);
                                      }
                                      return next;
                                    });
                                  }}
                                />
                              )}
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left enabled:cursor-pointer"
                                disabled={!canOperateThread || workingTreeRoot === null}
                                aria-label={`Open ${file.path} in editor`}
                                onClick={() => openChangedFileInEditor(file.path)}
                              >
                                <StartTruncatedPath
                                  path={file.path}
                                  className={`flex-1${isExcluded ? " text-muted-foreground" : ""}`}
                                />
                                <span className="shrink-0">
                                  {isExcluded ? (
                                    <span className="text-muted-foreground">Excluded</span>
                                  ) : (
                                    <>
                                      <span className="text-diff-addition">
                                        +{formatDiffCount(file.insertions)}
                                      </span>
                                      <span className="text-muted-foreground"> / </span>
                                      <span className="text-diff-deletion">
                                        -{formatDiffCount(file.deletions)}
                                      </span>
                                    </>
                                  )}
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </ScrollArea>
                  </div>
                  <div className="flex justify-end font-mono">
                    <span className="text-diff-addition">
                      +{formatDiffCount(selectedFiles.reduce((sum, f) => sum + f.insertions, 0))}
                    </span>
                    <span className="text-muted-foreground"> / </span>
                    <span className="text-diff-deletion">
                      -{formatDiffCount(selectedFiles.reduce((sum, f) => sum + f.deletions, 0))}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">
              {isAmendDialog ? "Commit message" : "Commit message (optional)"}
            </p>
            <Textarea
              value={dialogCommitMessage}
              onChange={(event) => setDialogCommitMessage(event.target.value)}
              placeholder={
                isAmendDialog ? "Describe the amended commit" : "Leave empty to auto-generate"
              }
              size="sm"
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={closeCommitDialog}>
            Cancel
          </Button>
          {isAmendDialog ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={!canChangeThreadBranch || noneSelected}
              onClick={runDialogActionOnNewBranch}
            >
              Commit on new branch
            </Button>
          )}
          <Button
            size="sm"
            disabled={
              !canWriteSourceControl ||
              (isAmendDialog ? dialogCommitMessage.trim().length === 0 : noneSelected)
            }
            onClick={isAmendDialog ? runAmendAction : runDialogAction}
          >
            {isAmendDialog ? "Amend" : "Commit"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  const defaultBranchDialog = (
    <Dialog
      open={pendingDefaultBranchAction !== null}
      onOpenChange={(open) => {
        if (!open) setPendingDefaultBranchAction(null);
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {pendingDefaultBranchActionCopy?.title ?? "Run action on default branch?"}
          </DialogTitle>
          <DialogDescription>{pendingDefaultBranchActionCopy?.description}</DialogDescription>
          {featureBranchUnavailableReason && (
            <p className="text-xs text-muted-foreground">{featureBranchUnavailableReason}</p>
          )}
        </DialogHeader>
        <DialogFooter className="sm:flex-wrap sm:items-center">
          <Button
            className="w-full sm:mr-auto sm:w-auto"
            variant="outline"
            size="sm"
            onClick={() => setPendingDefaultBranchAction(null)}
          >
            Abort
          </Button>
          <Button
            className="w-full max-w-full sm:w-auto"
            variant="outline"
            size="sm-multiline"
            onClick={() => continuePendingDefaultBranchAction(false)}
            disabled={!canWriteSourceControl}
          >
            {pendingDefaultBranchActionCopy?.continueLabel ?? "Continue"}
          </Button>
          <Button
            className="w-full max-w-full sm:w-auto"
            size="sm-multiline"
            onClick={() => continuePendingDefaultBranchAction(true)}
            disabled={!canChangeThreadBranch || featureBranchUnavailableReason !== null}
          >
            Check out feature branch & continue
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  if (commitButtonOnly) {
    return (
      <>
        {hasLocalChanges && isRepo ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canWriteSourceControl || isGitActionRunning}
            onClick={openCommitDialog}
          >
            {t("Commit")}
          </Button>
        ) : null}
        {commitDialog}
        {defaultBranchDialog}
      </>
    );
  }

  return (
    <>
      <ThreadDetailsGroup>
        {multiRepository && activeThreadRef && activeEnvironmentId !== null ? (
          <div role="group" aria-label="Repositories" className="flex flex-col gap-px pb-1">
            {repositories.map((repository) => (
              <RepositoryActionRow
                key={repository.key}
                environmentId={activeEnvironmentId}
                repository={repository}
                selected={selectedRepository?.key === repository.key}
                onSelect={() => {
                  useActiveRepositoryStore
                    .getState()
                    .setActiveRepository(activeThreadRef, repository.key);
                }}
              />
            ))}
          </div>
        ) : null}
        {delivery}
        {showDelivery && activeThreadRef !== null ? (
          <>
            <ThreadDetailsPrRows
              threadRef={activeThreadRef}
              links={supportsMultiplePullRequests ? pullRequestLinks : []}
              currentLink={currentPullRequestLink}
              onOpenLink={openPrLink}
              onActed={() => requestVcsStatusRefresh(refreshVcsStatus, activeEnvironmentId, gitCwd)}
            />
            <ThreadDetailsIssueRows
              links={activeServerThreadShell?.issues ?? []}
              onOpenLink={(event, link) => {
                event.stopPropagation();
                useRightPanelStore.getState().openIssue(activeThreadRef, {
                  projectId: link.projectId,
                  tracker: link.tracker,
                  host: link.host,
                  scope: link.scope,
                  key: link.key,
                  url: link.url,
                });
              }}
            />
          </>
        ) : null}
      </ThreadDetailsGroup>
      {between}
      <ThreadDetailsGroup>
        {showChanges && isRepo && !quietEmptyDraft && !merged ? (
          <>
            {hasLocalChanges && tree ? (
              <ThreadDetailsRowButton disabled={!onOpenChanges} onClick={onOpenChanges}>
                <ThreadDetailsRowContent
                  icon={<FileDiffIcon aria-hidden />}
                  label={t("Not committed")}
                  right={
                    <ThreadDetailsRowDiffCount
                      insertions={tree.insertions}
                      deletions={tree.deletions}
                    />
                  }
                />
              </ThreadDetailsRowButton>
            ) : null}
            {against?.baseRef && (against.insertions > 0 || against.deletions > 0) ? (
              <ThreadDetailsRowButton disabled={!onOpenChanges} onClick={onOpenChanges}>
                <ThreadDetailsRowContent
                  icon={<GitCompareIcon aria-hidden />}
                  label={t("Against {branch}", { branch: against.baseRef })}
                  right={
                    <ThreadDetailsRowDiffCount
                      insertions={against.insertions}
                      deletions={against.deletions}
                    />
                  }
                />
              </ThreadDetailsRowButton>
            ) : null}
          </>
        ) : null}
      </ThreadDetailsGroup>

      {commitDialog}

      {/* Its discovery query should stop when the Git actions row that opens it is hidden. */}
      {activeEnvironmentId !== null && gitCwd !== null ? (
        <BranchesWorktreesDialog
          open={isGitToolsOpen}
          onOpenChange={setIsGitToolsOpen}
          environmentId={activeEnvironmentId}
          cwd={gitCwd}
        />
      ) : null}

      {showActions ? (
        <PublishRepositoryDialog
          open={isPublishDialogOpen}
          onOpenChange={setIsPublishDialogOpen}
          environmentId={activeEnvironmentId}
          threadRef={activeThreadRef}
          gitCwd={gitCwd}
        />
      ) : null}

      {defaultBranchDialog}
    </>
  );
}
