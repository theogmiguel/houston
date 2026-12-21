import { NotificationSettings } from "./NotificationSettings";
import { QuitShortcutSetting } from "./QuitShortcutSetting";
import { KeepInTraySetting } from "./TraySettings";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  IDLE_COMPACTION_MODES,
  globalIdleCompaction,
  ProviderDriverKind,
  type ProviderInstanceId,
  type SidebarProjectGroupingMode,
  type TextGenerationFallback,
} from "@houston-app/contracts";
import {
  DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER,
  DEFAULT_UNIFIED_SETTINGS,
  type DiffLayout,
  MAX_CONCURRENT_RUNS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_CONCURRENT_RUNS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  SidebarProjectSortOrder,
} from "@houston-app/contracts/settings";
import {
  AGENT_MEMORY_LIMIT_AUTO_GIB,
  DEFAULT_AGENT_MEMORY_PRESSURE_STOP,
  type AgentMemoryLimit,
  type AgentMemoryLimitStatus,
  type AgentMemoryPressureStop,
  type AgentMemoryPressureStopStatus,
  MAX_AGENT_MEMORY_LIMIT_GIB,
  MIN_AGENT_MEMORY_LIMIT_GIB,
} from "@houston-app/contracts";
import { createModelSelection } from "@houston-app/shared/model";
import { resolvePastedPath } from "@houston-app/shared/path";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { APP_VERSION } from "../../branding";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { getDesktopUpdateReleaseUrl } from "../desktopUpdate.logic";
import { HoustonAppIcon } from "../HoustonAppIcon";
import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "../../components/desktopUpdate.logic";
import { useDesktopUpdateActions } from "../useDesktopUpdateActions";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { isDesktopHost } from "../../env";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
  useTheme,
} from "../../hooks/useTheme";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { scopedIdleCompaction } from "./scopedSettings";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { ThreadTitleInstructionsSettings } from "./ThreadTitleInstructionsSettings";
import { SnoozePresetsRow } from "./SnoozePresetsSettings";
import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../state/managedPolicy";
import {
  getCustomModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { isMacPlatform } from "../../lib/utils";
import { RESET_THREAD_DETAILS_ITEMS } from "../chat/threadDetailsItems";
import { useEnvironmentProviders } from "../../state/environments";
import { useThreadShells } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { Button, InlineButton } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ScopedSwitch } from "./ScopedSwitch";
import { showAnchoredCopySuccessToast } from "../ui/anchoredCopyToast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  getChangedBrowserSettingLabels,
  getChangedDisplaySettingLabels,
  getChangedTypographySettingLabels,
  hasChangedBackgroundActivitySettings,
  isProjectGroupingEnabled,
  projectGroupingModeFromToggle,
  readLastEnabledProjectGroupingMode,
  rememberEnabledProjectGroupingMode,
} from "./SettingsPanels.logic";
import { isAutoUpdateAllLocked } from "./ProviderAutoUpdateRow.logic";
import {
  PolicyTooltip,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { Houston1CleanupRow, Houston1ImportSection } from "./Houston1Section";
import {
  isSupportedLocale,
  NATIVE_LANGUAGE_NAMES,
  resolveLocale,
  SUPPORTED_LOCALES,
} from "../../i18n/translate";
import { useLocale, useT } from "../../i18n/useT";
import { inviteMessage } from "./inviteMessage";
import { searchableSetting } from "./settingsSearch";
import { BackgroundActivitySettingsRow, GitFetchIntervalRow } from "./BackgroundActivitySettings";
import { PullRequestLinksOpenInAppSetting } from "./IntegrationsSettings";
import { StorageCleanupSections } from "./StorageSettings";
import { TerminalShellSetting } from "./TerminalShellSetting";

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: "Last user message",
  created_at: "Created at",
  manual: "Manual",
};
const isSidebarProjectSortOrder = Schema.is(SidebarProjectSortOrder);

const TIMESTAMP_FORMAT_LABELS = {
  locale: "System default",
  "12-hour": "12-hour",
  "24-hour": "24-hour",
} as const;

const DIFF_LAYOUT_LABELS: Record<DiffLayout, string> = {
  stacked: "Stacked",
  split: "Side by side",
};

const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
function AboutVersionTitle() {
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: "version",
    onCopy: () => showAnchoredCopySuccessToast(copyButtonRef),
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not copy version",
          description: error.message,
        }),
      );
    },
  });
  return (
    <span className="inline-flex items-center gap-2">
      <HoustonAppIcon className="size-8 shrink-0 rounded-md" />
      <span className="inline-flex items-baseline gap-1.5">
        Houston
        <Tooltip>
          <TooltipTrigger
            render={
              <InlineButton
                ref={copyButtonRef}
                tone="muted"
                className="font-mono text-2xs"
                aria-label={`Copy version ${APP_VERSION}`}
                onClick={() => copyToClipboard(APP_VERSION, undefined)}
              >
                {APP_VERSION}
              </InlineButton>
            }
          />
          <TooltipPopup>Copy version</TooltipPopup>
        </Tooltip>
      </span>
    </span>
  );
}

function AboutVersionSection() {
  const actions = useDesktopUpdateActions();
  const updateState = actions.state;

  const hasHostBridge = actions.hasHostBridge;
  // The desktop updates this machine, whose policy the primary environment reports.
  const updatesDenial = hasHostBridge ? actions.updatesDenial : undefined;

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const buttonTooltip = updateState ? getDesktopUpdateButtonTooltip(updateState) : null;
  const buttonDisabled =
    action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = { download: "Download", install: "Install" };
  const statusLabel: Record<string, string> = {
    checking: "Checking…",
    downloading: "Downloading…",
    "up-to-date": "Up to Date",
  };
  const buttonLabel =
    actionLabel[action] ?? statusLabel[updateState?.status ?? ""] ?? "Check for Updates";
  const description =
    action === "download" || action === "install"
      ? "Update available."
      : (getDesktopUpdateDisabledReason(updateState, updatesDenial) ??
        "Current version of the application.");
  const releaseNotesUrl = getDesktopUpdateReleaseUrl(APP_VERSION);

  return (
    <>
      <SettingsRow
        id={searchableSetting("app-version").id}
        title={<AboutVersionTitle />}
        description={description}
        managed={updatesDenial}
        control={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasHostBridge || releaseNotesUrl === null}
              onClick={() => {
                if (releaseNotesUrl === null) return;
                void openDesktopUpdateReleaseNotes(window.hostBridge, releaseNotesUrl);
              }}
            >
              Release notes
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={buttonDisabled || actions.isPending}
                    onClick={() => void actions.handleAction()}
                  >
                    {buttonLabel}
                  </Button>
                }
              />
              {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
            </Tooltip>
          </div>
        }
      />
    </>
  );
}

function AboutInviteRow() {
  const t = useT();
  const locale = useLocale();
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: "invite message",
    onCopy: () => showAnchoredCopySuccessToast(copyButtonRef, t("Copied!")),
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("Could not copy invite message"),
          description: error.message,
        }),
      );
    },
  });
  return (
    <SettingsRow
      {...searchableSetting("invite-someone")}
      description="Copy a short message with the download link to send yourself. Houston sends nothing."
      control={
        <Button
          ref={copyButtonRef}
          size="sm"
          variant="outline"
          onClick={() => copyToClipboard(inviteMessage(locale), undefined)}
        >
          {t("Copy message")}
        </Button>
      }
    />
  );
}

/** The settings a default restore writes, exposed so a test can prove every row is covered. */
export function settingsRestoreDefaultsPatch() {
  return {
    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
    diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
    chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,
    privacyModeEnabled: DEFAULT_UNIFIED_SETTINGS.privacyModeEnabled,
    effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay,
    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
    language: DEFAULT_UNIFIED_SETTINGS.language,
    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
    notificationMode: DEFAULT_UNIFIED_SETTINGS.notificationMode,
    inAppNotificationsEnabled: DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled,
    wordWrap: DEFAULT_UNIFIED_SETTINGS.wordWrap,
    persistComposerContextStrip: DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
    diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
    diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
    diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout,
    proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
    showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
    composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
    showCommentButtonOnSelection: DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection,
    notifyWhenThreadWaits: DEFAULT_UNIFIED_SETTINGS.notifyWhenThreadWaits,
    sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut,
    followUpBehavior: DEFAULT_UNIFIED_SETTINGS.followUpBehavior,
    contextWindowMeterEnabled: DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled,
    environmentIdentificationMode: DEFAULT_UNIFIED_SETTINGS.environmentIdentificationMode,
    glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity,
    animationsEnabled: DEFAULT_UNIFIED_SETTINGS.animationsEnabled,
    sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
    sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
    sidebarAutoSettleAfterDays: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
    sidebarAutoSettleKeepPullRequests: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests,
    sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
    autoResumeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads,
    snoozeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.snoozeLimitedThreads,
    holdUnlimitedThreads: DEFAULT_UNIFIED_SETTINGS.holdUnlimitedThreads,
    holdAgentMessagesAfterStop: DEFAULT_UNIFIED_SETTINGS.holdAgentMessagesAfterStop,
    holdNewSubagentsUnderLoad: DEFAULT_UNIFIED_SETTINGS.holdNewSubagentsUnderLoad,
    concurrentRuns: DEFAULT_UNIFIED_SETTINGS.concurrentRuns,
    agentMemoryLimit: DEFAULT_UNIFIED_SETTINGS.agentMemoryLimit,
    agentMemoryPressureStop: DEFAULT_UNIFIED_SETTINGS.agentMemoryPressureStop,
    snoozePresets: DEFAULT_UNIFIED_SETTINGS.snoozePresets,
    responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
    enableProviderUpdateChecks: DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
    autoUpdateProviders: DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders,
    continueThreadsAfterServerUpdate: DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate,
    keepAwakeWhileAgentsWork: DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork,
    backgroundActivity: DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
    backgroundActivityProfile: DEFAULT_UNIFIED_SETTINGS.backgroundActivityProfile,
    automaticGitFetchInterval: DEFAULT_UNIFIED_SETTINGS.automaticGitFetchInterval,
    providerHealthRefreshInterval: DEFAULT_UNIFIED_SETTINGS.providerHealthRefreshInterval,
    defaultThreadEnvMode: DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin,
    addProjectBaseDirectory: DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory,
    hostFolderCloneLayout: DEFAULT_UNIFIED_SETTINGS.hostFolderCloneLayout,
    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
    confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
    confirmQuit: DEFAULT_UNIFIED_SETTINGS.confirmQuit,
    textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
    textGenerationModelSelectionExplicit: false,
    threadTitleInstructions: DEFAULT_UNIFIED_SETTINGS.threadTitleInstructions,
    fontFamilySans: DEFAULT_UNIFIED_SETTINGS.fontFamilySans,
    fontFamilyComposer: DEFAULT_UNIFIED_SETTINGS.fontFamilyComposer,
    fontFamilyCode: DEFAULT_UNIFIED_SETTINGS.fontFamilyCode,
    fontFamilyTerminal: DEFAULT_UNIFIED_SETTINGS.fontFamilyTerminal,
    fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
    fontSizePrompt: DEFAULT_UNIFIED_SETTINGS.fontSizePrompt,
    fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode,
    fontSizeTerminal: DEFAULT_UNIFIED_SETTINGS.fontSizeTerminal,
    fontSmoothing: DEFAULT_UNIFIED_SETTINGS.fontSmoothing,
    ...RESET_THREAD_DETAILS_ITEMS,
    browserDefaultViewport: DEFAULT_UNIFIED_SETTINGS.browserDefaultViewport,
    browserDefaultZoomFactor: DEFAULT_UNIFIED_SETTINGS.browserDefaultZoomFactor,
    browserDefaultAppearance: DEFAULT_UNIFIED_SETTINGS.browserDefaultAppearance,
    browserRecordingFrameRate: DEFAULT_UNIFIED_SETTINGS.browserRecordingFrameRate,
    browserRecordingShowKeyPresses: DEFAULT_UNIFIED_SETTINGS.browserRecordingShowKeyPresses,
    browserRecordingShowMousePresses: DEFAULT_UNIFIED_SETTINGS.browserRecordingShowMousePresses,
    browserLinkTarget: DEFAULT_UNIFIED_SETTINGS.browserLinkTarget,
    browserSearchEngine: DEFAULT_UNIFIED_SETTINGS.browserSearchEngine,
    browserCustomSearchUrl: DEFAULT_UNIFIED_SETTINGS.browserCustomSearchUrl,
    browserAutoShowFloatingPreview: DEFAULT_UNIFIED_SETTINGS.browserAutoShowFloatingPreview,
    pullRequestLinksOpenInApp: DEFAULT_UNIFIED_SETTINGS.pullRequestLinksOpenInApp,
    enableAgentBrowserAccess: DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess,
  } as const;
}

export function useSettingsRestore(onRestored?: () => void) {
  const {
    theme,
    setTheme,
    followSystem,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    themeHalves,
  } = useTheme();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const isBackgroundActivityDirty = hasChangedBackgroundActivitySettings(settings);

  const changedSettingLabels = [
    ...(theme !== "system" ? ["Theme"] : []),
    ...(!followSystem ? ["Follow system"] : []),
    ...(themeHalves !== null ? ["Theme mix"] : []),
    ...(settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast
      ? ["Contrast"]
      : []),
    ...(settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? ["Glass opacity"] : []),
    ...(settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme
      ? ["Diff colors"]
      : []),
    ...(settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? ["Chat width"] : []),
    ...(settings.privacyModeEnabled !== DEFAULT_UNIFIED_SETTINGS.privacyModeEnabled
      ? ["Privacy mode"]
      : []),
    ...(settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay
      ? ["Effort display"]
      : []),
    ...(settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled
      ? ["Render math"]
      : []),
    ...(settings.animationsEnabled !== DEFAULT_UNIFIED_SETTINGS.animationsEnabled
      ? ["Animations"]
      : []),
    ...(settings.environmentIdentificationMode === "none" ? ["Environment identification"] : []),
    ...(settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? ["Language"] : []),
    ...(settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat
      ? ["Time format"]
      : []),
    ...(settings.notificationMode !== DEFAULT_UNIFIED_SETTINGS.notificationMode
      ? ["Thread notifications"]
      : []),
    ...(settings.inAppNotificationsEnabled !== DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled
      ? ["In-app notifications"]
      : []),
    ...(settings.notifyWhenThreadWaits !== DEFAULT_UNIFIED_SETTINGS.notifyWhenThreadWaits
      ? ["Notify when a thread waits"]
      : []),
    ...(settings.sidebarProjectGroupingMode !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode
      ? ["Project Grouping"]
      : []),
    ...(settings.sidebarProjectSortOrder !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder
      ? ["Project order"]
      : []),
    ...(settings.sidebarAutoSettleAfterDays !== DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays
      ? ["Auto-close inactive threads"]
      : []),
    ...(settings.sidebarAutoSettleKeepPullRequests !==
    DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleKeepPullRequests
      ? ["Keep threads with a PR"]
      : []),
    ...(settings.sidebarAutoSettleOnMerge !== DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge
      ? ["Auto-close merged threads"]
      : []),
    ...(settings.autoResumeLimitedThreads !== DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads
      ? ["Resume after usage limits"]
      : []),
    ...(settings.snoozeLimitedThreads !== DEFAULT_UNIFIED_SETTINGS.snoozeLimitedThreads
      ? ["Hold until limits reset"]
      : []),
    ...(settings.holdUnlimitedThreads !== DEFAULT_UNIFIED_SETTINGS.holdUnlimitedThreads
      ? ["Also hold threads that have not hit the limit"]
      : []),
    ...(settings.holdAgentMessagesAfterStop !== DEFAULT_UNIFIED_SETTINGS.holdAgentMessagesAfterStop
      ? ["Hold agent messages after Stop"]
      : []),
    ...(!Equal.equals(settings.snoozePresets, DEFAULT_UNIFIED_SETTINGS.snoozePresets)
      ? ["Hold options"]
      : []),
    ...(settings.wordWrap !== DEFAULT_UNIFIED_SETTINGS.wordWrap ? ["Word wrap"] : []),
    ...(settings.persistComposerContextStrip !==
    DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip
      ? ["Composer context"]
      : []),
    ...getChangedTypographySettingLabels(settings),
    ...getChangedDisplaySettingLabels(settings),
    ...(settings.diffFilesCollapsed !== DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed
      ? ["Default diff file state"]
      : []),
    ...(settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace
      ? ["Diff whitespace changes"]
      : []),
    ...(settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? ["Diff layout"] : []),
    ...(settings.proactivePanelsEnabled !== DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled
      ? ["Open pull requests and changes panels proactively"]
      : []),
    ...(settings.showSkillsInSlashMenu !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu
      ? ["Show skills in slash menu"]
      : []),
    ...(settings.composerRichTextEnabled !== DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled
      ? ["Rich text composer"]
      : []),
    ...(settings.showCommentButtonOnSelection !==
    DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection
      ? ["Comment button on selection"]
      : []),
    ...(settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? ["Send shortcut"] : []),
    ...(settings.followUpBehavior !== DEFAULT_UNIFIED_SETTINGS.followUpBehavior
      ? ["Follow-up behavior"]
      : []),
    ...(settings.contextWindowMeterEnabled !== DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled
      ? ["Context window indicator"]
      : []),
    ...(settings.responseStreamingMode !== DEFAULT_UNIFIED_SETTINGS.responseStreamingMode
      ? ["Response streaming"]
      : []),
    ...(settings.enableProviderUpdateChecks !== DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks
      ? ["Provider update checks"]
      : []),
    ...(settings.autoUpdateProviders !== DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders
      ? ["Automatic provider updates"]
      : []),
    ...(settings.continueThreadsAfterServerUpdate !==
    DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate
      ? ["Continue threads after restarts"]
      : []),
    ...(isBackgroundActivityDirty ? ["Background activity"] : []),
    ...(settings.keepAwakeWhileAgentsWork !== DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork
      ? ["Keep awake while agents work"]
      : []),
    ...(settings.defaultThreadEnvMode !== DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode
      ? ["New thread mode"]
      : []),
    ...(settings.newWorktreesStartFromOrigin !==
    DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin
      ? ["New worktrees start from remote"]
      : []),
    ...(settings.addProjectBaseDirectory !== DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory
      ? ["Add project base directory"]
      : []),
    ...(settings.hostFolderCloneLayout !== DEFAULT_UNIFIED_SETTINGS.hostFolderCloneLayout
      ? ["Clone into host folders"]
      : []),
    ...(settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin
      ? ["Unpin confirmation"]
      : []),
    ...(settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive
      ? ["Archive confirmation"]
      : []),
    ...(settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete
      ? ["Delete confirmation"]
      : []),
    ...(isTextGenerationModelDirty ? ["Text generation model"] : []),
    ...(settings.threadTitleInstructions !== DEFAULT_UNIFIED_SETTINGS.threadTitleInstructions
      ? ["Thread title instructions"]
      : []),
    ...getChangedBrowserSettingLabels(settings),
    ...(settings.enableAgentBrowserAccess !== DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess
      ? ["Agent browser access"]
      : []),
  ];

  const restoreDefaults = async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readLocalApi();
    const confirmed = await (api ?? ensureLocalApi()).dialogs.confirm(
      ["Restore default settings?", `This will reset: ${changedSettingLabels.join(", ")}.`].join(
        "\n",
      ),
      { variant: "destructive" },
    );
    if (!confirmed) return;

    // Reset only dirty theme keys so storage failures cannot block other settings; re-read after confirmation
    // for safe rollback.
    let previousTheme = theme;
    try {
      previousTheme = readThemePreference();
    } catch {}
    const liveHalves = readThemeHalves();
    const needsThemeReset = previousTheme !== "system";
    const needsMixReset = liveHalves !== null;
    const needsFollowSystemReset = readAppearanceModePreference(previousTheme) !== "system";
    const notifyThemeRestoreFailure = () => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Couldn’t restore theme settings",
          description: "Try again.",
        }),
      );
    };
    // Restore the base preference before the mix because restoring the base clears the mix.
    const previousHalves = liveHalves;
    const rollbackThemeState = () => {
      if (needsThemeReset) setTheme(previousTheme);
      if (previousHalves?.light) setThemeHalf("light", previousHalves.light);
      if (previousHalves?.dark) setThemeHalf("dark", previousHalves.dark);
    };
    if (needsThemeReset && !setTheme("system")) {
      notifyThemeRestoreFailure();
      return;
    }
    if (needsMixReset && !clearThemeHalves()) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    if (needsFollowSystemReset && !setFollowSystem(true)) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    updateSettings(settingsRestoreDefaultsPatch());
    onRestored?.();
  };

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

const AUTO_SETTLE_DEFAULT_DAYS = DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ?? 3;

function AutoSettleDaysStepper({
  value,
  disabled = false,
  onCommit,
}: {
  value: number;
  disabled?: boolean;
  onCommit: (days: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  if (savedValue !== value) {
    setSavedValue(value);
    setDraft(value);
  }

  return (
    <NumberField
      value={draft}
      min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
      step={1}
      size="sm"
      className="w-auto"
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) setDraft(next);
      }}
      onValueCommitted={(next) => {
        if (next === null) {
          setDraft(value);
          return;
        }
        const days = Math.min(
          MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
          Math.max(MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS, Math.round(next)),
        );
        setDraft(days);
        onCommit(days);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label="Fewer days" />
        <NumberFieldInput
          aria-label="Days of inactivity before auto-close"
          size={new Intl.NumberFormat().format(draft).length}
          className="field-sizing-content w-auto min-w-[1ch] grow-0 text-center"
        />
        <span aria-hidden="true" className="self-center pr-2 text-xs">
          days
        </span>
        <NumberFieldIncrement aria-label="More days" />
      </NumberFieldGroup>
    </NumberField>
  );
}

export function ComposerFeaturesSection() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsSection id="labs-composer" title="Composer">
      <SettingsRow
        {...searchableSetting("plan-mode")}
        description="Adds Build/Plan, /plan, /default, and Shift+Tab. Off uses build mode."
        control={
          <Switch
            checked={settings.planModeEnabled}
            onCheckedChange={(checked) => {
              updateSettings({ planModeEnabled: Boolean(checked) });
            }}
            aria-label="Plan mode"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("context-window-indicator")}
        description="Shows context window usage as a circular indicator in the composer. It turns into a warning from 80% of the window used."
        control={
          <Switch
            checked={settings.contextWindowMeterEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ contextWindowMeterEnabled: Boolean(checked) })
            }
            aria-label="Context window indicator"
          />
        }
      />
    </SettingsSection>
  );
}

export function GeneralSettingsPanel() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const lastEnabledProjectGroupingMode = useRef<SidebarProjectGroupingMode>(
    readLastEnabledProjectGroupingMode(),
  );

  return (
    <SettingsPageContainer>
      <SettingsSection id="sidebar" title="Sidebar">
        <SettingsRow
          {...searchableSetting("project-grouping")}
          description="Combine matching repositories across environments."
          resetAction={
            settings.sidebarProjectGroupingMode !==
            DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode ? (
              <SettingResetButton
                label="project grouping"
                onClick={() =>
                  updateSettings({
                    sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={isProjectGroupingEnabled(settings.sidebarProjectGroupingMode)}
              onCheckedChange={(checked) => {
                if (!checked && settings.sidebarProjectGroupingMode !== "separate") {
                  lastEnabledProjectGroupingMode.current = settings.sidebarProjectGroupingMode;
                  rememberEnabledProjectGroupingMode(settings.sidebarProjectGroupingMode);
                }
                updateSettings({
                  sidebarProjectGroupingMode: projectGroupingModeFromToggle(
                    checked,
                    lastEnabledProjectGroupingMode.current,
                  ),
                });
              }}
              aria-label="Project grouping"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("project-order")}
          description="Order of projects in the sidebar project picker and command palette."
          resetAction={
            settings.sidebarProjectSortOrder !==
            DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder ? (
              <SettingResetButton
                label="project order"
                onClick={() =>
                  updateSettings({
                    sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sidebarProjectSortOrder}
              onValueChange={(value) => {
                if (isSidebarProjectSortOrder(value)) {
                  updateSettings({ sidebarProjectSortOrder: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Project order">
                <SelectValue>
                  {SIDEBAR_PROJECT_SORT_ORDER_LABELS[settings.sidebarProjectSortOrder]}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {SidebarProjectSortOrder.literals.map((sortOrder) => (
                  <SelectItem hideIndicator key={sortOrder} value={sortOrder}>
                    {SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="notifications" title="Notifications">
        <NotificationSettings />
        <SettingsRow
          {...searchableSetting("in-app-notifications")}
          description="Show a toast when another thread finishes, fails, or needs input or approval while this app has focus."
          control={
            <Switch
              checked={settings.inAppNotificationsEnabled}
              onCheckedChange={(checked) => updateSettings({ inAppNotificationsEnabled: checked })}
              aria-label="In-app notifications"
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="confirmations" title="Confirmations">
        <SettingsRow
          {...searchableSetting("unpin-confirmation")}
          description="Ask before the pin shortcut unpins a thread."
          resetAction={
            settings.confirmThreadUnpin !== DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
              <SettingResetButton
                label="unpin confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadUnpin}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadUnpin: Boolean(checked) })
              }
              aria-label="Confirm thread unpinning"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("archive-confirmation")}
          description="Ask before archiving a thread from its menu."
          resetAction={
            settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
              <SettingResetButton
                label="archive confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadArchive}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadArchive: Boolean(checked) })
              }
              aria-label="Confirm thread archiving"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("delete-confirmation")}
          description="Ask before deleting a thread and its chat history."
          resetAction={
            settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
              <SettingResetButton
                label="delete confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.confirmThreadDelete}
              onCheckedChange={(checked) =>
                updateSettings({ confirmThreadDelete: Boolean(checked) })
              }
              aria-label="Confirm thread deletion"
            />
          }
        />
        <QuitShortcutSetting />
      </SettingsSection>

      <SettingsSection id="background" title="Background">
        <KeepInTraySetting />
      </SettingsSection>

      <SettingsSection id="display" title="Display">
        <SettingsRow
          {...searchableSetting("language")}
          description="The language of the interface. Parts of the app are not translated yet and stay in English."
          resetAction={
            settings.language !== DEFAULT_UNIFIED_SETTINGS.language ? (
              <SettingResetButton
                label="language"
                onClick={() => updateSettings({ language: DEFAULT_UNIFIED_SETTINGS.language })}
              />
            ) : null
          }
          control={
            <Select
              value={resolveLocale(settings.language)}
              onValueChange={(value) => {
                if (typeof value === "string" && isSupportedLocale(value)) {
                  updateSettings({ language: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={t("Language")}>
                <SelectValue>{NATIVE_LANGUAGE_NAMES[resolveLocale(settings.language)]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem hideIndicator key={locale} value={locale}>
                    {NATIVE_LANGUAGE_NAMES[locale]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...searchableSetting("time-format")}
          description="System default follows your browser or OS clock preference."
          resetAction={
            settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
              <SettingResetButton
                label="time format"
                onClick={() =>
                  updateSettings({
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.timestampFormat}
              onValueChange={(value) => {
                if (value === "locale" || value === "12-hour" || value === "24-hour") {
                  updateSettings({ timestampFormat: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label="Timestamp format">
                <SelectValue>{TIMESTAMP_FORMAT_LABELS[settings.timestampFormat]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="locale">
                  {TIMESTAMP_FORMAT_LABELS.locale}
                </SelectItem>
                <SelectItem hideIndicator value="12-hour">
                  {TIMESTAMP_FORMAT_LABELS["12-hour"]}
                </SelectItem>
                <SelectItem hideIndicator value="24-hour">
                  {TIMESTAMP_FORMAT_LABELS["24-hour"]}
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="terminal" title="Terminal">
        <TerminalShellSetting />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function ChatSettingsPanel() {
  const modifierLabel = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const sendShortcutOptions = [
    { value: "enter", label: "Enter sends" },
    { value: "mod-enter-multiline", label: `${modifierLabel} + Enter for multiline prompts` },
    { value: "mod-enter", label: `${modifierLabel} + Enter always` },
  ] as const;
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsPageContainer>
      <SettingsSection id="composer" title="Composer">
        <SettingsRow
          {...searchableSetting("composer-rich-text")}
          description="Show formatted Markdown as you type in the thread composer."
          resetAction={
            settings.composerRichTextEnabled !==
            DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
              <SettingResetButton
                label="rich text composer"
                onClick={() =>
                  updateSettings({
                    composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
                    showCommentButtonOnSelection:
                      DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.composerRichTextEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ composerRichTextEnabled: Boolean(checked) })
              }
              aria-label="Rich text composer"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("send-shortcut")}
          description="Choose when Enter sends a prompt or inserts a new line"
          resetAction={
            settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
              <SettingResetButton
                label="send shortcut"
                onClick={() =>
                  updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.sendShortcut}
              onValueChange={(value) => {
                const option = sendShortcutOptions.find((option) => option.value === value);
                if (option) updateSettings({ sendShortcut: option.value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto min-w-0 max-w-full"
                aria-label="Send shortcut"
              >
                <SelectValue>
                  {
                    sendShortcutOptions.find((option) => option.value === settings.sendShortcut)
                      ?.label
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {sendShortcutOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <span className="flex items-center justify-between gap-4">
                      {option.label}
                      {settings.sendShortcut === option.value && <CheckIcon aria-hidden="true" />}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          {...searchableSetting("comment-button-selection")}
          description="Show a floating comment button when you select text in a response."
          resetAction={
            settings.showCommentButtonOnSelection !==
            DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection ? (
              <SettingResetButton
                label="comment button on selection"
                onClick={() =>
                  updateSettings({
                    showCommentButtonOnSelection:
                      DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.showCommentButtonOnSelection}
              onCheckedChange={(checked) =>
                updateSettings({ showCommentButtonOnSelection: Boolean(checked) })
              }
              aria-label="Comment button on selection"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("skills-in-slash-menu")}
          description="Also include skills in the / command menu. Skills always appear when you type $."
          resetAction={
            settings.showSkillsInSlashMenu !== DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu ? (
              <SettingResetButton
                label="skills in slash menu"
                onClick={() =>
                  updateSettings({
                    showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.showSkillsInSlashMenu}
              onCheckedChange={(checked) =>
                updateSettings({ showSkillsInSlashMenu: Boolean(checked) })
              }
              aria-label="Show skills in slash menu"
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="follow-ups" title="Follow-ups">
        <SettingsRow
          {...searchableSetting("follow-up-behavior")}
          title={
            <span className="inline-flex items-center gap-1.5">
              {searchableSetting("follow-up-behavior").title}
              <PolicyTooltip label="Follow-up behavior details">
                What a message sent while the agent works does.
              </PolicyTooltip>
            </span>
          }
          description="Queue sends a message when the turn ends. Steer redirects the running turn, or queues if the provider cannot."
          resetAction={
            settings.followUpBehavior !== DEFAULT_UNIFIED_SETTINGS.followUpBehavior ? (
              <SettingResetButton
                label="follow-up behavior"
                onClick={() =>
                  updateSettings({
                    followUpBehavior: DEFAULT_UNIFIED_SETTINGS.followUpBehavior,
                  })
                }
              />
            ) : null
          }
          control={
            <ToggleGroup
              aria-label="Follow-up behavior"
              variant="segmented"
              value={[settings.followUpBehavior]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "queue" || value === "steer") {
                  updateSettings({ followUpBehavior: value });
                }
              }}
            >
              <Toggle value="queue">Queue</Toggle>
              <Toggle value="steer">Steer</Toggle>
            </ToggleGroup>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function DiffColorsSettingsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("diff-color-scheme")}
      description="Choose colors for additions and deletions, including change counts."
      resetAction={
        settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme ? (
          <SettingResetButton
            label="diff colors"
            onClick={() =>
              updateSettings({ diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme })
            }
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-40">
          <Select
            value={settings.diffColorScheme}
            onValueChange={(value) => {
              if (value === "red-green" || value === "blue-orange")
                updateSettings({ diffColorScheme: value });
            }}
          >
            <SelectTrigger
              size="xs"
              variant="ghost"
              className="w-auto min-w-0 max-phone:min-w-11 max-phone:justify-center"
              aria-label="Diff colors"
              icon={<span aria-hidden="true" />}
            >
              <span
                aria-hidden="true"
                className={
                  settings.diffColorScheme === "blue-orange"
                    ? "flex shrink-0 flex-row-reverse gap-1"
                    : "flex shrink-0 gap-1"
                }
              >
                <span className="size-2 rounded-full bg-diff-deletion" />
                <span className="size-2 rounded-full bg-diff-addition" />
              </span>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="red-green">Red & green (default)</SelectItem>
              <SelectItem value="blue-orange">Blue & orange</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}

export function DiffsSettingsPanel() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsPageContainer>
      <SettingsSection id="diffs" title="Diffs">
        <SettingsRow
          {...searchableSetting("diff-layout")}
          description="Show diffs stacked or side by side. The toggle in the diff toolbar changes this too."
          resetAction={
            settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? (
              <SettingResetButton
                label="diff layout"
                onClick={() => updateSettings({ diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout })}
              />
            ) : null
          }
          control={
            <ToggleGroup
              aria-label="Diff layout"
              variant="segmented"
              value={[settings.diffLayout]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "stacked" || value === "split") {
                  updateSettings({ diffLayout: value });
                }
              }}
            >
              <Toggle value="stacked">{DIFF_LAYOUT_LABELS.stacked}</Toggle>
              <Toggle value="split">{DIFF_LAYOUT_LABELS.split}</Toggle>
            </ToggleGroup>
          }
        />
        <SettingsRow
          {...searchableSetting("hide-whitespace-changes")}
          description="Set whether the diff panel ignores whitespace-only edits by default."
          resetAction={
            settings.diffIgnoreWhitespace !== DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace ? (
              <SettingResetButton
                label="diff whitespace changes"
                onClick={() =>
                  updateSettings({
                    diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.diffIgnoreWhitespace}
              onCheckedChange={(checked) =>
                updateSettings({ diffIgnoreWhitespace: Boolean(checked) })
              }
              aria-label="Hide whitespace changes by default"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("default-diff-file-state")}
          description="Start with files expanded or collapsed when opening diffs or a pull request's Code tab."
          resetAction={
            settings.diffFilesCollapsed !== DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed ? (
              <SettingResetButton
                label="default diff file state"
                onClick={() =>
                  updateSettings({
                    diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
                  })
                }
              />
            ) : null
          }
          control={
            <ToggleGroup
              aria-label="Default diff file state"
              variant="segmented"
              value={[settings.diffFilesCollapsed ? "collapsed" : "expanded"]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "expanded" || value === "collapsed") {
                  updateSettings({ diffFilesCollapsed: value === "collapsed" });
                }
              }}
            >
              <Toggle value="expanded">Expanded</Toggle>
              <Toggle value="collapsed">Collapsed</Toggle>
            </ToggleGroup>
          }
        />
        <DiffColorsSettingsRow />
      </SettingsSection>

      <SettingsSection id="pull-requests" title="Pull requests">
        <PullRequestLinksOpenInAppSetting />
        <SettingsRow
          {...searchableSetting("proactive-panels")}
          description="Open linked pull requests first. Otherwise, open Changes for edits to at least 3 files or 50 lines. Not in layout panes or narrow windows."
          resetAction={
            settings.proactivePanelsEnabled !== DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled ? (
              <SettingResetButton
                label="proactive panels"
                onClick={() =>
                  updateSettings({
                    proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.proactivePanelsEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ proactivePanelsEnabled: Boolean(checked) })
              }
              aria-label="Open pull requests and changes panels proactively"
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

/** The Providers panel can render without a settings scope, as its tests do; this row needs one. */
export function CompactIdleThreadsRow() {
  return useOptionalSettingsScope() === null ? null : <ScopedCompactIdleThreadsRow />;
}

function ScopedCompactIdleThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { targets } = useSettingsScope();
  const idleCompaction = scopedIdleCompaction(targets.length > 0 ? targets : [{ settings }]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["idleCompaction", "compactIdleThreads"]}
      mixed={idleCompaction.mixed}
      {...searchableSetting("compact-idle-threads")}
      description="When to compact an idle Claude thread over 200,000 tokens: after you return, just before its prompt cache expires, or never. Each Claude provider can override this."
      resetAction={
        globalIdleCompaction(settings) !== globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) ? (
          <SettingResetButton
            label="compact idle threads"
            onClick={() =>
              updateSettings({ idleCompaction: globalIdleCompaction(DEFAULT_UNIFIED_SETTINGS) })
            }
          />
        ) : null
      }
      control={
        <Select
          value={idleCompaction.mixed ? null : globalIdleCompaction(settings)}
          onValueChange={(value) => {
            const mode = IDLE_COMPACTION_MODES.find((candidate) => candidate.value === value);
            if (mode) updateSettings({ idleCompaction: mode.value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Compact idle threads">
            <SelectValue>
              {(value: string | null) =>
                value === null
                  ? "Mixed"
                  : IDLE_COMPACTION_MODES.find((mode) => mode.value === value)?.label
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {IDLE_COMPACTION_MODES.map((mode) => (
              <SelectItem
                hideIndicator
                key={mode.value}
                value={mode.value}
                // A server from before modes has only the on/off switch, so it cannot store "Never".
                disabled={mode.value === "off" && !idleCompaction.neverAvailable}
              >
                {mode.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function HoldAgentMessagesAfterStopRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      serverScoped
      settingKeys={["holdAgentMessagesAfterStop"]}
      {...searchableSetting("hold-agent-messages-after-stop")}
      description="After you press Stop, agent messages, scheduled tasks and merge-queue notes wait until you press Resume or send a message."
      resetAction={
        settings.holdAgentMessagesAfterStop !==
        DEFAULT_UNIFIED_SETTINGS.holdAgentMessagesAfterStop ? (
          <SettingResetButton
            label="hold agent messages after Stop"
            onClick={() =>
              updateSettings({
                holdAgentMessagesAfterStop: DEFAULT_UNIFIED_SETTINGS.holdAgentMessagesAfterStop,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["holdAgentMessagesAfterStop"]}
          checked={settings.holdAgentMessagesAfterStop}
          onCheckedChange={(checked) =>
            updateSettings({ holdAgentMessagesAfterStop: Boolean(checked) })
          }
          aria-label="Hold agent messages after Stop"
        />
      }
    />
  );
}

export function HoldUnlimitedThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("hold-unlimited-threads")}
      description="Hold automatic turns and new sub-agents on every thread of a provider instance inside a known limit window. Antigravity is held only with a Google sign-in on 1.5.22 or newer."
      settingKeys={["holdUnlimitedThreads"]}
      resetAction={
        settings.holdUnlimitedThreads !== DEFAULT_UNIFIED_SETTINGS.holdUnlimitedThreads ? (
          <SettingResetButton
            label="hold threads that have not hit the limit"
            onClick={() =>
              updateSettings({
                holdUnlimitedThreads: DEFAULT_UNIFIED_SETTINGS.holdUnlimitedThreads,
              })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["holdUnlimitedThreads"]}
          checked={settings.holdUnlimitedThreads}
          onCheckedChange={(checked) => updateSettings({ holdUnlimitedThreads: Boolean(checked) })}
          aria-label="Also hold threads that have not hit the limit"
        />
      }
    />
  );
}

const RELEASE_IDLE_SESSION_MINUTES = [5, 10, 30, 60] as const;

const AGENT_MEMORY_LIMIT_PRESETS = [2, 4, 6, 8, 12, 16, 24, 32, 64] as const;

/** The row's second line for a limit that cannot apply, or undefined when it is enforced. */
export function agentMemoryLimitStatusText(
  status: AgentMemoryLimitStatus | undefined,
): string | undefined {
  if (status === undefined || status.state === "enforced") return undefined;
  switch (status.reason) {
    case "windows":
      return "Not enforced on Windows";
    case "no-user-manager":
      return "Not enforced: no systemd user manager";
    case "no-memory-controller":
      return "Not enforced: the systemd user manager has no memory controller";
    case "no-oom-policy":
      return "Enforced, but a kill cannot be attributed on this systemd";
    default:
      return "Not enforced on this system";
  }
}

export function agentMemoryLimitLabel(limit: AgentMemoryLimit): string {
  if (limit === "auto") return `Auto (${AGENT_MEMORY_LIMIT_AUTO_GIB} GiB)`;
  if (limit === "off") return "Off";
  return `${limit} GiB`;
}

export function AgentMemoryLimitRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const limitStatus = environment?.serverConfig?.agentMemoryStatus?.limit;
  const statusText = agentMemoryLimitStatusText(limitStatus);
  const value = settings.agentMemoryLimit;
  const presets = AGENT_MEMORY_LIMIT_PRESETS as ReadonlyArray<number>;
  const options =
    typeof value === "number" && !presets.includes(value)
      ? [...presets, value].sort((left, right) => left - right)
      : presets;

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("agent-memory-limit")}
      settingKeys={["agentMemoryLimit"]}
      description={`Stops an agent that reaches its own memory limit; other agents and the server keep working.${
        // Swap is only held off for an enforced, non-off limit.
        value !== "off" && limitStatus?.state !== "not-enforced"
          ? " Agent memory is never swapped."
          : ""
      }${statusText === undefined ? "" : ` ${statusText}.`} A change applies to the next launch.`}
      control={
        <Select
          value={String(value)}
          onValueChange={(next) => {
            if (next === "auto" || next === "off") {
              updateSettings({ agentMemoryLimit: next });
              return;
            }
            const parsed = Number(next);
            if (Number.isInteger(parsed)) {
              updateSettings({
                agentMemoryLimit: Math.min(
                  MAX_AGENT_MEMORY_LIMIT_GIB,
                  Math.max(MIN_AGENT_MEMORY_LIMIT_GIB, parsed),
                ),
              });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-32" aria-label="Agent memory limit">
            <SelectValue>{agentMemoryLimitLabel(value)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="auto">
              {agentMemoryLimitLabel("auto")}
            </SelectItem>
            <SelectItem hideIndicator value="off">
              Off
            </SelectItem>
            {options.map((gib) => (
              <SelectItem hideIndicator key={gib} value={String(gib)}>
                {gib} GiB
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

/** The row's second line for a pressure stop that cannot run here, or undefined when available. */
export function agentMemoryPressureStatusText(
  status: AgentMemoryPressureStopStatus | undefined,
): string | undefined {
  if (status === undefined || status.state === "available") return undefined;
  switch (status.reason) {
    case "windows":
      return "Not available on Windows";
    case "no-pressure-files":
      return "Not available: this system does not report memory pressure";
    default:
      return "Not available on this system";
  }
}

export function agentMemoryPressureStopLabel(value: AgentMemoryPressureStop): string {
  return value === "off" ? "Off" : "On";
}

export function AgentMemoryPressureRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const pressureStatus = environment?.serverConfig?.agentMemoryStatus?.pressureStop;
  const statusText = agentMemoryPressureStatusText(pressureStatus);
  const value = settings.agentMemoryPressureStop;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("agent-memory-pressure-stop")}
      settingKeys={["agentMemoryPressureStop"]}
      description={`Stops the largest agent when memory pressure stays above 10% for 60 s.${
        DEFAULT_AGENT_MEMORY_PRESSURE_STOP === "off"
          ? " Ships off until a measurement shows it stops only under synthetic overcommit."
          : ""
      }${statusText === undefined ? "" : ` ${statusText}.`}`}
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            if (next === "auto" || next === "off") {
              updateSettings({ agentMemoryPressureStop: next });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-32" aria-label="Stop agents under memory pressure">
            <SelectValue>{agentMemoryPressureStopLabel(value)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="auto">
              On
            </SelectItem>
            <SelectItem hideIndicator value="off">
              Off
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function ThreadsSettingsPanel() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const { environment, connectedEnvironments, target, scope } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;
  const mixedResponseStreamingMode = useScopedSettingsMixed(["responseStreamingMode"]);
  const providersByEnvironment = useEnvironmentProviders();
  const serverProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const supportsAutoSettlementScope = connectedEnvironments.every(
    (target) => target.serverConfig?.environment.capabilities.threadAutoSettlementScope === true,
  );
  const threadShells = useThreadShells();
  const activeRunCount = threadShells.filter(
    (thread) =>
      (environmentId === null || thread.environmentId === environmentId) &&
      thread.runtime !== null &&
      (thread.runtime.status === "starting" ||
        thread.runtime.status === "running" ||
        thread.runtime.status === "waiting"),
  ).length;
  const concurrentRunsValue = String(settings.concurrentRuns);
  const releaseIdleMinutes = Math.round(
    Duration.toMillis(settings.releaseIdleAgentSessionsAfter) / 60_000,
  );
  // A hand-edited value outside the presets still gets a matching item, so the Select shows it.
  const releaseIdleMinuteOptions = RELEASE_IDLE_SESSION_MINUTES.some(
    (minutes) => minutes === releaseIdleMinutes,
  )
    ? RELEASE_IDLE_SESSION_MINUTES
    : [...RELEASE_IDLE_SESSION_MINUTES, releaseIdleMinutes].sort((left, right) => left - right);

  const textGenerationProviders = serverProviders.filter(
    (provider) => provider.supportsTextGeneration !== false,
  );
  const textGenerationModelSelection = resolveAppModelSelectionState(
    settings,
    textGenerationProviders,
  );
  const textGenInstanceId = textGenerationModelSelection.instanceId;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const textGenerationModelInstanceEntries = providerInstanceEntriesFor(
    textGenerationProviders,
    settings,
    target?.projectId ?? null,
  );
  const hasTextGenerationProvider = textGenerationModelInstanceEntries.some(
    (entry) => entry.enabled && entry.isAvailable,
  );
  const textGenInstanceEntry = textGenerationModelInstanceEntries.find(
    (entry) => entry.instanceId === textGenInstanceId,
  );
  const textGenProvider: ProviderDriverKind =
    textGenInstanceEntry?.driverKind ?? DEFAULT_DRIVER_KIND;
  const textGenerationModelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    textGenerationProviders,
    textGenInstanceId,
    textGenModel,
  );
  const isTextGenerationModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const textGenerationModelDisabledReason = useScopedModelDisabledReason(
    settings,
    textGenerationModelInstanceEntries,
  );
  const mixedAddProjectBaseDirectory = useScopedSettingsMixed(["addProjectBaseDirectory"]);
  const mixedTextGenerationModel = useScopedSettingsMixed(["textGenerationModelSelection"]);

  const extraNewThreadRows = (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["addProjectBaseDirectory"]}
        {...searchableSetting("add-project-starts-in")}
        description="The Add folder browser searches this after the parents of registered projects. Leave empty to search your home folder."
        resetAction={
          settings.addProjectBaseDirectory !== DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory ? (
            <SettingResetButton
              label="add project base directory"
              onClick={() =>
                updateSettings({
                  addProjectBaseDirectory: DEFAULT_UNIFIED_SETTINGS.addProjectBaseDirectory,
                })
              }
            />
          ) : null
        }
        control={
          <DraftInput
            size="compact"
            className="w-full sm:w-72"
            value={mixedAddProjectBaseDirectory ? "" : settings.addProjectBaseDirectory}
            onCommit={(next) => updateSettings({ addProjectBaseDirectory: next })}
            normalizeDraft={resolvePastedPath}
            placeholder={mixedAddProjectBaseDirectory ? "Mixed" : "~/"}
            spellCheck={false}
            aria-label="Add project base directory"
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["hostFolderCloneLayout"]}
        {...searchableSetting("host-folder-clone-layout")}
        description="Clones go to github.com/owner/repo under the folder above."
        resetAction={
          settings.hostFolderCloneLayout !== DEFAULT_UNIFIED_SETTINGS.hostFolderCloneLayout ? (
            <SettingResetButton
              label="clone into host folders"
              onClick={() =>
                updateSettings({
                  hostFolderCloneLayout: DEFAULT_UNIFIED_SETTINGS.hostFolderCloneLayout,
                })
              }
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["hostFolderCloneLayout"]}
            checked={settings.hostFolderCloneLayout}
            onCheckedChange={(checked) =>
              updateSettings({ hostFolderCloneLayout: Boolean(checked) })
            }
            aria-label="Clone into host folders"
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["responseStreamingMode"]}
        {...searchableSetting("response-streaming")}
        description="On streams a reply paragraph by paragraph. Off shows the whole reply, and any reasoning text, at the end."
        resetAction={
          settings.responseStreamingMode !== DEFAULT_UNIFIED_SETTINGS.responseStreamingMode ? (
            <SettingResetButton
              label="response streaming"
              onClick={() =>
                updateSettings({
                  responseStreamingMode: DEFAULT_UNIFIED_SETTINGS.responseStreamingMode,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={
              mixedResponseStreamingMode ? false : settings.responseStreamingMode === "paragraph"
            }
            onCheckedChange={(checked) =>
              updateSettings({ responseStreamingMode: checked ? "paragraph" : "turn" })
            }
            aria-label="Response streaming"
          />
        }
      />
    </>
  );

  return (
    <SettingsPageContainer>
      <ProjectDefaultsSettings category="general" extraRows={extraNewThreadRows} />

      <SettingsSection id="stopped-threads" title="Stopped threads">
        <HoldAgentMessagesAfterStopRow />
      </SettingsSection>

      <SettingsSection id="load" title="Load">
        <SettingsRow
          serverScoped
          {...searchableSetting("hold-new-subagents-under-load")}
          description={`New sub-agents wait while the ceiling is reached or memory is short. Runs you start always start. ${
            settings.concurrentRuns === "auto"
              ? "Auto picks a ceiling from installed memory."
              : `The ceiling is ${settings.concurrentRuns} runs.`
          } ${activeRunCount} ${activeRunCount === 1 ? "run is" : "runs are"} active.`}
          settingKeys={["holdNewSubagentsUnderLoad", "concurrentRuns"]}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={concurrentRunsValue}
                onValueChange={(value) => {
                  if (value === "auto") {
                    updateSettings({ concurrentRuns: "auto" });
                    return;
                  }
                  const parsed = Number(value);
                  if (Number.isInteger(parsed)) {
                    updateSettings({
                      concurrentRuns: Math.min(
                        MAX_CONCURRENT_RUNS,
                        Math.max(MIN_CONCURRENT_RUNS, parsed),
                      ),
                    });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-32" aria-label="Concurrent runs">
                  <SelectValue>
                    {settings.concurrentRuns === "auto"
                      ? "Auto"
                      : `${settings.concurrentRuns} runs`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="auto">
                    Auto
                  </SelectItem>
                  {Array.from(
                    { length: MAX_CONCURRENT_RUNS - MIN_CONCURRENT_RUNS + 1 },
                    (_, index) => MIN_CONCURRENT_RUNS + index,
                  ).map((runs) => (
                    <SelectItem hideIndicator key={runs} value={String(runs)}>
                      {runs} {runs === 1 ? "run" : "runs"}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <ScopedSwitch
                settingKeys={["holdNewSubagentsUnderLoad"]}
                checked={settings.holdNewSubagentsUnderLoad}
                onCheckedChange={(checked) =>
                  updateSettings({ holdNewSubagentsUnderLoad: Boolean(checked) })
                }
                aria-label="Hold new sub-agents under load"
              />
            </div>
          }
        />
        <AgentMemoryLimitRow />
        <AgentMemoryPressureRow />
        <SettingsRow
          serverScoped
          {...searchableSetting("release-idle-agent-sessions")}
          description="Free an idle agent's memory after this long. The next message resumes the conversation where it stopped. Providers that cannot resume keep their session for 30 minutes."
          settingKeys={["releaseIdleAgentSessionsAfter"]}
          resetAction={
            releaseIdleMinutes !==
            Math.round(Duration.toMillis(DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER) / 60_000) ? (
              <SettingResetButton
                label="release idle agent sessions"
                onClick={() =>
                  updateSettings({
                    releaseIdleAgentSessionsAfter: DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={String(releaseIdleMinutes)}
              onValueChange={(value) => {
                const minutes = Number(value);
                if (Number.isInteger(minutes)) {
                  updateSettings({ releaseIdleAgentSessionsAfter: Duration.minutes(minutes) });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-32"
                aria-label="Release idle agent sessions after"
              >
                <SelectValue>
                  {releaseIdleMinutes} {releaseIdleMinutes === 1 ? "minute" : "minutes"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {releaseIdleMinuteOptions.map((minutes) => (
                  <SelectItem hideIndicator key={minutes} value={String(minutes)}>
                    {minutes} minutes
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection id="usage-limits" title="Usage limits">
        <SettingsRow
          serverScoped
          {...searchableSetting("auto-resume-limited-threads")}
          description="Automatically resume threads when their usage limits reset. You can cancel auto-resume in each thread."
          settingKeys={["autoResumeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["autoResumeLimitedThreads"]}
              checked={settings.autoResumeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ autoResumeLimitedThreads: Boolean(checked) })
              }
              aria-label="Resume after usage limits"
            />
          }
        />
        <SettingsRow
          serverScoped
          {...searchableSetting("snooze-limited-threads")}
          description="Hold usage-limit stops until reset. Pair with resume to continue when it returns."
          settingKeys={["snoozeLimitedThreads"]}
          control={
            <ScopedSwitch
              settingKeys={["snoozeLimitedThreads"]}
              checked={settings.snoozeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ snoozeLimitedThreads: Boolean(checked) })
              }
              aria-label="Hold until limits reset"
            />
          }
        />
        <HoldUnlimitedThreadsRow />
        {!isProjectScope ? <SnoozePresetsRow /> : null}
      </SettingsSection>

      {hasServerTargets ? (
        <SettingsSection id="auto-settle" title="Auto-close">
          <SettingsRow
            serverScoped
            settingKeys={["sidebarAutoSettleOnMerge"]}
            {...searchableSetting("auto-settle-merged-threads")}
            description="Close a thread when its pull request merges. While this or inactivity auto-close is on, a closed pull request closes its thread too."
            resetAction={
              settings.sidebarAutoSettleOnMerge !==
              DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge ? (
                <SettingResetButton
                  label="auto-close on merge"
                  onClick={() =>
                    updateSettings({
                      sidebarAutoSettleOnMerge: DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleOnMerge,
                    })
                  }
                />
              ) : null
            }
            control={
              <ScopedSwitch
                settingKeys={["sidebarAutoSettleOnMerge"]}
                checked={settings.sidebarAutoSettleOnMerge}
                onCheckedChange={(checked) =>
                  updateSettings({ sidebarAutoSettleOnMerge: Boolean(checked) })
                }
                aria-label="Auto-close merged threads"
              />
            }
          />

          <SettingsRow
            serverScoped
            settingKeys={["sidebarAutoSettleAfterDays"]}
            {...searchableSetting("auto-settle-inactive-threads")}
            description="Sidebar threads with no activity for this long close automatically. Any new activity brings a thread back."
            resetAction={
              settings.sidebarAutoSettleAfterDays !==
              DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ? (
                <SettingResetButton
                  label="auto-close"
                  onClick={() =>
                    updateSettings({
                      sidebarAutoSettleAfterDays:
                        DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays,
                    })
                  }
                />
              ) : null
            }
            control={
              <div className="flex items-center gap-2">
                <AutoSettleDaysStepper
                  value={settings.sidebarAutoSettleAfterDays ?? AUTO_SETTLE_DEFAULT_DAYS}
                  disabled={settings.sidebarAutoSettleAfterDays === null}
                  onCommit={(days) => updateSettings({ sidebarAutoSettleAfterDays: days })}
                />
                <ScopedSwitch
                  settingKeys={["sidebarAutoSettleAfterDays"]}
                  checked={settings.sidebarAutoSettleAfterDays !== null}
                  onCheckedChange={(checked) =>
                    updateSettings({
                      sidebarAutoSettleAfterDays: checked ? AUTO_SETTLE_DEFAULT_DAYS : null,
                    })
                  }
                  aria-label="Auto-close inactive threads"
                />
              </div>
            }
          />
          {settings.sidebarAutoSettleAfterDays !== null && supportsAutoSettlementScope ? (
            <SettingsRow
              serverScoped
              settingKeys={["sidebarAutoSettleKeepPullRequests"]}
              title="Keep threads with a PR"
              description="Inactivity does not close threads with a pull request. Merge and close still do."
              control={
                <ScopedSwitch
                  settingKeys={["sidebarAutoSettleKeepPullRequests"]}
                  checked={settings.sidebarAutoSettleKeepPullRequests}
                  onCheckedChange={(checked) =>
                    updateSettings({ sidebarAutoSettleKeepPullRequests: checked })
                  }
                  aria-label="Keep threads with a PR"
                />
              }
            />
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection id="text-generation" title="Text generation">
        <SettingsRow
          serverScoped
          settingKeys={["textGenerationModelSelection"]}
          {...searchableSetting("text-generation-model")}
          description="Used for thread titles and other generated text on connected devices with this provider. Source control can override it."
          resetAction={
            hasServerTargets && isTextGenerationModelDirty ? (
              <SettingResetButton
                label="text generation model"
                onClick={() =>
                  updateSettings({
                    textGenerationModelSelection:
                      DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                    textGenerationModelSelectionExplicit: false,
                  })
                }
              />
            ) : null
          }
          control={
            !hasServerTargets ? (
              <span className="text-sm text-muted-foreground">
                Connect an environment to choose its text generation model.
              </span>
            ) : !hasTextGenerationProvider ? (
              <span className="text-sm text-muted-foreground">
                No text generation providers available.
              </span>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={textGenInstanceId}
                  model={textGenModel}
                  lockedProvider={null}
                  instanceEntries={textGenerationModelInstanceEntries}
                  modelOptionsByInstance={textGenerationModelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  {...(mixedTextGenerationModel ? { triggerLabel: "Mixed" } : {})}
                  getModelDisabledReason={textGenerationModelDisabledReason}
                  {...(environmentId
                    ? {
                        onOpenProviderSetup: (instanceId: ProviderInstanceId) => {
                          void navigate({
                            to: "/settings/providers",
                            search: { environmentId, instanceId },
                          });
                        },
                      }
                    : {})}
                  onInstanceModelChange={(instanceId, model) => {
                    const reason = textGenerationModelDisabledReason(instanceId, model);
                    if (reason) {
                      toastManager.add({
                        type: "error",
                        title: "Text generation model not saved",
                        description: reason,
                      });
                      return;
                    }
                    updateSettings({
                      textGenerationModelSelection: resolveAppModelSelectionState(
                        {
                          ...settings,
                          textGenerationModelSelection: createModelSelection(instanceId, model),
                        },
                        textGenerationProviders,
                      ),
                    });
                  }}
                />
                {textGenInstanceEntry ? (
                  <TraitsPicker
                    provider={textGenProvider}
                    models={textGenInstanceEntry?.models ?? []}
                    model={textGenModel}
                    modelOptions={textGenModelOptions}
                    allowPromptInjectedEffort={false}
                    planModeEnabled={
                      settings.planModeEnabled || selectsPlanAgent(textGenModelOptions)
                    }
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(nextOptions) => {
                      updateSettings({
                        textGenerationModelSelection: resolveAppModelSelectionState(
                          {
                            ...settings,
                            textGenerationModelSelection: createModelSelection(
                              textGenInstanceId,
                              textGenModel,
                              nextOptions,
                            ),
                          },
                          textGenerationProviders,
                        ),
                      });
                    }}
                  />
                ) : null}
              </div>
            )
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["textGenerationFallback"]}
          {...searchableSetting("text-generation-fallback")}
          description="Where background writing goes when its model cannot run. Local models only never uses a cloud provider and fails when no local model is ready."
          resetAction={
            settings.textGenerationFallback !== DEFAULT_UNIFIED_SETTINGS.textGenerationFallback ? (
              <SettingResetButton
                label="text generation fallback"
                onClick={() =>
                  updateSettings({
                    textGenerationFallback: DEFAULT_UNIFIED_SETTINGS.textGenerationFallback,
                  })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.textGenerationFallback}
              onValueChange={(value) => {
                if (value === "local" || value === "any" || value === "none") {
                  updateSettings({ textGenerationFallback: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Fallback">
                <SelectValue>
                  {(value: TextGenerationFallback) => TEXT_GENERATION_FALLBACK_LABELS[value]}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {TEXT_GENERATION_FALLBACKS.map((value) => (
                  <SelectItem key={value} hideIndicator value={value}>
                    {TEXT_GENERATION_FALLBACK_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <ThreadTitleInstructionsSettings />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const TEXT_GENERATION_FALLBACKS = ["any", "local", "none"] as const;
const TEXT_GENERATION_FALLBACK_LABELS: Record<TextGenerationFallback, string> = {
  local: "Local models only",
  any: "Any provider",
  none: "Don't fall back",
};

export function MaintenanceSettingsPanel() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment, connectedEnvironments } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const hasServerTargets = connectedEnvironments.length > 0;

  return (
    <SettingsPageContainer>
      <Houston1ImportSection />
      <Houston1CleanupRow />
      <SettingsSection id="updates" title="Updates">
        <SettingsRow
          serverScoped
          settingKeys={["enableProviderUpdateChecks"]}
          {...searchableSetting("provider-update-checks")}
          description="Check installed provider CLIs for newer available versions and fetch model catalog updates. When off, new models may not appear."
          resetAction={
            settings.enableProviderUpdateChecks !==
            DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks ? (
              <SettingResetButton
                label="provider update checks"
                onClick={() =>
                  updateSettings({
                    enableProviderUpdateChecks: DEFAULT_UNIFIED_SETTINGS.enableProviderUpdateChecks,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["enableProviderUpdateChecks"]}
              checked={settings.enableProviderUpdateChecks}
              onCheckedChange={(checked) =>
                updateSettings({ enableProviderUpdateChecks: Boolean(checked) })
              }
              aria-label="Check provider versions"
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["autoUpdateProviders"]}
          {...searchableSetting("provider-auto-update")}
          description="Install new versions of every provider CLI Houston can update, when no run is using that provider. Each provider can also opt in on its own settings page. Needs provider update checks on."
          resetAction={
            settings.autoUpdateProviders !== DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders ? (
              <SettingResetButton
                label="automatic provider updates"
                onClick={() =>
                  updateSettings({
                    autoUpdateProviders: DEFAULT_UNIFIED_SETTINGS.autoUpdateProviders,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["autoUpdateProviders"]}
              checked={settings.autoUpdateProviders}
              disabled={isAutoUpdateAllLocked(settings)}
              onCheckedChange={(checked) =>
                updateSettings({ autoUpdateProviders: Boolean(checked) })
              }
              aria-label="Update provider CLIs automatically"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("continue-threads-after-server-update")}
          serverScoped
          settingKeys={["continueThreadsAfterServerUpdate"]}
          description="On the selected environments, automatically resume threads interrupted by an update, crash, or machine restart, or by an agent process exiting during awaited background work."
          status={
            !hasServerTargets
              ? "All selected connected environments must support restart continuation."
              : undefined
          }
          resetAction={
            hasServerTargets &&
            settings.continueThreadsAfterServerUpdate !==
              DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate ? (
              <SettingResetButton
                label="continue threads after restarts"
                onClick={() =>
                  updateSettings({
                    continueThreadsAfterServerUpdate:
                      DEFAULT_UNIFIED_SETTINGS.continueThreadsAfterServerUpdate,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["continueThreadsAfterServerUpdate"]}
              checked={settings.continueThreadsAfterServerUpdate}
              disabled={!hasServerTargets}
              onCheckedChange={(checked) =>
                updateSettings({ continueThreadsAfterServerUpdate: Boolean(checked) })
              }
              aria-label="Continue threads after restarts"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("keep-awake-while-agents-work")}
          serverScoped
          settingKeys={["keepAwakeWhileAgentsWork"]}
          description="Keep the computer from sleeping while agents are working. Linux and Windows only; closing a laptop lid still sleeps it."
          status={!hasServerTargets ? "Needs a connected environment." : undefined}
          resetAction={
            hasServerTargets &&
            settings.keepAwakeWhileAgentsWork !==
              DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork ? (
              <SettingResetButton
                label="keep awake while agents work"
                onClick={() =>
                  updateSettings({
                    keepAwakeWhileAgentsWork: DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork,
                  })
                }
              />
            ) : null
          }
          control={
            <ScopedSwitch
              settingKeys={["keepAwakeWhileAgentsWork"]}
              checked={settings.keepAwakeWhileAgentsWork}
              disabled={!hasServerTargets}
              onCheckedChange={(checked) =>
                updateSettings({ keepAwakeWhileAgentsWork: Boolean(checked) })
              }
              aria-label="Keep awake while agents work"
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="background" title="Background activity">
        <BackgroundActivitySettingsRow />
        <GitFetchIntervalRow />
      </SettingsSection>

      <StorageCleanupSections
        extraRows={
          <SettingsRow
            {...searchableSetting("diagnostics")}
            description="Live processes, resource history, failures, slow spans and logs."
            control={
              <Button
                render={
                  <Link
                    to="/settings/diagnostics"
                    search={{ machine: environmentId ?? undefined }}
                  />
                }
                size="sm"
                variant="ghost"
              >
                Open
              </Button>
            }
          />
        }
      />
    </SettingsPageContainer>
  );
}

export function AboutSettingsPanel() {
  const primaryPolicy = usePrimaryManagedPolicy();
  const telemetryOff = managedTelemetryOffMessage(primaryPolicy);
  return (
    <SettingsPageContainer>
      <SettingsSection id="about" title="App">
        {primaryPolicy ? (
          <SettingsRow
            title="Organization"
            description={`This environment is managed by ${primaryPolicy.organization}. Some settings and features follow its policy.`}
            control={
              primaryPolicy.supportUrl ? (
                <Button
                  render={
                    <a href={primaryPolicy.supportUrl} target="_blank" rel="noreferrer noopener" />
                  }
                  size="sm"
                  variant="outline"
                >
                  Get help
                </Button>
              ) : null
            }
          />
        ) : null}
        {isDesktopHost ? (
          <AboutVersionSection />
        ) : (
          <SettingsRow
            id={searchableSetting("app-version").id}
            title={<AboutVersionTitle />}
            description="Current version of the application."
          />
        )}
        <AboutInviteRow />
      </SettingsSection>

      <SettingsSection id="legal" title="Legal">
        <SettingsRow
          {...searchableSetting("open-source-licenses")}
          description="Notices for dependencies, assets, and optional tools used by Houston."
          control={
            <div className="flex items-center gap-1">
              <Button
                render={<Link to="/settings/open-source-licenses" />}
                size="sm"
                variant="ghost"
                inset="start"
              >
                View
              </Button>
              <Button
                render={<Link to="/settings/open-source-licenses" />}
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Open source licenses"
              >
                <ChevronRightIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
