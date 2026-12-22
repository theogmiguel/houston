import { useT } from "../../../../i18n/useT";
import { searchableSetting } from "../../settingsSearch";
import { CheckIcon } from "lucide-react";
import { DEFAULT_UNIFIED_SETTINGS } from "@houston-app/contracts/settings";
import { useScopedSettings, useUpdateScopedSettings } from "../../useScopedSettings";
import { isMacPlatform } from "../../../../lib/utils";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";
import { Switch } from "../../../ui/switch";
import { SettingResetButton } from "../../settingsLayout";
import { OptionRow } from "../../shell/OptionRow";
import { TabSection } from "../../shell/TabSection";
import { MoreRows } from "../../shell/MoreRows";
import { LinkRow } from "../../shell/LinkRow";

function SendShortcutRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const modifierLabel = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const sendShortcutOptions = [
    { value: "enter", label: "Enter" },
    {
      value: "mod-enter-multiline",
      label: t("{keys} for multiline", { keys: `${modifierLabel}+Enter` }),
    },
    { value: "mod-enter", label: `${modifierLabel}+Enter` },
  ] as const;
  return (
    <OptionRow
      {...searchableSetting("send-shortcut")}
      resetAction={
        settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
          <SettingResetButton
            label="send shortcut"
            onClick={() => updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })}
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
            aria-label={t("Send shortcut")}
          >
            <SelectValue>
              {sendShortcutOptions.find((option) => option.value === settings.sendShortcut)?.label}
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
  );
}

function RichTextRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("composer-rich-text")}
      resetAction={
        settings.composerRichTextEnabled !== DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
          <SettingResetButton
            label="rich text composer"
            onClick={() =>
              updateSettings({
                composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
                showCommentButtonOnSelection: DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection,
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
          aria-label={t("Rich text composer")}
        />
      }
    />
  );
}

function CommentButtonRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("comment-button-selection")}
      resetAction={
        settings.showCommentButtonOnSelection !==
        DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection ? (
          <SettingResetButton
            label="comment button on selection"
            onClick={() =>
              updateSettings({
                showCommentButtonOnSelection: DEFAULT_UNIFIED_SETTINGS.showCommentButtonOnSelection,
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
          aria-label={t("Comment button on selection")}
        />
      }
    />
  );
}

function SkillsInSlashMenuRow() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <OptionRow
      {...searchableSetting("skills-in-slash-menu")}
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
          onCheckedChange={(checked) => updateSettings({ showSkillsInSlashMenu: Boolean(checked) })}
          aria-label={t("Show skills in slash menu")}
        />
      }
    />
  );
}

export function WritingSection() {
  return (
    <TabSection id="writing">
      <SendShortcutRow />
      <RichTextRow />
      <LinkRow label="Dictation" to="/settings/voice" />
      <MoreRows targetIds={["skills-in-slash-menu", "comment-button-selection"]}>
        <SkillsInSlashMenuRow />
        <CommentButtonRow />
      </MoreRows>
    </TabSection>
  );
}
