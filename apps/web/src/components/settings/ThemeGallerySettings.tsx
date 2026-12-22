import { CheckIcon, EllipsisIcon, MoonIcon, PlusIcon, SearchIcon, SunIcon } from "lucide-react";
import { useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { useT } from "../../i18n/useT";
import { cn } from "../../lib/utils";
import {
  getThemeModes,
  serializeThemeFile,
  type ThemeAppearance,
  type ThemeDefinition,
} from "../../themePalette";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsPageContainer, useSettingsSearchTarget } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import {
  assignThemeHalf,
  deleteCustomThemes,
  notifyThemeSaveFailure,
  selectedThemes,
  STANDARD_THEME_NAME,
  themeChoiceColors,
  themeChoicesFor,
  useThemeChoices,
  type ThemeChoice,
} from "./themeChoices";
import { ThemeCommunityResults } from "./ThemeCommunityResults";
import { useThemeEditorStore } from "./themeEditorStore";
import { ThemeImportDialog } from "./ThemeImportDialog";
import { ThemeRadioGroup } from "./ThemeRadioGroup";
import { ThemeWireframe } from "./ThemeWireframe";

const APPEARANCES = [
  { appearance: "light", title: "Light", icon: SunIcon },
  { appearance: "dark", title: "Dark", icon: MoonIcon },
] as const;

function downloadThemeFile(theme: ThemeDefinition): void {
  const url = URL.createObjectURL(
    new Blob([serializeThemeFile(theme)], { type: "application/json" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${theme.id}.json`;
  anchor.click();
  // Delay revocation so browsers can open the download stream.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function ThemeActions({
  choice,
  appearance,
  onDelete,
}: {
  readonly choice: ThemeChoice;
  readonly appearance: ThemeAppearance;
  readonly onDelete: (theme: ThemeDefinition) => void;
}) {
  const t = useT();
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const own = choice.own ? choice.definition : null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-micro"
            aria-label={
              appearance === "light"
                ? t("More for {name}, light", { name: choice.name })
                : t("More for {name}, dark", { name: choice.name })
            }
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {own ? (
          <MenuItem
            onClick={() =>
              openThemeEditor({
                editingThemeId: own.id,
                seedThemeId: null,
                seedName: null,
                initialAppearance: appearance,
              })
            }
          >
            {t("Edit")}
          </MenuItem>
        ) : null}
        <MenuItem
          onClick={() =>
            openThemeEditor({
              editingThemeId: null,
              seedThemeId: choice.id,
              seedName: t("{name} copy", { name: choice.name }),
              initialAppearance: appearance,
            })
          }
        >
          {t("Duplicate and edit")}
        </MenuItem>
        {own ? (
          <>
            <MenuItem onClick={() => downloadThemeFile(own)}>{t("Export")}</MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => onDelete(own)}>
              {t("Delete")}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function DeleteThemeDialog({
  theme,
  siblings,
  inUse,
  onClose,
}: {
  readonly theme: ThemeDefinition;
  /** Every saved theme installed by the same package, `theme` included. */
  readonly siblings: ReadonlyArray<ThemeDefinition>;
  readonly inUse: (themeId: string) => ReadonlyArray<ThemeAppearance>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [ids, setIds] = useState<ReadonlyArray<string>>([theme.id]);
  const collection = siblings.length > 1;
  const falling = [...new Set(ids.flatMap(inUse))];
  const name = STANDARD_THEME_NAME;
  const fallbackSentence =
    falling.length > 1
      ? t("{name} takes its place for light and dark.", { name })
      : falling[0] === "light"
        ? t("{name} takes its place for light.", { name })
        : t("{name} takes its place for dark.", { name });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {collection
              ? t("Delete themes from “{name}”?", {
                  name: theme.collection?.label ?? theme.label,
                })
              : t("Delete “{name}”?", { name: theme.label })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {collection
              ? t("You can restore them by adding the extension again.")
              : t("You can bring it back by importing its exported file.")}
            {falling.length > 0 ? ` ${fallbackSentence}` : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {collection ? (
          <ul className="max-h-60 space-y-1 overflow-y-auto px-6 pb-4">
            {siblings.map((sibling) => (
              <li key={sibling.id}>
                <label className="flex cursor-pointer items-center gap-2 text-body">
                  <Checkbox
                    checked={ids.includes(sibling.id)}
                    onCheckedChange={(checked) =>
                      setIds((current) =>
                        checked
                          ? [...current, sibling.id]
                          : current.filter((id) => id !== sibling.id),
                      )
                    }
                  />
                  <span className="min-w-0 truncate">{sibling.label}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>{t("Cancel")}</AlertDialogClose>
          <Button
            variant="destructive"
            disabled={ids.length === 0}
            onClick={() => {
              if (deleteCustomThemes(ids)) {
                onClose();
                return;
              }
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: t("Couldn’t delete theme"),
                  description: t(
                    "Browser storage refused the change. Free some space and try again.",
                  ),
                }),
              );
            }}
          >
            {t("Delete")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Every theme per appearance, the community search, and the way to make or import one. */
export function ThemeGallerySettings() {
  const t = useT();
  const { theme, themeHalves, resolvedTheme, refreshTheme } = useTheme();
  const choices = useThemeChoices();
  const selected = selectedThemes(theme, themeHalves);
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState(0);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<ThemeDefinition | null>(null);
  const searchTargetRef = useSettingsSearchTarget<HTMLDivElement>(searchableSetting("theme").id);

  const needle = query.trim().toLowerCase();
  const matching = choices.filter((choice) => choice.name.toLowerCase().includes(needle));

  const apply = (appearance: ThemeAppearance, id: string | null, source?: Element) => {
    if (!assignThemeHalf(appearance, id, source ?? null)) notifyThemeSaveFailure();
  };
  const applyInstalled = (themes: ReadonlyArray<ThemeDefinition>) => {
    for (const { appearance } of APPEARANCES) {
      const first = themes.find((candidate) => getThemeModes(candidate).includes(appearance));
      if (first) apply(appearance, first.id);
    }
  };
  const notifyAdded = (themes: ReadonlyArray<ThemeDefinition>, updated: boolean) => {
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title:
          themes.length === 1
            ? updated
              ? t("{name} updated", { name: themes[0]!.label })
              : t("{name} added", { name: themes[0]!.label })
            : updated
              ? t("{count} themes updated", { count: themes.length })
              : t("{count} themes added", { count: themes.length }),
        description: themes.map((imported) => imported.label).join(", "),
      }),
    );
  };

  const newTheme = (
    <Menu>
      <MenuTrigger render={<Button variant="outline" size="sm" />}>
        <PlusIcon />
        {t("New theme")}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem
          onClick={() =>
            openThemeEditor({
              editingThemeId: null,
              seedThemeId: selected[resolvedTheme],
              seedName: null,
              initialAppearance: resolvedTheme,
            })
          }
        >
          {t("Start from the current one")}
        </MenuItem>
        <MenuItem onClick={() => setImporting(true)}>{t("Import a file")}</MenuItem>
      </MenuPopup>
    </Menu>
  );

  return (
    <SettingsPageContainer headerAction={newTheme}>
      <div
        ref={searchTargetRef}
        id={searchableSetting("theme").id}
        tabIndex={-1}
        className="outline-none"
      >
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden className="size-3.5 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={t("Search themes")}
            placeholder={t("Search themes")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") setSubmitted((count) => count + 1);
              // Clearing the field must not also close Settings.
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </InputGroup>
      </div>

      {needle !== "" && matching.length === 0 ? (
        <p className="text-body text-muted-foreground">
          {t("No themes of yours match “{query}”.", { query: query.trim() })}
        </p>
      ) : null}

      {APPEARANCES.map(({ appearance, title, icon: Icon }) => {
        const themes = themeChoicesFor(matching, appearance);
        if (themes.length === 0) return null;
        const tabbable = themes.some((choice) => choice.id === selected[appearance])
          ? selected[appearance]
          : themes[0]!.id;
        return (
          <section key={appearance} className="space-y-2">
            <h3 className="flex items-center gap-2 text-heading font-semibold">
              <Icon aria-hidden className="size-4 text-muted-foreground" />
              {t(title)}
            </h3>
            <ThemeRadioGroup
              label={appearance === "light" ? t("Light theme") : t("Dark theme")}
              className="grid grid-cols-4 gap-x-4 gap-y-3 max-phone:grid-cols-2"
            >
              {themes.map((choice) => {
                const active = selected[appearance] === choice.id;
                return (
                  <div key={choice.id ?? "standard"} className="group/theme min-w-0">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-label={choice.name}
                      tabIndex={tabbable === choice.id ? 0 : -1}
                      onClick={(event) => apply(appearance, choice.id, event.currentTarget)}
                      className="block w-full cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <ThemeWireframe
                        panes={[{ colors: themeChoiceColors(choice, appearance)! }]}
                        className={cn(
                          "h-26 border-0 ring-1 ring-border",
                          active && "ring-2 ring-ring",
                        )}
                      />
                    </button>
                    <div className="flex h-8 items-center gap-1.5 text-body">
                      {active ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          !active && "text-muted-foreground",
                        )}
                      >
                        {choice.name}
                      </span>
                      <span className="shrink-0 opacity-0 group-hover/theme:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100 [@media(hover:none)]:opacity-100">
                        <ThemeActions
                          choice={choice}
                          appearance={appearance}
                          onDelete={setDeleting}
                        />
                      </span>
                    </div>
                  </div>
                );
              })}
            </ThemeRadioGroup>
          </section>
        );
      })}

      <ThemeCommunityResults
        query={query}
        submitted={submitted}
        onInstalled={(themes, { updated }) => {
          if (updated) refreshTheme();
          else applyInstalled(themes);
          notifyAdded(themes, updated);
        }}
      />

      <ThemeImportDialog
        open={importing}
        onOpenChange={setImporting}
        onImportedMany={(themes, { updated }) => {
          if (updated) refreshTheme();
          notifyAdded(themes, updated);
        }}
        onImported={(imported) => {
          for (const appearance of getThemeModes(imported)) {
            if (!assignThemeHalf(appearance, imported.id)) return false;
          }
          notifyAdded([imported], false);
          return true;
        }}
      />

      {deleting ? (
        <DeleteThemeDialog
          theme={deleting}
          siblings={choices.flatMap((choice) =>
            choice.own &&
            choice.definition &&
            (choice.definition.id === deleting.id ||
              (deleting.collection !== undefined &&
                choice.definition.collection?.id === deleting.collection.id))
              ? [choice.definition]
              : [],
          )}
          inUse={(id) =>
            APPEARANCES.map((item) => item.appearance).filter(
              (appearance) => selected[appearance] === id,
            )
          }
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
