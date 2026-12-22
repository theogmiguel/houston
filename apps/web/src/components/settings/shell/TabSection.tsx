import type { ReactNode } from "react";

import { useT } from "../../../i18n/useT";
import { useOptionalSettingsScope } from "../SettingsScopeContext";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsRowLayoutContext, useSettingsSearchTarget } from "../settingsLayout";
import { findSettingsSection, settingsSectionDomId, type SettingsSectionId } from "./sections";

/**
 * One section of a tab: heading and card, its rows one line each. Under a chosen project a section
 * that no project can change is left out, as it is from the section list.
 */
export function TabSection({
  id,
  headerAction,
  plain = false,
  children,
}: {
  readonly id: SettingsSectionId;
  readonly headerAction?: ReactNode;
  /** The children bring their own cards. */
  readonly plain?: boolean;
  readonly children: ReactNode;
}) {
  const t = useT();
  const scopeKind = useOptionalSettingsScope()?.scope.kind;
  const targetRef = useSettingsSearchTarget<HTMLElement>(settingsSectionDomId(id));
  const section = findSettingsSection(id)!.section;
  if ((scopeKind === "project" || scopeKind === "checkout") && !section.projectScoped) return null;
  const Icon = section.icon;

  return (
    <SettingsRowLayoutContext value="line">
      <section
        ref={targetRef}
        id={settingsSectionDomId(id)}
        data-settings-section={id}
        tabIndex={-1}
        className="scroll-mt-4 space-y-2 outline-none"
      >
        <div
          data-settings-scroll-target
          className="flex min-h-7 items-center justify-between gap-4"
        >
          <h2 className="flex min-w-0 items-center gap-2 text-heading font-semibold text-foreground">
            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {t(section.title)}
          </h2>
          {headerAction}
        </div>
        {plain ? (
          <div className="space-y-3">{children}</div>
        ) : (
          <SettingsGroup className="rounded-(--r-group) border-(--card-edge) empty:hidden">
            {children}
          </SettingsGroup>
        )}
      </section>
    </SettingsRowLayoutContext>
  );
}
