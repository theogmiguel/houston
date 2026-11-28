import { Link } from "@tanstack/react-router";
import { ToolCallVisibility } from "@houston-app/contracts/settings";
import * as Schema from "effect/Schema";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { ComposerFeaturesSection } from "./SettingsPanels";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useBots } from "../../state/bots";
import { usePrimaryEnvironmentId } from "../../state/environments";

/** Optional features that are off by default. */
export function LabsSettingsPanel() {
  return (
    <SettingsPageContainer>
      <p className="px-1 text-sm text-muted-foreground max-phone:px-0 max-phone:text-body">
        Optional features, each off unless you turn it on. Some are experiments that may change or
        disappear.
      </p>
      <SettingsSection id="labs-environments" title="Environments">
        <LinkedEnvironmentsRow />
        <SimlockHostsRow />
      </SettingsSection>
      <SettingsSection id="labs-chat" title="Chat">
        <PromptSuggestionsRow />
        <ToolCallVisibilityRow />
      </SettingsSection>
      <SettingsSection id="labs-bots" title="Bots">
        <BotsRow />
      </SettingsSection>
      <ComposerFeaturesSection />
    </SettingsPageContainer>
  );
}

export function BotsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentId = usePrimaryEnvironmentId();
  const bots = useBots(environmentId);
  const stopping = bots.data?.stopping ?? 0;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("labs-bots")}
      settingKeys={["botsEnabled"]}
      description={
        <>
          Give Houston named agents with standing instructions, ask them from the quick composer,
          and see how their runs ended. Off, no bot surface or request is available. A bot needs a
          Claude account.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["botsEnabled"]}
          checked={settings.botsEnabled}
          onCheckedChange={(checked) => updateSettings({ botsEnabled: Boolean(checked) })}
          aria-label="Bots"
        />
      }
    >
      {stopping > 0 ? (
        <p className="text-xs text-muted-foreground" role="status">
          Stopping {stopping} bot run{stopping === 1 ? "" : "s"}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function LinkedEnvironmentsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("linked-environments-beta")}
      settingKeys={["linkedEnvironmentsEnabled"]}
      description={
        <>
          Let agents here work on your other machines, and theirs here. Turn it on for each machine,
          then link them in{" "}
          <Link to="/settings/connections" className="underline underline-offset-2">
            Connections
          </Link>
          . While it is off, nothing new starts over a link; tasks already running finish.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["linkedEnvironmentsEnabled"]}
          checked={settings.linkedEnvironmentsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ linkedEnvironmentsEnabled: Boolean(checked) })
          }
          aria-label="Linked environments"
        />
      }
    />
  );
}

function PromptSuggestionsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("prompt-suggestions-beta")}
      settingKeys={["promptSuggestionsEnabled"]}
      description="Show a predicted next message in the empty composer after a Claude or Codex turn. Tab uses it. Each is an extra cached request on your plan. Needs Codex 0.165+. Claude threads update on restart."
      control={
        <ScopedSwitch
          settingKeys={["promptSuggestionsEnabled"]}
          checked={settings.promptSuggestionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ promptSuggestionsEnabled: Boolean(checked) })
          }
          aria-label="Suggest next prompt"
        />
      }
    />
  );
}

function SimlockHostsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("simlock-hosts")}
      settingKeys={["simlockDeviceHostsEnabled"]}
      description={
        <>
          Let the Device panel lease simulators and emulators from your own{" "}
          <a
            href="https://incubator.callstack.com/simlock/"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Simlock
          </a>{" "}
          pool, added in{" "}
          <Link to="/settings/devices" className="underline underline-offset-2">
            Devices
          </Link>
          . An alpha that may change or break. Houston never installs Simlock.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["simlockDeviceHostsEnabled"]}
          checked={settings.simlockDeviceHostsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ simlockDeviceHostsEnabled: Boolean(checked) })
          }
          aria-label="Simlock device hosts"
        />
      }
    />
  );
}

const TOOL_CALL_VISIBILITY_LABELS: Record<ToolCallVisibility, string> = {
  showAll: "Show all",
  hideSuccessful: "Hide successful",
  hideAll: "Hide all",
  zen: "Zen",
};

const isToolCallVisibility = Schema.is(ToolCallVisibility);

function ToolCallVisibilityRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("tool-call-visibility")}
      description="Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show."
      control={
        <div className="w-full sm:w-40">
          <Select
            value={settings.toolCallVisibility}
            onValueChange={(value) => {
              if (isToolCallVisibility(value)) updateSettings({ toolCallVisibility: value });
            }}
          >
            <SelectTrigger size="sm" className="w-full min-w-0" aria-label="Tool calls in chat">
              <SelectValue>{TOOL_CALL_VISIBILITY_LABELS[settings.toolCallVisibility]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="showAll">Show all</SelectItem>
              <SelectItem value="hideSuccessful">Hide successful</SelectItem>
              <SelectItem value="hideAll">Hide all</SelectItem>
              <SelectItem value="zen">Zen</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}
