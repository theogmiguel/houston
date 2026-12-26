import { FilmIcon, ImageIcon, Music2Icon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { create } from "zustand";

import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useT } from "../../i18n/useT";
import { Button } from "../ui/button";
import { MediaPlaceholder } from "../ui/media-placeholder";
import { MediaActions, type MediaActionSource } from "./MediaActions";

const WEB_ADDRESS = /^(?:https?:|\/\/)/i;

/**
 * Addresses loaded by hand, for this window only. Held by full address, never by host:
 * a path or a query can carry data.
 */
const useLoadedAddresses = create<{ readonly loaded: ReadonlySet<string> }>(() => ({
  loaded: new Set(),
}));

/** Whether this address still waits for a click. */
export function isRemoteMediaHeld(url: string): boolean {
  return (
    WEB_ADDRESS.test(url) &&
    !getClientSettings().autoLoadWebMedia &&
    !useLoadedAddresses.getState().loaded.has(url)
  );
}

const KINDS = {
  image: { Icon: ImageIcon, name: "Web image", load: "Load image from {host}" },
  video: { Icon: FilmIcon, name: "Web video", load: "Load video from {host}" },
  audio: { Icon: Music2Icon, name: "Web audio", load: "Load audio from {host}" },
} as const;

/**
 * Renders `children`, which fetch `url`, only once that is allowed. Until then no element
 * may carry the address in a way the browser would fetch.
 */
export function RemoteMediaGate({
  url,
  kind,
  alt,
  copyMarkdown,
  actionsSource,
  children,
}: {
  /** The address the children would fetch; null when they fetch nothing from the web. */
  readonly url: string | null;
  readonly kind: keyof typeof KINDS;
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly children: ReactNode;
}) {
  const t = useT();
  const automatic = useClientSettings((settings) => settings.autoLoadWebMedia);
  const loaded = useLoadedAddresses((state) => url !== null && state.loaded.has(url));
  if (url === null || !WEB_ADDRESS.test(url) || automatic || loaded) return children;

  const { Icon, name, load } = KINDS[kind];
  const host = URL.canParse(url, window.location.href)
    ? new URL(url, window.location.href).host
    : url;
  const allow = (event: MouseEvent) => {
    // The placeholder can sit inside a link, which this click must not follow.
    event.preventDefault();
    event.stopPropagation();
    useLoadedAddresses.setState((state) => ({ loaded: new Set(state.loaded).add(url) }));
  };
  const placeholder = (
    <MediaPlaceholder data-markdown-copy={copyMarkdown}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span data-thread-find-ignore className="min-w-0 truncate">
        {[t(name), host, alt].filter(Boolean).join(" · ")}
      </span>
      <Button
        data-thread-find-ignore
        type="button"
        size="xs"
        variant="outline"
        className="shrink-0"
        aria-label={t(load, { host })}
        onClick={allow}
      >
        {t("Load")}
      </Button>
    </MediaPlaceholder>
  );
  return actionsSource ? (
    <MediaActions source={actionsSource}>{placeholder}</MediaActions>
  ) : (
    placeholder
  );
}
