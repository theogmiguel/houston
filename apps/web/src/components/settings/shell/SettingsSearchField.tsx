import { useLocation, useNavigate } from "@tanstack/react-router";
import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useT } from "../../../i18n/useT";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group";
import { Kbd } from "../../ui/kbd";
import { validateSettingsScopeSearch } from "../settingsScope";
import {
  keepsProjectScope,
  revealSettingsSearchTarget,
  searchSettings,
  settingsSearchItemLocation,
  type SettingsSearchItem,
} from "../settingsSearch";
import { scrollToSettingsTarget } from "../settingsLayout";
import { useAvailableSettingsSearchItems } from "../useAvailableSettingsSearchItems";
import { findSettingsSection } from "./sections";

const LEADING_HASH = /^#/;
const RESULTS_ID = "settings-search-results";

// Attached only to the highlighted result, so it runs whenever the highlight lands on a row.
function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

export function SettingsSearchField() {
  const t = useT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const currentHash = useLocation({ select: (location) => location.hash });
  const currentSearch = useLocation({ select: (location) => location.search });
  const scopeSearch = validateSettingsScopeSearch(currentSearch);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const results = searchSettings(query, useAvailableSettingsSearchItems(scopeSearch), t);
  const searching = query.trim().length > 0;
  const open = searching && focused;
  const active = Math.min(activeIndex, Math.max(results.length - 1, 0));

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isFind =
        event.key.toLowerCase() === "f" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey;
      const isSlash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!isFind && !isSlash) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlash &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const clear = () => {
    setQuery("");
    setActiveIndex(0);
  };

  const openResult = (item: SettingsSearchItem) => {
    clear();
    inputRef.current?.blur();
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    const leavesProject = !keepsProjectScope(item) && scopeSearch.project !== undefined;
    if (
      pathname === item.to &&
      !leavesProject &&
      currentHash.replace(LEADING_HASH, "") === targetId
    ) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      ...(leavesProject
        ? {
            search: () => ({
              project: undefined,
              machine: scopeSearch.machine,
              checkout: undefined,
            }),
          }
        : {}),
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    } as never);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && searching) {
      event.preventDefault();
      event.stopPropagation();
      clear();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((active + step + results.length) % results.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[active];
      if (result) openResult(result);
    }
  };

  return (
    <div className="relative w-72 min-w-0 shrink max-dock:w-52 max-phone:w-full max-phone:flex-1">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon aria-hidden className="size-3.5" />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          nativeInput
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={t("Search settings")}
          aria-label={t("Search settings")}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && results.length > 0}
          aria-controls={open && results.length > 0 ? RESULTS_ID : undefined}
          aria-activedescendant={
            open && results[active] ? `settings-search-result-${results[active].id}` : undefined
          }
          className="[&::-webkit-search-cancel-button]:hidden"
        />
        <InputGroupAddon align="inline-end">
          {searching ? (
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={t("Clear settings search")}
              onClick={() => {
                clear();
                inputRef.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          ) : (
            <Kbd className="max-phone:hidden">/</Kbd>
          )}
        </InputGroupAddon>
      </InputGroup>
      {open ? (
        <div className="absolute end-0 top-full z-20 mt-1 max-h-[60vh] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-(--r-group) border border-(--card-edge) bg-(--raised) p-1 text-foreground shadow-(--shadow-2)">
          {results.length === 0 ? (
            <p className="px-2 py-1.5 text-body text-muted-foreground" role="status">
              {t("No settings found")}
            </p>
          ) : (
            <ul id={RESULTS_ID} role="listbox" aria-label={t("Settings search results")}>
              {results.map((item, index) => {
                const Icon =
                  item.section === undefined
                    ? SearchIcon
                    : findSettingsSection(item.section)!.section.icon;
                return (
                  <li
                    key={item.id}
                    id={`settings-search-result-${item.id}`}
                    ref={index === active ? scrollResultIntoView : undefined}
                    role="option"
                    aria-selected={index === active}
                    // Keeps the field focused, so the click lands before the list closes.
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => openResult(item)}
                    className={cn(
                      "flex cursor-default items-center gap-2.5 rounded-(--r-ctl) px-2 py-1.5 max-phone:min-h-11",
                      index === active && "bg-(--sel)",
                    )}
                  >
                    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block truncate text-body">{t(item.title)}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {settingsSearchItemLocation(item, t)}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
