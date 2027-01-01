import { ChevronRightIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import * as Equal from "effect/Equal";
import { waitingNotificationMode } from "../../threadNotifications";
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
import { isDesktopHost } from "../../env";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
  useTheme,
} from "../../hooks/useTheme";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../state/managedPolicy";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { RESET_THREAD_DETAILS_ITEMS } from "../chat/threadDetailsItems";
import { Button, InlineButton } from "../ui/button";
import { showAnchoredCopySuccessToast } from "../ui/anchoredCopyToast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  getChangedBrowserSettingLabels,
  getChangedDisplaySettingLabels,
  getChangedTypographySettingLabels,
  hasChangedBackgroundActivitySettings,
} from "./SettingsPanels.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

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

/** The settings a default restore writes, exposed so a test can prove every row is covered. */
export function settingsRestoreDefaultsPatch() {
  return {
    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
    diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
    chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,
    privacyModeEnabled: DEFAULT_UNIFIED_SETTINGS.privacyModeEnabled,
    effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay,
    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
    autoLoadWebMedia: DEFAULT_UNIFIED_SETTINGS.autoLoadWebMedia,
    websiteIconsEnabled: DEFAULT_UNIFIED_SETTINGS.websiteIconsEnabled,
    language: DEFAULT_UNIFIED_SETTINGS.language,
    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
    notificationMode: DEFAULT_UNIFIED_SETTINGS.notificationMode,
    // Unset cannot be written back; "off" is what unset means at the defaults.
    waitingNotificationMode: "off" as const,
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
    ...(settings.autoLoadWebMedia !== DEFAULT_UNIFIED_SETTINGS.autoLoadWebMedia
      ? ["Load web images and media automatically"]
      : []),
    ...(settings.websiteIconsEnabled !== DEFAULT_UNIFIED_SETTINGS.websiteIconsEnabled
      ? ["Website icons"]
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
      ? ["Finished or failed"]
      : []),
    ...(settings.inAppNotificationsEnabled !== DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled
      ? ["While Houston has focus"]
      : []),
    ...(waitingNotificationMode(settings) !== "off" ? ["Question or approval"] : []),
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
