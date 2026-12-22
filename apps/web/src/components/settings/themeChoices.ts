import { getActiveLocale } from "../../i18n/locale";
import { translate } from "../../i18n/translate";
import { BUILT_IN_THEMES } from "@houston-app/shared/themePalettes";

import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import {
  getThemeSnapshot,
  readThemeHalvesRaw,
  setTheme,
  setThemeHalf,
  useTheme,
} from "../../hooks/useTheme";
import {
  getThemeDefinition,
  getThemeModes,
  removeCustomThemes,
  type ThemeAppearance,
  type ThemeDefinition,
  type ThemeHalves,
  type ThemePreference,
} from "../../themePalette";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  getThemeCardDefinition,
  previewColorsOf,
  STANDARD_THEME_CARDS,
  type ThemeCardPreviewColors,
} from "./ThemePreviewCircles";

export interface ThemeChoice {
  /** Null is Houston's standard theme, which has no palette of its own. */
  readonly id: string | null;
  readonly name: string;
  readonly definition: ThemeDefinition | null;
  /** Made, imported or installed by the person, so it can be edited, exported and deleted. */
  readonly own: boolean;
}

export type ThemeSelection = Readonly<Record<ThemeAppearance, string | null>>;

export const STANDARD_THEME_NAME = STANDARD_THEME_CARDS[0]!.label;

export function themeChoiceName(id: string | null): string {
  return (id === null ? undefined : getThemeDefinition(id)?.label) ?? STANDARD_THEME_NAME;
}

export function selectedThemes(
  theme: ThemePreference,
  themeHalves: ThemeHalves | null,
): ThemeSelection {
  const base = getThemeDefinition(theme)?.id ?? null;
  return { light: themeHalves?.light ?? base, dark: themeHalves?.dark ?? base };
}

export function themeChoiceColors(
  choice: ThemeChoice,
  appearance: ThemeAppearance,
): ThemeCardPreviewColors | null {
  const card = choice.definition
    ? getThemeCardDefinition(choice.definition)
    : STANDARD_THEME_CARDS[0]!;
  return previewColorsOf(card, appearance);
}

export function themeChoicesFor(
  choices: ReadonlyArray<ThemeChoice>,
  appearance: ThemeAppearance,
): ReadonlyArray<ThemeChoice> {
  return choices.filter(
    (choice) => choice.definition === null || getThemeModes(choice.definition).includes(appearance),
  );
}

export function useThemeChoices(): ReadonlyArray<ThemeChoice> {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  // Saved themes win id resolution, so theirs is the only tile for a shared id.
  const customIds = new Set(customThemes.map((theme) => theme.id));
  const seen = new Set<string>();
  const shared = [...BUILT_IN_THEMES, ...environmentThemes].filter((theme) => {
    if (customIds.has(theme.id) || seen.has(theme.id)) return false;
    seen.add(theme.id);
    return true;
  });
  return [
    { id: null, name: STANDARD_THEME_NAME, definition: null, own: false },
    ...shared.map((definition) => ({
      id: definition.id,
      name: getThemeDefinition(definition.id)?.label ?? definition.label,
      definition,
      own: false,
    })),
    ...customThemes.map((definition) => ({
      id: definition.id,
      name: definition.label,
      definition,
      own: true,
    })),
  ];
}

export function useSelectedThemes(): ThemeSelection {
  const { theme, themeHalves } = useTheme();
  return selectedThemes(theme, themeHalves);
}

export function notifyThemeSaveFailure(): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: translate(getActiveLocale(), "Couldn’t save theme selection"),
      description: translate(
        getActiveLocale(),
        "Browser storage refused the change. Free some space and try again.",
      ),
    }),
  );
}

/** Uses a theme for one appearance and keeps the other one as it is. False when storage refused. */
export function assignThemeHalf(
  appearance: ThemeAppearance,
  themeId: string | null,
  source: Element | null = null,
): boolean {
  const { theme, appearanceMode } = getThemeSnapshot();
  const base = getThemeDefinition(theme)?.id ?? null;
  // Houston has no id to store in a half, so the themed base moves to the other half instead.
  if (themeId === null && base !== null) {
    const other = appearance === "light" ? "dark" : "light";
    // Read raw before setTheme clears the mix; a published half may not have streamed in yet.
    const otherOwner = readThemeHalvesRaw()[other] ?? base;
    if (!setTheme(appearanceMode, source)) return false;
    if (setThemeHalf(other, otherOwner, source)) return true;
    setTheme(theme, source);
    return false;
  }
  return setThemeHalf(appearance, themeId, source);
}

/** Deletes saved themes, moving any appearance that used one back to Houston. */
export function deleteCustomThemes(themeIds: ReadonlyArray<string>): boolean {
  const removed = new Set(themeIds);
  const { theme, appearanceMode } = getThemeSnapshot();
  const removesBase = removed.has(getThemeDefinition(theme)?.id ?? "");
  // Read raw halves before setTheme clears them.
  const storedHalves = readThemeHalvesRaw();
  if (removesBase && !setTheme(appearanceMode)) return false;
  for (const appearance of ["light", "dark"] as const) {
    const half = storedHalves[appearance];
    if (half === undefined) continue;
    const next = removed.has(half) ? null : removesBase ? half : undefined;
    if (next !== undefined && !setThemeHalf(appearance, next)) return false;
  }
  try {
    removeCustomThemes([...removed]);
  } catch {
    return false;
  }
  return true;
}
