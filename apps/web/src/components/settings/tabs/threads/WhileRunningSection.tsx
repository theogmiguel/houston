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
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../useScopedSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import { scopedIdleCompaction } from "../../scopedSettings";
import { SnoozePresetsRow } from "../../SnoozePresetsSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Switch } from "../../../ui/switch";
import { Toggle, ToggleGroup } from "../../../ui/toggle-group";
import { ScopedSwitch } from "../../ScopedSwitch";
import { PolicyTooltip, SettingResetButton } from "../../settingsLayout";
import { searchableSetting } from "../../settingsSearch";
import { BackgroundActivitySettingsRow } from "../../BackgroundActivitySettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { MoreRows } from "../../shell/MoreRows";

const RELEASE_IDLE_SESSION_MINUTES = [5, 10, 30, 60] as const;

const AGENT_MEMORY_LIMIT_PRESETS = [2, 4, 6, 8, 12, 16, 24, 32, 64] as const;

function FollowUpRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("follow-up-behavior")}
      title={
        <span className="inline-flex items-center gap-1.5">
          {searchableSetting("follow-up-behavior").title}
          <PolicyTooltip label="Follow-up behavior details">
            What a message sent while the agent works does.
          </PolicyTooltip>
        </span>
      }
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
  );
}

function ReleaseIdleRow() {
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
        <Select
          value={String(releaseIdleMinutes)}
          onValueChange={(value) => {
            const minutes = Number(value);
            if (Number.isInteger(minutes)) {
              updateSettings({ releaseIdleAgentSessionsAfter: Duration.minutes(minutes) });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-32" aria-label="Release idle agent sessions after">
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
  );
}

function HoldSubagentsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const concurrentRunsValue = String(settings.concurrentRuns);
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("hold-new-subagents-under-load")}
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
                {settings.concurrentRuns === "auto" ? "Auto" : `${settings.concurrentRuns} runs`}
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
  );
}

function ContinueThreadsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments } = useSettingsScope();
  const hasServerTargets = connectedEnvironments.length > 0;
  return (
    <OptionRow
      {...searchableSetting("continue-threads-after-server-update")}
      serverScoped
      settingKeys={["continueThreadsAfterServerUpdate"]}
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
  );
}

function KeepAwakeRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments } = useSettingsScope();
  const hasServerTargets = connectedEnvironments.length > 0;
  return (
    <OptionRow
      {...searchableSetting("keep-awake-while-agents-work")}
      serverScoped
      settingKeys={["keepAwakeWhileAgentsWork"]}
      status={!hasServerTargets ? "Needs a connected environment." : undefined}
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
    <OptionRow
      serverScoped
      {...searchableSetting("agent-memory-limit")}
      status={statusText}
      settingKeys={["agentMemoryLimit"]}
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
    <OptionRow
      serverScoped
      {...searchableSetting("agent-memory-pressure-stop")}
      status={statusText}
      settingKeys={["agentMemoryPressureStop"]}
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

/** What a thread does at a usage limit: hold until it resets, resume then, or both. */
function UsageLimitRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("snooze-limited-threads")}
      settingKeys={["snoozeLimitedThreads", "autoResumeLimitedThreads"]}
      control={
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-2 text-muted-foreground">
            Hold
            <ScopedSwitch
              settingKeys={["snoozeLimitedThreads"]}
              checked={settings.snoozeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ snoozeLimitedThreads: Boolean(checked) })
              }
              aria-label="Hold until limits reset"
            />
          </span>
          <span className="flex items-center gap-2 text-muted-foreground">
            Resume
            <ScopedSwitch
              settingKeys={["autoResumeLimitedThreads"]}
              checked={settings.autoResumeLimitedThreads}
              onCheckedChange={(checked) =>
                updateSettings({ autoResumeLimitedThreads: Boolean(checked) })
              }
              aria-label="Resume after usage limits"
            />
          </span>
        </div>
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
        <AgentMemoryLimitRow />
        <AgentMemoryPressureRow />
        <CompactIdleThreadsRow />
        <ResponseStreamingRow />
        <ContinueThreadsRow />
      </MoreRows>
    </TabSection>
  );
}
