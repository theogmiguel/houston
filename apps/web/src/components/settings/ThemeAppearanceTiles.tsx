import { useTheme } from "../../hooks/useTheme";
import { useT } from "../../i18n/useT";
import { cn } from "../../lib/utils";
import { useSettingsSearchTarget } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import {
  notifyThemeSaveFailure,
  selectedThemes,
  themeChoiceColors,
  useThemeChoices,
} from "./themeChoices";
import { ThemeWireframe } from "./ThemeWireframe";
import type { ThemeAppearance } from "../../themePalette";

const MODES = [
  { mode: "system", label: "System", name: "Follow the system appearance" },
  { mode: "dark", label: "Dark", name: "Use dark mode" },
  { mode: "light", label: "Light", name: "Use light mode" },
] as const;

/** System, dark or light, each drawn with the themes it would use. */
export function ThemeAppearanceTiles() {
  const t = useT();
  const { theme, themeHalves, appearanceMode, setAppearanceMode } = useTheme();
  const choices = useThemeChoices();
  const selected = selectedThemes(theme, themeHalves);
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(searchableSetting("color-scheme").id);
  const colors = (appearance: ThemeAppearance) => {
    const choice =
      choices.find((candidate) => candidate.id === selected[appearance]) ?? choices[0]!;
    return themeChoiceColors(choice, appearance) ?? themeChoiceColors(choices[0]!, appearance)!;
  };

  return (
    <div
      ref={targetRef}
      id={searchableSetting("color-scheme").id}
      tabIndex={-1}
      role="group"
      aria-label={t("Color scheme")}
      data-slot="settings-row"
      className="grid grid-cols-3 gap-4 px-4 py-4 outline-none max-phone:gap-2"
    >
      {MODES.map(({ mode, label, name }) => {
        const active = appearanceMode === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-label={name}
            aria-pressed={active}
            onClick={(event) => {
              if (!setAppearanceMode(mode, event.currentTarget)) notifyThemeSaveFailure();
            }}
            className="cursor-pointer rounded-lg text-body text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:text-foreground"
          >
            <ThemeWireframe
              panes={
                mode === "system"
                  ? [
                      { clip: "left", colors: colors("light") },
                      { clip: "right", colors: colors("dark") },
                    ]
                  : [{ colors: colors(mode) }]
              }
              className={cn(
                "h-28 border-0 ring-1 ring-border max-phone:h-16",
                active && "ring-2 ring-ring",
              )}
            />
            <span className="mt-2 block">{t(label)}</span>
          </button>
        );
      })}
    </div>
  );
}
