import { useLocation, useNavigate } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import { useState, type ReactNode, type UIEvent } from "react";

import { useMacWindowHeaderStyle } from "../../../hooks/useMacWindowControlsInset";
import { prefersReducedMotion } from "../../../hooks/useReducedMotion";
import { useT } from "../../../i18n/useT";
import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { AppRouteModal, AppRouteModalBack } from "../../AppRouteModal";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { useSettingsScope } from "../SettingsScopeContext";
import {
  normalizeSettingsPathname,
  SETTINGS_INNER_SCREENS,
  SETTINGS_TABS,
  settingsSectionDomId,
  settingsTabForPathname,
  type SettingsSectionDef,
  type SettingsSectionId,
} from "./sections";
import { SettingsSearchField } from "./SettingsSearchField";

// How far below the top of the page a heading still counts as the section being read.
const SECTION_FOLLOW_OFFSET_PX = 96;

/** The section at the top of the scroller, or the last one once the page cannot scroll further. */
function sectionAtTop(scroller: HTMLElement): SettingsSectionId | undefined {
  const sections = [...scroller.querySelectorAll<HTMLElement>("[data-settings-section]")];
  const atBottom =
    scroller.scrollTop > 0 &&
    scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
  const limit = scroller.getBoundingClientRect().top + SECTION_FOLLOW_OFFSET_PX;
  const found = atBottom
    ? sections.at(-1)
    : (sections.findLast((section) => section.getBoundingClientRect().top <= limit) ?? sections[0]);
  return found?.dataset.settingsSection as SettingsSectionId | undefined;
}

/**
 * Settings as a full-window page: the header with the three tabs and search, the current tab's
 * section list, and the page the route renders.
 */
export function SettingsShell({ children }: { readonly children: ReactNode }) {
  const t = useT();
  const navigate = useNavigate();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const { scope } = useSettingsScope();
  const headerStyle = useMacWindowHeaderStyle();
  const tabId = settingsTabForPathname(pathname);
  const tab = SETTINGS_TABS.find((candidate) => candidate.value === tabId)!;
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  const sections = projectScope ? tab.sections.filter((s) => s.projectScoped) : tab.sections;
  const onTab = pathname === tab.to;

  const [followed, setFollowed] = useState<SettingsSectionId>();
  // A section asked for stays current while its own scroll passes the others, and when the page
  // ends before its heading reaches the top.
  const [chosen, setChosen] = useState<SettingsSectionId>();
  const releaseChosen = () => setChosen(undefined);
  const hash = useLocation({ select: (location) => location.hash });
  const linked = sections.find((section) => settingsSectionDomId(section.id) === hash)?.id;
  if (linked !== undefined && linked !== chosen) setChosen(linked);
  const current: SettingsSectionId | undefined = onTab
    ? (sections.find((section) => section.id === (chosen ?? followed))?.id ?? sections[0]?.id)
    : SETTINGS_INNER_SCREENS[pathname]?.section;

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const scroller = event.target;
    if (chosen !== undefined || !onTab || !(scroller instanceof HTMLElement)) return;
    if (!scroller.hasAttribute("data-settings-page-scroll")) return;
    const next = sectionAtTop(scroller);
    if (next) setFollowed(next);
  };

  const openSection = (section: SettingsSectionDef) => {
    if (onTab) {
      setChosen(section.id);
      document.getElementById(settingsSectionDomId(section.id))?.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "start",
      });
      return;
    }
    void navigate({
      to: tab.to,
      hash: settingsSectionDomId(section.id),
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: false },
    });
  };

  const openTab = (to: (typeof tab)["to"]) => {
    releaseChosen();
    setFollowed(undefined);
    void navigate({ to, hash: "", replace: true });
  };

  return (
    <AppRouteModal label={t("Settings")} fullscreen>
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspacePageHeader
          desktop
          style={headerStyle}
          className="border-b max-phone:h-auto! max-phone:max-h-none! max-phone:flex-wrap max-phone:gap-y-2 max-phone:py-2"
        >
          <AppRouteModalBack label={t("Back to threads")} />
          <h1 className="shrink-0 text-sm font-emphasis max-dock:sr-only">{t("Settings")}</h1>
          <ToggleGroup
            aria-label={t("Settings tabs")}
            variant="segmented"
            className="shrink-0 dock:ms-3"
            value={[tabId]}
            onValueChange={(next) => {
              const target = SETTINGS_TABS.find((candidate) => candidate.value === next[0]);
              // Pressing the current tab on an inner screen goes back to the tab itself.
              if (target) openTab(target.to);
              else if (!onTab) openTab(tab.to);
            }}
          >
            {SETTINGS_TABS.map((candidate) => (
              <Toggle key={candidate.value} value={candidate.value}>
                {t(candidate.label)}
              </Toggle>
            ))}
          </ToggleGroup>
          <div className="ms-auto flex min-w-0 items-center justify-end gap-2 max-phone:w-full">
            <Menu>
              <MenuTrigger
                render={<Button size="sm" variant="ghost" className="shrink-0 dock:hidden" />}
              >
                <ListIcon className="size-4" />
                {t("Sections")}
              </MenuTrigger>
              <MenuPopup align="end">
                {sections.map((section) => (
                  <MenuItem key={section.id} onClick={() => openSection(section)}>
                    <section.icon />
                    {t(section.title)}
                  </MenuItem>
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
            className="w-60 shrink-0 space-y-0.5 overflow-y-auto border-e p-2 max-dock:hidden"
          >
            {sections.map((section) => (
              <button
                key={section.id}
                type="button"
                aria-current={section.id === current ? "true" : undefined}
                onClick={() => openSection(section)}
                className={cn(
                  "flex h-8 w-full items-center gap-2.5 rounded-(--r-ctl) px-2.5 text-start text-body outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  section.id === current ? "bg-(--sel) text-foreground" : "text-muted-foreground",
                )}
              >
                <section.icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{t(section.title)}</span>
              </button>
            ))}
          </nav>
          <div
            {...workspaceAreaProps("settings", 1, t("Settings content"))}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            onScrollCapture={onScroll}
            onWheelCapture={releaseChosen}
            onPointerDownCapture={releaseChosen}
            onKeyDownCapture={releaseChosen}
          >
            {children}
          </div>
        </div>
      </div>
    </AppRouteModal>
  );
}
