import { useAtomValue } from "@effect/atom-react";

import { useClientSettings } from "../../../../hooks/useSettings";
import { primaryServerKeybindingsAtom } from "../../../../state/server";
import { buildKeybindingRows } from "../../KeybindingsSettings.logic";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { QuickComposerShortcutRow } from "../../QuickComposerShortcutSettings";

export function ShortcutsSection() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const changed = buildKeybindingRows(keybindings).filter((row) => row.source === "Custom").length;
  const snapShots = useClientSettings((settings) => settings.snapShotEnabled);
  return (
    <TabSection id="shortcuts">
      <QuickComposerShortcutRow />
      <LinkRow
        label="Keybindings"
        value={changed === 0 ? "All defaults" : `${changed} changed`}
        to="/settings/keybindings"
      />
      <LinkRow label="SnapShots" value={snapShots ? "On" : "Off"} to="/settings/snap-shot" />
    </TabSection>
  );
}
