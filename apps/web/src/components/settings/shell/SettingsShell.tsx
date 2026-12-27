import { useLocation, useNavigate } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useMacWindowHeaderStyle } from "../../../hooks/useMacWindowControlsInset";
import { useT } from "../../../i18n/useT";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { AppRouteModal, AppRouteModalBack } from "../../AppRouteModal";
import { Button } from "../../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import {
  SETTINGS_NAV_CLS,
  SETTINGS_NAV_GROUP_LABEL_CLS,
  SETTINGS_NAV_ICON_CLS,
  SETTINGS_NAV_ITEM_CLS,
} from "../../ui/settings-shell-recipes";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import {
  normalizeSettingsPathname,
  SETTINGS_INNER_SCREENS,
  SETTINGS_TABS,
  type SettingsSectionDef,
  type SettingsTabDef,
} from "./sections";
import { SettingsSearchField } from "./SettingsSearchField";
import { useSettingsSection } from "./useSettingsSection";

// Attached only to the current section, so a short window opens with it in view.
function scrollCurrentIntoView(button: HTMLElement | null) {
  button?.scrollIntoView({ block: "nearest" });
}

/**
 * Settings as a full-window page: every section in one grouped list, and beside it the one
 * section or screen the route renders.
 */
export function SettingsShell({ children }: { readonly children: ReactNode }) {
  const t = useT();
  const navigate = useNavigate();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const headerStyle = useMacWindowHeaderStyle();
  const current = useSettingsSection()?.id ?? SETTINGS_INNER_SCREENS[pathname]?.section;

  const openSection = (tab: SettingsTabDef, section: SettingsSectionDef) => {
    if (section.to) {
      void navigate({ to: section.to, hash: "", replace: true });
      return;
    }
    void navigate({ to: tab.to, search: { section: section.id }, hash: "", replace: true });
  };

  return (
    <AppRouteModal label={t("Settings")} fullscreen>
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspacePageHeader desktop style={headerStyle} className="border-b">
          <AppRouteModalBack label={t("Back to threads")} />
          <h1 className="shrink-0 text-sm font-emphasis max-dock:sr-only">{t("Settings")}</h1>
          <div className="ms-auto flex min-w-0 items-center justify-end gap-2 max-phone:flex-1">
            <Menu>
              <MenuTrigger
                render={<Button size="sm" variant="ghost" className="shrink-0 dock:hidden" />}
              >
                <ListIcon className="size-4" />
                {t("Sections")}
              </MenuTrigger>
              <MenuPopup align="end">
                {SETTINGS_TABS.map((tab) => (
                  <MenuGroup key={tab.value}>
                    <MenuGroupLabel>{t(tab.label)}</MenuGroupLabel>
                    {tab.sections.map((section) => (
                      <MenuItem key={section.id} onClick={() => openSection(tab, section)}>
                        <section.icon />
                        {t(section.title)}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                ))}
              </MenuPopup>
            </Menu>
            <SettingsSearchField />
          </div>
        </WorkspacePageHeader>
        <div className="flex min-h-0 flex-1">
          <nav
            {...workspaceAreaProps("settings-nav", 0, t("Settings sections"))}
            role="navigation"
            className={SETTINGS_NAV_CLS}
          >
            {SETTINGS_TABS.map((tab) => (
              <div
                key={tab.value}
                role="group"
                aria-labelledby={`settings-group-${tab.value}`}
                className="space-y-0.5"
              >
                <h2 id={`settings-group-${tab.value}`} className={SETTINGS_NAV_GROUP_LABEL_CLS}>
                  {t(tab.label)}
                </h2>
                {tab.sections.map((section) => (
                  <button
                    key={section.id}
                    ref={section.id === current ? scrollCurrentIntoView : undefined}
                    type="button"
                    aria-current={section.id === current ? "page" : undefined}
                    onClick={() => openSection(tab, section)}
                    className={SETTINGS_NAV_ITEM_CLS}
                  >
                    <section.icon aria-hidden className={SETTINGS_NAV_ICON_CLS} />
                    <span className="truncate">{t(section.title)}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div
            {...workspaceAreaProps("settings", 1, t("Settings content"))}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {children}
          </div>
        </div>
      </div>
    </AppRouteModal>
  );
}
