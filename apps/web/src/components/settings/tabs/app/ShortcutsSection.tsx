import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { QuickComposerShortcutRow } from "../../QuickComposerShortcutSettings";

export function ShortcutsSection() {
  return (
    <TabSection id="shortcuts">
      <QuickComposerShortcutRow />
      <LinkRow label="Keybindings" to="/settings/keybindings" />
      <LinkRow label="SnapShots" to="/settings/snap-shot" />
      <LinkRow label="Voice" to="/settings/voice" />
    </TabSection>
  );
}
