import { useAtomValue } from "@effect/atom-react";

import { useClientSettings } from "../../../../hooks/useSettings";
import { useT } from "../../../../i18n/useT";
import { primaryServerKeybindingsAtom } from "../../../../state/server";
import { buildKeybindingRows } from "../../KeybindingsSettings.logic";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { QuickComposerShortcutRow } from "../../QuickComposerShortcutSettings";

export function ShortcutsSection() {
  const t = useT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const changed = buildKeybindingRows(keybindings).filter((row) => row.source === "Custom").length;
  const snapShots = useClientSettings((settings) => settings.snapShotEnabled);
  return (
    <TabSection id="shortcuts">
      <QuickComposerShortcutRow />
      <LinkRow
        label="Keybindings"
        value={
          changed === 0
            ? t("All defaults")
            : changed === 1
              ? t("1 changed")
              : t("{count} changed", { count: changed })
        }
        to="/settings/keybindings"
      />
      <LinkRow label="SnapShots" value={snapShots ? t("On") : t("Off")} to="/settings/snap-shot" />
    </TabSection>
  );
}
