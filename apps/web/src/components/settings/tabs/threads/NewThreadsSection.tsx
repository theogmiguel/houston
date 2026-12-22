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
import { DraftInput } from "../../../ui/draft-input";
import { ScopedSwitch } from "../../ScopedSwitch";
import { SettingResetButton } from "../../settingsLayout";
import { AgentDeviceAccess } from "../../IntegrationsSettings";
import { WorktreesDirectoryRow } from "../../StorageSettings";
import { BranchNamingAdvancedSettings, WorktreeBranchNamingRow } from "../../BranchNamingSettings";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { MoreRows } from "../../shell/MoreRows";

function AddProjectDirectoryRow() {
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
          placeholder={mixedAddProjectBaseDirectory ? "Mixed" : "~/"}
          spellCheck={false}
          aria-label="Add project base directory"
        />
      }
    />
  );
}

function HostFolderCloneRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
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
        <ScopedSwitch
          settingKeys={["hostFolderCloneLayout"]}
          checked={settings.hostFolderCloneLayout}
          onCheckedChange={(checked) => updateSettings({ hostFolderCloneLayout: Boolean(checked) })}
          aria-label="Clone into host folders"
        />
      }
    />
  );
}

function StartFromRemoteRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      settingKeys={["newWorktreesStartFromOrigin"]}
      {...searchableSetting("start-from-origin")}
      title="Start from remote"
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
        <ScopedSwitch
          settingKeys={["newWorktreesStartFromOrigin"]}
          checked={settings.newWorktreesStartFromOrigin}
          onCheckedChange={(checked) =>
            updateSettings({ newWorktreesStartFromOrigin: Boolean(checked) })
          }
          aria-label="Start from remote"
        />
      }
    />
  );
}

/** Which shared tools a new agent session gets: the browser and the devices. */
function AgentToolsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const browserChanged =
    settings.enableAgentBrowserAccess !== DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess;
  return (
    <AgentDeviceAccess
      render={(deviceAccess) => (
        <OptionRow
          {...searchableSetting("agent-browser-access")}
          serverScoped
          settingKeys={["enableAgentBrowserAccess", "enableAgentDeviceAccess"]}
          resetAction={
            browserChanged ? (
              <SettingResetButton
                label="default browser access"
                onClick={() =>
                  updateSettings({
                    enableAgentBrowserAccess: DEFAULT_SERVER_SETTINGS.enableAgentBrowserAccess,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-2 text-muted-foreground">
                Browser
                <ScopedSwitch
                  settingKeys={["enableAgentBrowserAccess"]}
                  aria-label="Agent browser access"
                  checked={settings.enableAgentBrowserAccess}
                  onCheckedChange={(enabled) =>
                    updateSettings({ enableAgentBrowserAccess: enabled })
                  }
                />
              </span>
              <span className="flex items-center gap-2 text-muted-foreground">
                Devices
                {deviceAccess}
              </span>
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
