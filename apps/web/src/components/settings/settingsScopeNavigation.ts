import type { SearchMiddleware } from "@tanstack/react-router";

import { validateSettingsScopeSearch, type SettingsScopeSearch } from "./settingsScope";
import { isSettingsSectionId, type SettingsSectionId } from "./shell/sections";

export interface SettingsRouteSearch extends SettingsScopeSearch {
  /** The section a tab's page shows. */
  section?: SettingsSectionId | undefined;
}

export function validateSettingsRouteSearch(raw: Record<string, unknown>): SettingsRouteSearch {
  const scope = validateSettingsScopeSearch(
    typeof raw.environmentId === "string" && raw.machine === undefined && raw.project === undefined
      ? { ...raw, machine: raw.environmentId }
      : raw,
  );
  return isSettingsSectionId(raw.section) ? { ...scope, section: raw.section } : scope;
}

const SCOPE_KEYS = [
  "project",
  "machine",
  "checkout",
] as const satisfies readonly (keyof SettingsScopeSearch)[];
const TARGET_INPUT_KEYS = [...SCOPE_KEYS, "environmentId"];

export const retainSettingsScope: SearchMiddleware<SettingsRouteSearch> = ({ search, next }) => {
  const result = next(search);
  if (TARGET_INPUT_KEYS.some((key) => Object.hasOwn(result, key))) return result;
  const previousScope = Object.fromEntries(
    SCOPE_KEYS.filter((key) => search[key] !== undefined).map((key) => [key, search[key]]),
  );
  return { ...previousScope, ...result };
};
