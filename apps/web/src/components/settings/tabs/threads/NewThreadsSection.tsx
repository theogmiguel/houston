import { useT } from "../../../../i18n/useT";
import { searchableSetting } from "../../settingsSearch";
import { DEFAULT_SERVER_SETTINGS } from "@houston-app/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { resolvePastedPath } from "@houston-app/shared/path";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../../useScopedSettings";
import { useSettingsScope } from "../../SettingsScopeContext";
import {
  WorktreeSubmodulesRow,
  AutoPullRow,
  DefaultModelRow,
  DefaultPermissionsRow,
  DefaultWorkspaceRow,
  FallbackModelRow,
} from "../../ProjectDefaultsSettings";
import { CheckIcon, MinusIcon } from "lucide-react";
import { DraftInput } from "../../../ui/draft-input";
import { Toggle } from "../../../ui/toggle";
import { ToggleValue } from "./ValueSelect";
import { SettingResetButton } from "../../settingsLayout";
import { AgentDeviceAccess } from "../../IntegrationsSettings";
import { WorktreesDirectoryRow } from "../../StorageSettings";
import { BranchNamingAdvancedSettings, WorktreeBranchNamingRow } from "../../BranchNamingSettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";

function AddProjectDirectoryRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixedAddProjectBaseDirectory = useScopedSettingsMixed(["addProjectBaseDirectory"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["addProjectBaseDirectory"]}
      {...searchableSetting("add-project-starts-in")}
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
          placeholder={mixedAddProjectBaseDirectory ? t("Mixed") : "~/"}
          spellCheck={false}
          aria-label={t("Add project base directory")}
        />
      }
    />
  );
}

function HostFolderCloneRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["hostFolderCloneLayout"]);
  return (
    <OptionRow
      serverScoped
      settingKeys={["hostFolderCloneLayout"]}
      {...searchableSetting("host-folder-clone-layout")}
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
        <ToggleValue
          label="Clone into host folders"
          mixed={mixed}
          checked={settings.hostFolderCloneLayout}
          onChange={(checked) => updateSettings({ hostFolderCloneLayout: checked })}
        />
      }
    />
  );
}

function StartFromRemoteRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["newWorktreesStartFromOrigin"]);
  const { target } = useSettingsScope();
  // Only a new worktree has a branch to start from.
  if (target !== null && settings.defaultThreadEnvMode === "local") return null;
  return (
    <OptionRow
      serverScoped
      settingKeys={["newWorktreesStartFromOrigin"]}
      {...searchableSetting("start-from-origin")}
      resetAction={
        settings.newWorktreesStartFromOrigin !==
        DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin ? (
          <SettingResetButton
            label="new worktrees start from remote"
            onClick={() =>
              updateSettings({
                newWorktreesStartFromOrigin: DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin,
              })
            }
          />
        ) : null
      }
      control={
        <ToggleValue
          label="Start worktrees from"
          labels={["Remote branch", "Local branch"]}
          mixed={mixed}
          checked={settings.newWorktreesStartFromOrigin}
          onChange={(checked) => updateSettings({ newWorktreesStartFromOrigin: checked })}
        />
      }
    />
  );
}

/** One agent tool: pressed while new sessions get it. */
function ToolToggle({
  label,
  name,
  pressed,
  mixed,
  disabled = false,
  onPressedChange,
}: {
  readonly label: string;
  readonly name: string;
  readonly pressed: boolean;
  readonly mixed: boolean;
  readonly disabled?: boolean;
  readonly onPressedChange: (pressed: boolean) => void;
}) {
  const t = useT();
  return (
    <Toggle
      variant="outline"
      size="compact"
      aria-label={t(name)}
      {...(mixed ? { "aria-description": t("Mixed across selected machines") } : {})}
      pressed={!mixed && pressed}
      disabled={disabled}
      onPressedChange={onPressedChange}
    >
      {mixed ? <MinusIcon /> : pressed ? <CheckIcon /> : null}
      {t(label)}
    </Toggle>
  );
}

/** Which shared tools a new agent session gets: the browser and the devices. */
function AgentToolsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const browserMixed = useScopedSettingsMixed(["enableAgentBrowserAccess"]);
  const deviceMixed = useScopedSettingsMixed(["enableAgentDeviceAccess"]);
  const changed =
    settings.enableAgentBrowserAccess !== DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess ||
    settings.enableAgentDeviceAccess !== DEFAULT_SERVER_SETTINGS.enableAgentDeviceAccess;
  return (
    <AgentDeviceAccess
      render={(devices) => (
        <OptionRow
          {...searchableSetting("agent-browser-access")}
          serverScoped
          settingKeys={["enableAgentBrowserAccess", "enableAgentDeviceAccess"]}
          resetAction={
            changed ? (
              <SettingResetButton
                label="agent tools"
                onClick={() =>
                  updateSettings({
                    enableAgentBrowserAccess: DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess,
                    enableAgentDeviceAccess: DEFAULT_SERVER_SETTINGS.enableAgentDeviceAccess,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-1">
              {devices.status}
              <ToolToggle
                label="Browser"
                name="Agent browser access"
                mixed={browserMixed}
                pressed={settings.enableAgentBrowserAccess}
                onPressedChange={(enabled) => updateSettings({ enableAgentBrowserAccess: enabled })}
              />
              <ToolToggle
                label="Devices"
                name="Agent device access"
                mixed={deviceMixed}
                pressed={devices.checked}
                disabled={devices.disabled}
                onPressedChange={devices.onChange}
              />
            </div>
          }
        />
      )}
    />
  );
}

function ProjectDetailsRow() {
  const { scope } = useSettingsScope();
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;
  return <LinkRow label="Project details" to="/settings/projects" projectVisible />;
}

export function NewThreadsSection() {
  const { scope } = useSettingsScope();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  return (
    <TabSection id="new-threads">
      <DefaultModelRow />
      <FallbackModelRow />
      <DefaultWorkspaceRow />
      <StartFromRemoteRow />
      <DefaultPermissionsRow />
      <AgentToolsRow />
      <MoreRows
        targetIds={[
          "worktree-submodules",
          "storage-worktrees-location",
          "worktree-branch-naming",
          "automatic-pull",
          "add-project-starts-in",
          "host-folder-clone-layout",
        ]}
      >
        <WorktreeSubmodulesRow />
        {isProjectScope ? null : <WorktreesDirectoryRow />}
        <WorktreeBranchNamingRow />
        <BranchNamingAdvancedSettings />
        <AutoPullRow />
        <AddProjectDirectoryRow />
        <HostFolderCloneRow />
      </MoreRows>
      <ProjectDetailsRow />
    </TabSection>
  );
}
