import { useT } from "../../../../i18n/useT";
import { searchableSetting } from "../../settingsSearch";
import { ToolCallVisibility } from "@houston-app/contracts/settings";
import * as Schema from "effect/Schema";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Switch } from "../../../ui/switch";
import { ScopedSwitch } from "../../ScopedSwitch";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";

function LinkedEnvironmentsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("linked-environments-beta")}
      settingKeys={["linkedEnvironmentsEnabled"]}
      control={
        <ScopedSwitch
          settingKeys={["linkedEnvironmentsEnabled"]}
          checked={settings.linkedEnvironmentsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ linkedEnvironmentsEnabled: Boolean(checked) })
          }
          aria-label={t("Linked environments")}
        />
      }
    />
  );
}

function PromptSuggestionsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("prompt-suggestions-beta")}
      settingKeys={["promptSuggestionsEnabled"]}
      control={
        <ScopedSwitch
          settingKeys={["promptSuggestionsEnabled"]}
          checked={settings.promptSuggestionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ promptSuggestionsEnabled: Boolean(checked) })
          }
          aria-label={t("Suggest next prompt")}
        />
      }
    />
  );
}

function SimlockHostsRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      serverScoped
      {...searchableSetting("simlock-hosts")}
      settingKeys={["simlockDeviceHostsEnabled"]}
      control={
        <ScopedSwitch
          settingKeys={["simlockDeviceHostsEnabled"]}
          checked={settings.simlockDeviceHostsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ simlockDeviceHostsEnabled: Boolean(checked) })
          }
          aria-label={t("Simlock device hosts")}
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
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("tool-call-visibility")}
      control={
        <div className="w-full sm:w-40">
          <Select
            value={settings.toolCallVisibility}
            onValueChange={(value) => {
              if (isToolCallVisibility(value)) updateSettings({ toolCallVisibility: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full min-w-0"
              aria-label={t("Tool calls in chat")}
            >
              <SelectValue>
                {t(TOOL_CALL_VISIBILITY_LABELS[settings.toolCallVisibility])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="showAll">{t("Show all")}</SelectItem>
              <SelectItem value="hideSuccessful">{t("Hide successful")}</SelectItem>
              <SelectItem value="hideAll">{t("Hide all")}</SelectItem>
              <SelectItem value="zen">{t("Zen")}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}

function PlanModeRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("plan-mode")}
      control={
        <Switch
          checked={settings.planModeEnabled}
          onCheckedChange={(checked) => {
            updateSettings({ planModeEnabled: Boolean(checked) });
          }}
          aria-label={t("Plan mode")}
        />
      }
    />
  );
}

function ContextWindowRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("context-window-indicator")}
      control={
        <Switch
          checked={settings.contextWindowMeterEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ contextWindowMeterEnabled: Boolean(checked) })
          }
          aria-label={t("Context window indicator")}
        />
      }
    />
  );
}

export function LabsSection() {
  return (
    <TabSection id="labs">
      <PlanModeRow />
      <ContextWindowRow />
      <ToolCallVisibilityRow />
      <PromptSuggestionsRow />
      <LinkedEnvironmentsRow />
      <SimlockHostsRow />
    </TabSection>
  );
}
