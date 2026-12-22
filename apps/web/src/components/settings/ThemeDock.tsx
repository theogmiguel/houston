import { useLocation } from "@tanstack/react-router";
import { ArrowLeftIcon, CheckIcon, CopyIcon, PenLineIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { holdThemePreview, releaseThemePreview, useTheme } from "../../hooks/useTheme";
import { useT } from "../../i18n/useT";
import type { ThemeAppearance } from "../../themePalette";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  assignThemeHalf,
  notifyThemeSaveFailure,
  selectedThemes,
  themeChoiceColors,
  themeChoicesFor,
  useThemeChoices,
  type ThemeSelection,
} from "./themeChoices";
import { useThemeDockStore } from "./themeDockStore";
import { useThemeEditorStore } from "./themeEditorStore";
import { ThemeRadioGroup } from "./ThemeRadioGroup";
import { ThemeWireframe } from "./ThemeWireframe";

const APPEARANCES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

function ThemeDockPanel() {
  const t = useT();
  const close = useThemeDockStore((store) => store.closeDock);
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const choices = useThemeChoices();
  const saved = selectedThemes(theme, themeHalves);
  const [appearance, setAppearance] = useState<ThemeAppearance>(resolvedTheme);
  const [picks, setPicks] = useState<Partial<ThemeSelection>>({});
  const list = themeChoicesFor(choices, appearance);
  const chosen =
    list.find(
      (choice) => choice.id === (appearance in picks ? picks[appearance] : saved[appearance]),
    ) ?? list[0]!;

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- paints the unsaved pick on the whole document while the panel is open
  useEffect(() => {
    holdThemePreview(chosen.id, appearance);
  }, [appearance, chosen.id]);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- puts the saved theme back when the panel goes away for any reason
  useEffect(() => releaseThemePreview, []);

  const pathname = useLocation({ select: (location) => location.pathname });
  const leaveForSettings = useEffectEvent((path: string) => {
    if (path.startsWith("/settings")) close();
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Settings has its own theme controls, which a held preview would hide
  useEffect(() => leaveForSettings(pathname), [pathname]);

  const cancelOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    close();
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Esc cancels from anywhere while the panel is docked
  useEffect(() => {
    window.addEventListener("keydown", cancelOnEscape);
    return () => window.removeEventListener("keydown", cancelOnEscape);
  }, []);

  const keep = () => {
    releaseThemePreview();
    for (const { value } of APPEARANCES) {
      const pick = picks[value];
      if (pick === undefined || pick === saved[value]) continue;
      if (!assignThemeHalf(value, pick)) {
        notifyThemeSaveFailure();
        holdThemePreview(chosen.id, appearance);
        return;
      }
    }
    close();
  };

  const edit = () => {
    close();
    openThemeEditor({
      editingThemeId: chosen.own ? chosen.id : null,
      seedThemeId: chosen.own ? null : chosen.id,
      seedName: chosen.own ? null : t("{name} copy", { name: chosen.name }),
      initialAppearance: appearance,
    });
  };

  return (
    <aside
      aria-label={t("Theme")}
      data-theme-dock=""
      className="flex w-80 shrink-0 flex-col border-s border-border bg-background text-foreground max-dock:w-64 max-phone:fixed max-phone:inset-x-0 max-phone:bottom-0 max-phone:z-40 max-phone:h-[45dvh] max-phone:w-full max-phone:border-s-0 max-phone:border-t max-phone:pb-safe"
    >
      <div className="flex flex-wrap items-center gap-1 px-3 py-3">
        <Button variant="ghost" size="icon-sm" aria-label={t("Cancel")} onClick={close}>
          <ArrowLeftIcon />
        </Button>
        <h2 className="flex-1 text-sm font-semibold">{t("Theme")}</h2>
        <ToggleGroup
          aria-label={t("Appearance")}
          variant="segmented"
          value={[appearance]}
          onValueChange={([next]) => {
            if (next === "light" || next === "dark") setAppearance(next);
          }}
        >
          {APPEARANCES.map((item) => (
            <Toggle key={item.value} value={item.value}>
              {t(item.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <ThemeRadioGroup
          label={appearance === "light" ? t("Light theme") : t("Dark theme")}
          className="space-y-0.5"
        >
          {list.map((choice) => {
            const active = choice.id === chosen.id;
            return (
              <button
                key={choice.id ?? "standard"}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                autoFocus={active}
                onClick={() => setPicks((current) => ({ ...current, [appearance]: choice.id }))}
                className="flex w-full cursor-pointer items-center gap-3 rounded-(--r-ctl) p-2 text-start text-body text-muted-foreground outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-checked:bg-(--sel) aria-checked:text-foreground"
              >
                <span className="w-20 shrink-0">
                  <ThemeWireframe
                    panes={[{ colors: themeChoiceColors(choice, appearance)! }]}
                    className="h-12"
                  />
                </span>
                <span className="min-w-0 flex-1 truncate">{choice.name}</span>
                {active ? <CheckIcon aria-hidden className="size-4 shrink-0" /> : null}
              </button>
            );
          })}
        </ThemeRadioGroup>
      </div>
      <div className="flex items-center gap-2 border-t border-border p-3">
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={
            chosen.own ? t("Edit {name}", { name: chosen.name }) : t("Duplicate and edit")
          }
          onClick={edit}
        >
          {chosen.own ? <PenLineIcon /> : <CopyIcon />}
        </Button>
        <Button variant="ghost" className="ms-auto" onClick={close}>
          {t("Cancel")}
        </Button>
        <Button className="min-w-0" onClick={keep}>
          <span className="truncate">{t("Keep {name}", { name: chosen.name })}</span>
        </Button>
      </div>
    </aside>
  );
}

export function ThemeDock() {
  const open = useThemeDockStore((store) => store.open);
  return open ? <ThemeDockPanel /> : null;
}
