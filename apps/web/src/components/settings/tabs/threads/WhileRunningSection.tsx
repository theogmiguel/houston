import {
  IDLE_COMPACTION_MODES,
  globalIdleCompaction,
  AGENT_MEMORY_LIMIT_AUTO_GIB,
  type AgentMemoryLimit,
  type AgentMemoryLimitStatus,
  type AgentMemoryPressureStop,
  type AgentMemoryPressureStopStatus,
  MAX_AGENT_MEMORY_LIMIT_GIB,
  MIN_AGENT_MEMORY_LIMIT_GIB,
} from "@houston-app/contracts";
import {
  DEFAULT_RELEASE_IDLE_AGENT_SESSIONS_AFTER,
  DEFAULT_UNIFIED_SETTINGS,
  MAX_CONCURRENT_RUNS,
  MIN_CONCURRENT_RUNS,
} from "@houston-app/contracts/settings";
import * as Duration from "effect/Duration";
import { useT } from "../../../../i18n/useT";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../useScopedSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import { scopedIdleCompaction } from "../../scopedSettings";
import { SnoozePresetsRow } from "../../SnoozePresetsSettings";
import { SettingResetButton } from "../../settingsLayout";
import { searchableSetting } from "../../settingsSearch";
import { BackgroundActivitySettingsRow } from "../../BackgroundActivitySettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { MoreRows } from "../../shell/MoreRows";
import { ToggleValue, ValueSelect } from "./ValueSelect";

const RELEASE_IDLE_SESSION_MINUTES = [5, 10, 30, 60] as const;

const AGENT_MEMORY_LIMIT_PRESETS = [2, 4, 6, 8, 12, 16, 24, 32, 64] as const;

function FollowUpRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("follow-up-behavior")}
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
        <ValueSelect
          label="Messages sent mid-turn"
          value={settings.followUpBehavior}
          options={[
            { value: "steer", label: "Steer the agent" },
            { value: "queue", label: "Wait in the queue" },
          ]}
          onChange={(value) => updateSettings({ followUpBehavior: value })}
        />
      }
    />
  );
}

function ResponseStreamingRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedResponseStreamingMode = useScopedSettingsMixed(["responseStreamingMode"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["responseStreamingMode"]}
      {...searchableSetting("response-streaming")}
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
        <ValueSelect
          label="Response streaming"
          value={mixedResponseStreamingMode ? null : settings.responseStreamingMode}
          options={[
            { value: "paragraph", label: "By paragraph" },
            { value: "turn", label: "Whole turn" },
          ]}
          onChange={(value) => updateSettings({ responseStreamingMode: value })}
        />
      }
    />
  );
}

function ReleaseIdleRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const releaseIdleMinutes = Math.round(
    Duration.toMillis(settings.releaseIdleAgentSessionsAfter) / 60_000,
  );
  // A hand-edited value outside the presets still gets a matching item, so the Select shows it.
  const releaseIdleMinuteOptions = RELEASE_IDLE_SESSION_MINUTES.some(
    (minutes) => minutes === releaseIdleMinutes,
  )
    ? RELEASE_IDLE_SESSION_MINUTES
    : [...RELEASE_IDLE_SESSION_MINUTES, releaseIdleMinutes].sort((left, right) => left - right);
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("release-idle-agent-sessions")}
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
        <ValueSelect
          label="Free an idle agent's memory after"
          value={String(releaseIdleMinutes)}
          options={releaseIdleMinuteOptions.map((minutes) => ({
            value: String(minutes),
            label: minutes === 1 ? t("1 minute") : t("{count} minutes", { count: minutes }),
          }))}
          onChange={(value) =>
            updateSettings({ releaseIdleAgentSessionsAfter: Duration.minutes(Number(value)) })
          }
        />
      }
    />
  );
}

function HoldSubagentsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["holdNewSubagentsUnderLoad"]);
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("hold-new-subagents-under-load")}
      settingKeys={["holdNewSubagentsUnderLoad"]}
      resetAction={
        settings.holdNewSubagentsUnderLoad !==
        DEFAULT_UNIFIED_SETTINGS.holdNewSubagentsUnderLoad ? (
          <SettingResetButton
            label="new sub-agents under load"
            onClick={() =>
              updateSettings({
                holdNewSubagentsUnderLoad: DEFAULT_UNIFIED_SETTINGS.holdNewSubagentsUnderLoad,
              })
            }
          />
        ) : null
      }
      control={
        <ToggleValue
          label="New sub-agents under load"
          labels={["Wait", "Start at once"]}
          mixed={mixed}
          checked={settings.holdNewSubagentsUnderLoad}
          onChange={(checked) => updateSettings({ holdNewSubagentsUnderLoad: checked })}
        />
      }
    />
  );
}

function ConcurrentRunsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["concurrentRuns"]);
  return (
    <OptionRow
      serverScoped
      id="concurrent-runs"
      title="Concurrent runs"
      settingKeys={["concurrentRuns"]}
      resetAction={
        settings.concurrentRuns !== DEFAULT_UNIFIED_SETTINGS.concurrentRuns ? (
          <SettingResetButton
            label="concurrent runs"
            onClick={() =>
              updateSettings({ concurrentRuns: DEFAULT_UNIFIED_SETTINGS.concurrentRuns })
            }
          />
        ) : null
      }
      control={
        <ValueSelect
          label="Concurrent runs"
          value={mixed ? null : String(settings.concurrentRuns)}
          options={[
            { value: "auto", label: "Auto" },
            ...Array.from(
              { length: MAX_CONCURRENT_RUNS - MIN_CONCURRENT_RUNS + 1 },
              (_, index) => MIN_CONCURRENT_RUNS + index,
            ).map((runs) => ({
              value: String(runs),
              label: runs === 1 ? t("1 run") : t("{count} runs", { count: runs }),
            })),
          ]}
          onChange={(value) =>
            updateSettings({ concurrentRuns: value === "auto" ? "auto" : Number(value) })
          }
        />
      }
    />
  );
}

function ContinueThreadsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["continueThreadsAfterServerUpdate"]);
  const { connectedEnvironments } = useSettingsScope();
  const hasServerTargets = connectedEnvironments.length > 0;
  return (
    <OptionRow
      {...searchableSetting("continue-threads-after-server-update")}
      serverScoped
      settingKeys={["continueThreadsAfterServerUpdate"]}
      status={
        !hasServerTargets
          ? t("All selected connected environments must support restart continuation.")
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
        <ToggleValue
          label="Continue threads after restarts"
          mixed={mixed}
          checked={settings.continueThreadsAfterServerUpdate}
          disabled={!hasServerTargets}
          onChange={(checked) => updateSettings({ continueThreadsAfterServerUpdate: checked })}
        />
      }
    />
  );
}

function KeepAwakeRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["keepAwakeWhileAgentsWork"]);
  const { connectedEnvironments } = useSettingsScope();
  const hasServerTargets = connectedEnvironments.length > 0;
  return (
    <OptionRow
      {...searchableSetting("keep-awake-while-agents-work")}
      serverScoped
      settingKeys={["keepAwakeWhileAgentsWork"]}
      status={!hasServerTargets ? t("Needs a connected environment.") : undefined}
      resetAction={
        hasServerTargets &&
        settings.keepAwakeWhileAgentsWork !== DEFAULT_UNIFIED_SETTINGS.keepAwakeWhileAgentsWork ? (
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
        <ToggleValue
          label="Computer while agents work"
          labels={["Stays awake", "Can sleep"]}
          mixed={mixed}
          checked={settings.keepAwakeWhileAgentsWork}
          disabled={!hasServerTargets}
          onChange={(checked) => updateSettings({ keepAwakeWhileAgentsWork: checked })}
        />
      }
    />
  );
}

export function CompactIdleThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { targets } = useSettingsScope();
  const idleCompaction = scopedIdleCompaction(targets.length > 0 ? targets : [{ settings }]);

  return (
    <OptionRow
      serverScoped
      settingKeys={["idleCompaction", "compactIdleThreads"]}
      mixed={idleCompaction.mixed}
      {...searchableSetting("compact-idle-threads")}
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
        <ValueSelect
          label="Compact idle threads"
          value={idleCompaction.mixed ? null : globalIdleCompaction(settings)}
          options={IDLE_COMPACTION_MODES.map((mode) => ({
            value: mode.value,
            label: mode.label,
            // A server from before modes has only the on/off switch, so it cannot store "Never".
            disabled: mode.value === "off" && !idleCompaction.neverAvailable,
          }))}
          onChange={(value) => updateSettings({ idleCompaction: value })}
        />
      }
    />
  );
}

export function HoldAgentMessagesAfterStopRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["holdAgentMessagesAfterStop"]);

  return (
    <OptionRow
      serverScoped
      settingKeys={["holdAgentMessagesAfterStop"]}
      {...searchableSetting("hold-agent-messages-after-stop")}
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
        <ToggleValue
          label="Hold agent messages after Stop"
          mixed={mixed}
          checked={settings.holdAgentMessagesAfterStop}
          onChange={(checked) => updateSettings({ holdAgentMessagesAfterStop: checked })}
        />
      }
    />
  );
}

export function HoldUnlimitedThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["holdUnlimitedThreads"]);

  return (
    <OptionRow
      serverScoped
      {...searchableSetting("hold-unlimited-threads")}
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
        <ToggleValue
          label="Also hold threads that have not hit the limit"
          mixed={mixed}
          checked={settings.holdUnlimitedThreads}
          onChange={(checked) => updateSettings({ holdUnlimitedThreads: checked })}
        />
      }
    />
  );
}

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
  const t = useT();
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
    <OptionRow
      serverScoped
      {...searchableSetting("agent-memory-limit")}
      status={statusText && t(statusText)}
      settingKeys={["agentMemoryLimit"]}
      control={
        <ValueSelect
          label="Agent memory limit"
          value={String(value)}
          options={["auto" as const, "off" as const, ...options].map((limit) => ({
            value: String(limit),
            label:
              limit === "auto"
                ? t("Auto ({gib} GiB)", { gib: AGENT_MEMORY_LIMIT_AUTO_GIB })
                : agentMemoryLimitLabel(limit),
          }))}
          onChange={(next) => {
            if (next === "auto" || next === "off") {
              updateSettings({ agentMemoryLimit: next });
              return;
            }
            updateSettings({
              agentMemoryLimit: Math.min(
                MAX_AGENT_MEMORY_LIMIT_GIB,
                Math.max(MIN_AGENT_MEMORY_LIMIT_GIB, Number(next)),
              ),
            });
          }}
        />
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
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { environment } = useSettingsScope();
  const pressureStatus = environment?.serverConfig?.agentMemoryStatus?.pressureStop;
  const statusText = agentMemoryPressureStatusText(pressureStatus);
  const value = settings.agentMemoryPressureStop;
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("agent-memory-pressure-stop")}
      status={statusText && t(statusText)}
      settingKeys={["agentMemoryPressureStop"]}
      control={
        <ValueSelect
          label="Stop agents under memory pressure"
          value={value}
          options={[
            { value: "auto", label: "On" },
            { value: "off", label: "Off" },
          ]}
          onChange={(next) => updateSettings({ agentMemoryPressureStop: next })}
        />
      }
    />
  );
}

type UsageLimitChoice = "stop" | "hold" | "resume";

/** What a thread does at a usage limit: two settings read and written as one choice. */
function UsageLimitRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const keys = ["snoozeLimitedThreads", "autoResumeLimitedThreads"] as const;
  const mixed = useScopedSettingsMixed(keys);
  // Resuming implies waiting for the reset, so it reads as "Hold, then resume" either way.
  const choice: UsageLimitChoice = settings.autoResumeLimitedThreads
    ? "resume"
    : settings.snoozeLimitedThreads
      ? "hold"
      : "stop";
  const write = (next: UsageLimitChoice) =>
    updateSettings({
      snoozeLimitedThreads: next !== "stop",
      autoResumeLimitedThreads: next === "resume",
    });
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("snooze-limited-threads")}
      settingKeys={keys}
      resetAction={
        choice !== "stop" ? (
          <SettingResetButton label="at a usage limit" onClick={() => write("stop")} />
        ) : null
      }
      control={
        <ValueSelect
          label="At a usage limit"
          value={mixed ? null : choice}
          options={[
            { value: "stop", label: "Stop" },
            { value: "hold", label: "Hold until it resets" },
            { value: "resume", label: "Hold, then resume" },
          ]}
          onChange={write}
        />
      }
    />
  );
}

export function WhileRunningSection() {
  const { scope } = useSettingsScope();
  // A project can change only two of these, so they are not folded away under it.
  if (scope.kind === "project" || scope.kind === "checkout") {
    return (
      <TabSection id="while-running">
        <ResponseStreamingRow />
        <ContinueThreadsRow />
      </TabSection>
    );
  }
  return (
    <TabSection id="while-running">
      <FollowUpRow />
      <UsageLimitRow />
      <HoldSubagentsRow />
      <ReleaseIdleRow />
      <KeepAwakeRow />
      <MoreRows
        targetIds={[
          "hold-unlimited-threads",
          "snooze-options",
          "hold-agent-messages-after-stop",
          "background-activity",
          "concurrent-runs",
          "agent-memory-limit",
          "agent-memory-pressure-stop",
          "compact-idle-threads",
          "response-streaming",
          "continue-threads-after-server-update",
        ]}
      >
        <HoldUnlimitedThreadsRow />
        <SnoozePresetsRow />
        <HoldAgentMessagesAfterStopRow />
        <BackgroundActivitySettingsRow />
        <ConcurrentRunsRow />
        <AgentMemoryLimitRow />
        <AgentMemoryPressureRow />
        <CompactIdleThreadsRow />
        <ResponseStreamingRow />
        <ContinueThreadsRow />
      </MoreRows>
    </TabSection>
  );
}
