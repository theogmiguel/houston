import { useLocation } from "@tanstack/react-router";
import { createContext, useContext } from "react";

import { settingsSectionForAnchor } from "../settingsSearch";
import {
  isSettingsSectionId,
  normalizeSettingsPathname,
  SETTINGS_TABS,
  type SettingsSectionDef,
} from "./sections";

const LEADING_HASH = /^#/;

/**
 * The section a layer of the page was drawn for. The layer fading out after a click still reads
 * the live location, and without this it would mount the next section a second time.
 */
export const DrawnSettingsSectionContext = createContext<SettingsSectionDef | undefined>(undefined);

/**
 * The one section this page shows, or undefined on an inner screen. An anchor names its own
 * section, so a link needs only the hash; without one the `section` search param decides.
 */
export function useSettingsSection(): SettingsSectionDef | undefined {
  const drawn = useContext(DrawnSettingsSectionContext);
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const hash = useLocation({ select: (location) => location.hash }).replace(LEADING_HASH, "");
  const requested = useLocation({
    select: (location) => (location.search as { readonly section?: unknown }).section,
  });
  const tab = SETTINGS_TABS.find((candidate) => candidate.to === pathname);
  if (drawn) return drawn;
  if (!tab) return undefined;
  const anchored = hash ? settingsSectionForAnchor(pathname, hash) : undefined;
  const id = anchored ?? (isSettingsSectionId(requested) ? requested : undefined);
  return (
    tab.sections.find((section) => section.id === id && section.to === undefined) ??
    tab.sections[0]!
  );
}
