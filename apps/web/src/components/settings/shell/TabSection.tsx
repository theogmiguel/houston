import type { ReactNode } from "react";

import { useT } from "../../../i18n/useT";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsRowLayoutContext, useSettingsSearchTarget } from "../settingsLayout";
import { findSettingsSection, settingsSectionDomId, type SettingsSectionId } from "./sections";

/** The card of one section, its rows one line each. The page's header names the section. */
export function TabSection({
  id,
  children,
}: {
  readonly id: SettingsSectionId;
  readonly children: ReactNode;
}) {
  const t = useT();
  const targetRef = useSettingsSearchTarget<HTMLElement>(settingsSectionDomId(id));

  return (
    <SettingsRowLayoutContext value="line">
      <section
        ref={targetRef}
        id={settingsSectionDomId(id)}
        data-settings-section={id}
        aria-label={t(findSettingsSection(id)!.section.title)}
        tabIndex={-1}
      >
        <SettingsGroup className="rounded-(--r-group) border-(--card-edge) empty:hidden">
          {children}
        </SettingsGroup>
      </section>
    </SettingsRowLayoutContext>
  );
}
