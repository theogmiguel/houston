import { sourceControlClients } from "@houston-app/client-runtime/source-control-clients";
import { ExternalLinkIcon, PaletteIcon } from "lucide-react";
import { createElement, useEffect, useRef, useState } from "react";

import { useT } from "../../i18n/useT";
import {
  importOpenVsxThemeExtension,
  type OpenVsxThemeExtension,
  type OpenVsxThemeSort,
} from "../../openVsxThemes";
import { sourceControlIcon } from "../../sourceControlPresentation";
import {
  getCustomThemes,
  getStoredCustomThemeCollection,
  replaceCustomThemeCollection,
  type ThemeDefinition,
} from "../../themePalette";
import { Alert, AlertDescription } from "../ui/alert";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { SettingsGroup } from "./SettingsGroup";
import { getActiveLocale } from "../../i18n/locale";
import { createThemeSearch } from "./themeSearch";

// English keeps the browser's own grouping; another interface language formats in its own.
const downloadFormat = () => {
  const locale = getActiveLocale();
  return new Intl.NumberFormat(locale === "en" ? undefined : locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
};
const SORT_OPTIONS: ReadonlyArray<{ value: OpenVsxThemeSort; label: string }> = [
  { value: "downloadCount", label: "Most downloaded" },
  { value: "rating", label: "Best rated" },
  { value: "timestamp", label: "Newest" },
  { value: "relevance", label: "Most relevant" },
];

function SourceLink({ name, url }: { readonly name: string; readonly url: string }) {
  const t = useT();
  let host: string | null = null;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {}
  const definition = host === null ? undefined : sourceControlClients.findByPublicDomain(host);
  return (
    <Button
      aria-label={t("View source for {name}", { name })}
      render={<a href={url} rel="noreferrer" target="_blank" />}
      size="icon-micro"
      variant="ghost-muted"
    >
      {definition ? (
        createElement(sourceControlIcon(definition), { className: "size-3.5" })
      ) : (
        <ExternalLinkIcon className="size-3.5" />
      )}
    </Button>
  );
}

/**
 * The Open VSX matches for what was typed into the gallery's search. Nothing is requested until
 * there is a query.
 */
export function ThemeCommunityResults({
  query,
  submitted,
  onInstalled,
}: {
  readonly query: string;
  /** Bumped by Enter, which searches again even for the query already shown. */
  readonly submitted: number;
  readonly onInstalled: (
    themes: ReadonlyArray<ThemeDefinition>,
    context: { updated: boolean },
  ) => void;
}) {
  const t = useT();
  const [sortBy, setSortBy] = useState<OpenVsxThemeSort>("downloadCount");
  const [results, setResults] = useState<ReadonlyArray<OpenVsxThemeExtension> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<OpenVsxThemeExtension | null>(null);
  const searchRef = useRef<ReturnType<typeof createThemeSearch> | null>(null);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- owns the Open VSX requests of this visit and aborts them on leave
  useEffect(() => {
    const controller = new AbortController();
    searchRef.current = createThemeSearch(
      { setResults, setError, setIsSearching },
      controller.signal,
    );
    return () => controller.abort();
  }, []);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- hands the typed query to the debounced search
  useEffect(() => {
    searchRef.current?.setQuery(query);
  }, [query]);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Enter in the search field asks again
  useEffect(() => {
    if (submitted > 0) searchRef.current?.searchNow();
  }, [submitted]);

  const install = async (extension: OpenVsxThemeExtension, allowUpdate: boolean) => {
    const themeSearch = searchRef.current;
    if (!themeSearch) return;
    setError(null);
    let installedCollection: ReadonlyArray<ThemeDefinition>;
    try {
      installedCollection = getStoredCustomThemeCollection(extension.collectionId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Installed themes could not be read."));
      return;
    }
    const updated = installedCollection.length > 0;
    if (updated && !allowUpdate) {
      setPendingUpdate(extension);
      return;
    }
    const signal = themeSearch.beginInstall();
    setInstallingId(extension.id);
    try {
      const themes = await importOpenVsxThemeExtension(extension, signal);
      if (!signal.aborted) {
        onInstalled(
          replaceCustomThemeCollection(extension.collectionId, themes, {
            expectedCollection: installedCollection,
          }),
          { updated },
        );
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : t("That theme could not be added."));
      }
    }
    if (themeSearch.endInstall(signal)) setInstallingId(null);
  };

  if (query.trim() === "") return null;

  return (
    <section aria-labelledby="theme-community-heading" className="space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-4">
        <h3
          id="theme-community-heading"
          className="flex items-center gap-2 text-heading font-semibold"
        >
          <PaletteIcon aria-hidden className="size-4 text-muted-foreground" />
          {t("From the community")}
        </h3>
        {results && results.length > 1 ? (
          <Select
            disabled={installingId !== null}
            value={sortBy}
            onValueChange={(value) => {
              const next = SORT_OPTIONS.find((option) => option.value === value)?.value;
              if (!next) return;
              setSortBy(next);
              searchRef.current?.setSortBy(next);
            }}
          >
            <SelectTrigger
              variant="ghost"
              size="sm"
              className="w-auto"
              aria-label={t("Sort themes")}
            >
              <SelectValue>
                {t(SORT_OPTIONS.find((option) => option.value === sortBy)!.label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SORT_OPTIONS.map((option) => (
                <SelectItem key={option.value} hideIndicator value={option.value}>
                  {t(option.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
      </div>

      <div className="sr-only" role="status">
        {!isSearching && results
          ? results.length === 1
            ? t("1 community theme found.")
            : t("{count} community themes found.", { count: results.length })
          : ""}
      </div>

      {error ? (
        <Alert variant="error" role="alert">
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words">{error}</span>
              <Button size="xs" variant="outline" onClick={() => searchRef.current?.searchNow()}>
                {t("Try again")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {isSearching && results === null ? (
        <p className="flex items-center gap-2 py-2 text-body text-muted-foreground">
          <Spinner /> {t("Searching themes...")}
        </p>
      ) : null}

      {results?.length === 0 ? (
        <p className="py-2 text-body text-muted-foreground">{t("No community themes found")}</p>
      ) : null}

      {results && results.length > 0 ? (
        <SettingsGroup className="rounded-(--r-group) border-(--card-edge)">
          {results.map((extension) => {
            const installing = installingId === extension.id;
            const installed = getCustomThemes().some(
              (theme) => theme.collection?.id === extension.collectionId,
            );
            const action = installed ? "Update" : "Add";
            const progress = installed ? "Updating..." : "Adding...";
            return (
              <div
                key={extension.id}
                data-slot="settings-row"
                className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-body"
              >
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate">{extension.name}</span>
                  <span className="truncate text-muted-foreground">{extension.publisher}</span>
                </span>
                {extension.sourceUrl ? (
                  <SourceLink name={extension.name} url={extension.sourceUrl} />
                ) : null}
                <span className="text-muted-foreground tabular-nums max-phone:hidden">
                  {t("{count} downloads", {
                    count: downloadFormat().format(extension.downloadCount),
                  })}
                </span>
                <Button
                  aria-label={t(
                    installing
                      ? installed
                        ? "Updating {name}"
                        : "Adding {name}"
                      : installed
                        ? "Update {name}"
                        : "Add {name}",
                    { name: extension.name },
                  )}
                  disabled={installingId !== null}
                  size="xs"
                  variant="outline"
                  onClick={() => void install(extension, false)}
                >
                  {installing ? <Spinner /> : null}
                  {t(installing ? progress : action)}
                </Button>
              </div>
            );
          })}
        </SettingsGroup>
      ) : null}

      <AlertDialog
        open={pendingUpdate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingUpdate(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Update “{name}”?", { name: pendingUpdate?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "This replaces its installed variants, including any local edits. Variants no longer in the extension will be removed.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{t("Cancel")}</AlertDialogClose>
            <Button
              onClick={() => {
                const extension = pendingUpdate;
                setPendingUpdate(null);
                if (extension) void install(extension, true);
              }}
            >
              {t("Update theme")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
