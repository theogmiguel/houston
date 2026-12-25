import { ProjectMonogramText, type ProjectIconColor } from "@houston-app/contracts";
import type { HoustonLayoutWorkspaceIcon } from "@houston-app/contracts/houston/layoutWorkspaces";
import * as Schema from "effect/Schema";
import { ChevronRightIcon } from "lucide-react";
import { createElement, type ReactNode, useState } from "react";

import { useT } from "~/i18n/useT";
import { lucideIconByName, lucideIconNames } from "~/lib/lucideIconByName";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WorkspaceIconGlyph, WorkspaceMonogram } from "../ui/workspace-icon";
import {
  WORKSPACE_ICON_EMOJI_TILE_CLS,
  WORKSPACE_ICON_ERROR_HINT_CLS,
  WORKSPACE_ICON_HINT_CLS,
  WORKSPACE_ICON_NO_MATCH_CLS,
  WORKSPACE_ICON_PREVIEW_CHEVRON_CLS,
  WORKSPACE_ICON_PREVIEW_CLS,
  WORKSPACE_ICON_PREVIEW_NAME_CLS,
  WORKSPACE_ICON_SWATCH_CLS,
  WORKSPACE_ICON_SWATCH_DOT_CLS,
  workspaceIconTileCls,
} from "../ui/workspace-icon-picker-recipes";
import type { WorkspaceIconChoice } from "./workspaceIconRequest";
import { WORKSPACE_ICON_COLORS, workspaceIconColorClassName } from "../ui/workspace-icon-colors";

/** What an empty search shows: icons that suit the kinds of work a workspace usually holds. */
const SUGGESTED_ICONS: ReadonlyArray<string> = [
  "rocket",
  "folder-code",
  "code-2",
  "terminal",
  "git-branch",
  "bug",
  "wrench",
  "flask-conical",
  "book-open",
  "globe-2",
  "server",
  "database",
  "cloud-cog",
  "package",
  "bot",
  "sparkles",
  "shield-check",
  "landmark",
  "wallet",
  "chart-line",
  "smartphone",
  "monitor",
  "palette",
  "layers-3",
];

const WHITESPACE_RUN = /\s+/g;

/** A search matches at most this many names: five rows of the grid, scrolled in a fixed box. */
const MAX_RESULTS = 60;

export function filterWorkspaceIconNames(query: string): ReadonlyArray<string> {
  const normalized = query.trim().toLowerCase().replaceAll(WHITESPACE_RUN, "-");
  if (!normalized) return SUGGESTED_ICONS.filter((name) => lucideIconByName(name) !== undefined);
  return lucideIconNames.filter((name) => name.includes(normalized)).slice(0, MAX_RESULTS);
}

/** What the emoji tab offers before anything is pasted. */
const SUGGESTED_EMOJIS: ReadonlyArray<string> = [
  "💻",
  "🛠️",
  "🚀",
  "🤖",
  "✨",
  "⚡",
  "🌐",
  "📱",
  "🖥️",
  "⌨️",
  "⚙️",
  "🗄️",
  "☁️",
  "📦",
  "📚",
  "🧪",
  "🔒",
  "🎮",
  "🎵",
  "🎬",
  "🖼️",
  "🛍️",
  "🔥",
  "💡",
  "🧩",
  "📊",
  "🧠",
  "🦄",
  "🐙",
  "🌱",
];

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const isMonogramText = Schema.is(ProjectMonogramText);
const REGIONAL_FLAG = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP = /^[#*0-9]\uFE0F?\u20E3$/u;
// Emoji presentation, not just a pictograph: © ® ™ and arrows are text unless U+FE0F follows.
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}|\uFE0F/u;
const WORD_START = /[\p{L}\p{N}]/u;
const WORD_BREAK = /\s+/u;

/** The first emoji of pasted text, or null when it does not start with one. */
export function firstEmoji(value: string): string | null {
  const first = graphemes.segment(value.trim())[Symbol.iterator]().next().value?.segment;
  if (!first) return null;
  return EMOJI_PRESENTATION.test(first) || REGIONAL_FLAG.test(first) || KEYCAP.test(first)
    ? first
    : null;
}

/** One or two letters or digits, as the server accepts them. */
export function isValidMonogram(text: string): boolean {
  return isMonogramText(text) && Array.from(graphemes.segment(text)).length <= 2;
}

/** The initials of a workspace name's first two words, or of its first word alone. */
export function defaultMonogram(name: string): string {
  const initials = name
    .split(WORD_BREAK)
    .map((word) => Array.from(word).find((character) => WORD_START.test(character)))
    .filter((initial): initial is string => initial !== undefined)
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return isValidMonogram(initials) ? initials : "W";
}

type Mode = HoustonLayoutWorkspaceIcon["kind"];

function TileGrid(props: { children: ReactNode }) {
  return <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">{props.children}</div>;
}

/** The picker the request host loads with the Lucide set; `finish` answers the pending request. */
export default function WorkspaceIconDialog({
  current,
  workspaceName,
  finish,
}: {
  current: HoustonLayoutWorkspaceIcon | null;
  workspaceName: string;
  finish: (choice: WorkspaceIconChoice) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>(current?.kind ?? "lucide");
  const [name, setName] = useState(current?.kind === "lucide" ? current.name : SUGGESTED_ICONS[0]!);
  const [color, setColor] = useState<ProjectIconColor>(
    current && current.kind !== "emoji" ? current.color : "violet",
  );
  const [emoji, setEmoji] = useState(current?.kind === "emoji" ? current.emoji : "🚀");
  const [pasted, setPasted] = useState("");
  const [letters, setLetters] = useState(
    current?.kind === "monogram" ? current.text : defaultMonogram(workspaceName),
  );
  const [query, setQuery] = useState("");
  const pastedRefused = pasted.trim() !== "" && firstEmoji(pasted) === null;
  const monogram = letters.normalize("NFKC").trim().toUpperCase();
  const monogramValid = isValidMonogram(monogram);
  const icons = mode === "lucide" ? filterWorkspaceIconNames(query) : [];
  const colorClassName = workspaceIconColorClassName(color);
  const choice: HoustonLayoutWorkspaceIcon | null =
    mode === "lucide"
      ? { kind: "lucide", name, color }
      : mode === "emoji"
        ? pastedRefused
          ? null
          : { kind: "emoji", emoji }
        : monogramValid
          ? { kind: "monogram", text: monogram, color }
          : null;
  const previewIcon: HoustonLayoutWorkspaceIcon =
    choice ??
    (mode === "emoji"
      ? { kind: "emoji", emoji }
      : { kind: "monogram", text: defaultMonogram(workspaceName), color });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogPopup className="w-full sm:w-[32rem]">
        <DialogHeader>
          <DialogTitle>{t("Workspace icon")}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-h-0 flex-col gap-3">
            <div data-workspace-icon-preview="" className={WORKSPACE_ICON_PREVIEW_CLS}>
              <ChevronRightIcon aria-hidden className={WORKSPACE_ICON_PREVIEW_CHEVRON_CLS} />
              <WorkspaceIconGlyph icon={previewIcon} className="size-4.5" />
              <span className={WORKSPACE_ICON_PREVIEW_NAME_CLS}>{workspaceName}</span>
            </div>
            <ToggleGroup
              aria-label={t("Icon type")}
              value={[mode]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "lucide" || value === "emoji" || value === "monogram") setMode(value);
              }}
            >
              <Toggle value="lucide">{t("Icons")}</Toggle>
              <Toggle value="emoji">{t("Emoji")}</Toggle>
              <Toggle value="monogram">{t("Monogram")}</Toggle>
            </ToggleGroup>
            {mode === "emoji" ? null : (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("Icon color")}>
                {WORKSPACE_ICON_COLORS.map((option) => (
                  <Tooltip key={option.value}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={t(option.label)}
                          aria-pressed={color === option.value}
                          className={WORKSPACE_ICON_SWATCH_CLS}
                          onClick={() => setColor(option.value)}
                        />
                      }
                    >
                      <span className={cn(WORKSPACE_ICON_SWATCH_DOT_CLS, option.className)} />
                    </TooltipTrigger>
                    <TooltipPopup side="top">{t(option.label)}</TooltipPopup>
                  </Tooltip>
                ))}
              </div>
            )}
            {mode === "lucide" ? (
              <>
                <Input
                  type="text"
                  role="searchbox"
                  autoFocus
                  value={query}
                  aria-label={t("Search icons")}
                  placeholder={t("Search all icons")}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    // Escape clears a search first; with nothing typed it closes the dialog.
                    if (event.key !== "Escape" || event.nativeEvent.isComposing || !query) return;
                    event.stopPropagation();
                    setQuery("");
                  }}
                />
                {/* A fixed height keeps the dialog still while results change. */}
                <div className="h-64">
                  <ScrollArea scrollFade>
                    {icons.length === 0 ? (
                      <p className={WORKSPACE_ICON_NO_MATCH_CLS}>
                        {t("No icon matches “{query}”.", { query: query.trim() })}
                      </p>
                    ) : (
                      <TileGrid>
                        {icons.map((icon) => {
                          const selected = name === icon;
                          return (
                            <button
                              key={icon}
                              type="button"
                              aria-label={icon}
                              aria-pressed={selected}
                              className={workspaceIconTileCls(selected, colorClassName)}
                              style={
                                selected
                                  ? {
                                      backgroundColor:
                                        "color-mix(in srgb, currentColor 13%, transparent)",
                                    }
                                  : undefined
                              }
                              onClick={() => setName(icon)}
                            >
                              {createElement(lucideIconByName(icon)!, { className: "size-5" })}
                            </button>
                          );
                        })}
                      </TileGrid>
                    )}
                  </ScrollArea>
                </div>
              </>
            ) : mode === "emoji" ? (
              <>
                <TileGrid>
                  {SUGGESTED_EMOJIS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-label={option}
                      aria-pressed={emoji === option}
                      className={WORKSPACE_ICON_EMOJI_TILE_CLS}
                      onClick={() => setEmoji(option)}
                    >
                      {option}
                    </button>
                  ))}
                </TileGrid>
                <div className="flex flex-col gap-1.5">
                  <Input
                    value={pasted}
                    aria-label={t("Paste an emoji")}
                    aria-invalid={pastedRefused}
                    aria-describedby={pastedRefused ? "workspace-emoji-hint" : undefined}
                    placeholder={t("Or paste any emoji")}
                    onChange={(event) => {
                      setPasted(event.currentTarget.value);
                      const next = firstEmoji(event.currentTarget.value);
                      if (next) setEmoji(next);
                    }}
                  />
                  {pastedRefused ? (
                    <p id="workspace-emoji-hint" className={WORKSPACE_ICON_ERROR_HINT_CLS}>
                      {t("Paste text that starts with an emoji; “{text}” does not.", {
                        text: pasted.trim(),
                      })}
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="flex items-center gap-4 py-2">
                <WorkspaceMonogram
                  text={monogramValid ? monogram : defaultMonogram(workspaceName)}
                  color={color}
                  className="size-12"
                />
                <div className="flex flex-1 flex-col gap-1.5">
                  <Input
                    autoFocus
                    value={letters}
                    aria-label={t("Monogram letters")}
                    aria-invalid={!monogramValid}
                    aria-describedby="workspace-monogram-hint"
                    autoComplete="off"
                    onChange={(event) => setLetters(event.currentTarget.value)}
                  />
                  <p
                    id="workspace-monogram-hint"
                    className={
                      monogramValid ? WORKSPACE_ICON_HINT_CLS : WORKSPACE_ICON_ERROR_HINT_CLS
                    }
                  >
                    {monogramValid
                      ? t("One or two letters or digits.")
                      : t("A monogram is one or two letters or digits; “{text}” is not.", {
                          text: monogram,
                        })}
                  </p>
                </div>
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          {current ? (
            <Button
              type="button"
              variant="ghost"
              className="sm:me-auto"
              onClick={() => finish({ icon: null })}
            >
              {t("Remove icon")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => finish(null)}>
            {t("Cancel")}
          </Button>
          <Button
            type="button"
            disabled={choice === null}
            onClick={() => {
              if (choice !== null) finish({ icon: choice });
            }}
          >
            {t("Save icon")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
