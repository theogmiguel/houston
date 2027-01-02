import { BookmarkIcon, FileIcon, ImageIcon, XIcon } from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { assistantCitationsToPlainText } from "@houston-app/shared/assistantCitations";

import { cn } from "~/lib/utils";
import { useT } from "~/i18n/useT";
import type { Translate } from "~/i18n/useT";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { overlayMotionFromEdge } from "../ui/overlayMotion";
import { ScrollArea } from "../ui/scroll-area";
import { type PromptStashEntry } from "../../promptStashStore";

const SNIPPET_MAX_CHARS = 90;

const WHITESPACE_RUN = /\s+/g;

// The drawer portals out of its composer, so DOM ancestry cannot name the form it serves.
const drawerForms = new WeakMap<Element, RefObject<HTMLFormElement | null>>();

/** Whether an open stash drawer closes on Escape pressed at this target. */
export function stashDrawerTakesEscape(drawer: Element, target: Element) {
  return (
    target === target.ownerDocument.body ||
    !!target.closest('[data-prompt-stash-badge="true"]') ||
    drawer.contains(target) ||
    !!drawerForms.get(drawer)?.current?.contains(target)
  );
}

function missingImageCount(entry: PromptStashEntry): number {
  return entry.droppedImageNames.length + (entry.unreadableImageNames?.length ?? 0);
}

function stashEntrySnippet(entry: PromptStashEntry, t: Translate): string {
  const trimmed = assistantCitationsToPlainText(entry.prompt).trim().replace(WHITESPACE_RUN, " ");
  if (trimmed.length > 0) {
    return trimmed.length > SNIPPET_MAX_CHARS ? `${trimmed.slice(0, SNIPPET_MAX_CHARS)}…` : trimmed;
  }
  const imageCount = entry.attachments.length + entry.droppedImageNames.length;
  const fileCount = entry.files?.length ?? 0;
  const attachmentCount = imageCount + fileCount;
  if (attachmentCount === 0) {
    return t("(empty)");
  }
  const label =
    imageCount > 0 && fileCount > 0 ? t("attachment") : fileCount > 0 ? t("file") : t("image");
  return attachmentCount === 1
    ? t("({count} {label})", { count: attachmentCount, label })
    : t("({count} {label}s)", { count: attachmentCount, label });
}

/** Window capture gives the open menu priority over composer key handlers. */
export const ComposerStashMenu = memo(function ComposerStashMenu(props: {
  entries: ReadonlyArray<PromptStashEntry>;
  stashShortcutLabel: string | null;
  composerFormRef: RefObject<HTMLFormElement | null>;
  onRestore: (entry: PromptStashEntry) => void;
  onDelete: (entry: PromptStashEntry) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { entries, stashShortcutLabel, composerFormRef, onRestore, onDelete, onClose } = props;
  const [highlightedId, setHighlightedId] = useState<string | null>(entries[0]?.id ?? null);

  const highlightedEntry = entries.find((entry) => entry.id === highlightedId) ?? entries[0];
  const drawerRef = useRef<HTMLDivElement>(null);
  // Both listeners read entries, highlight and callbacks at event time, so they subscribe
  // once for the menu's lifetime instead of on every highlight change.
  const closeOnOutsidePointer = useEffectEvent((event: PointerEvent) => {
    const drawer = drawerRef.current;
    if (
      (drawer && event.composedPath().includes(drawer)) ||
      (event.target instanceof Element && event.target.closest('[data-prompt-stash-badge="true"]'))
    ) {
      return;
    }
    onClose();
  });

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    // Escape from any composer control (such as the Stop voice button) closes the drawer,
    // because dictation leaves Escape to it; other keys stay with the composer's controls.
    if (event.key === "Escape") {
      if (target instanceof Element && stashDrawerTakesEscape(drawer, target)) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      return;
    }
    if (
      target !== document.body &&
      !(target instanceof Element && target.closest('[data-prompt-stash-badge="true"]')) &&
      !drawer.contains(target) &&
      !composerFormRef.current?.querySelector('textarea, [role="textbox"]')?.contains(target)
    ) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (entries.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const currentIndex = entries.findIndex((entry) => entry.id === highlightedEntry?.id);
      const offset = event.key === "ArrowDown" ? 1 : -1;
      const normalizedIndex = currentIndex >= 0 ? currentIndex : offset === 1 ? -1 : 0;
      const nextIndex = (normalizedIndex + offset + entries.length) % entries.length;
      setHighlightedId(entries[nextIndex]?.id ?? null);
      const nextButton =
        drawer.querySelectorAll<HTMLButtonElement>("[data-stash-restore]")[nextIndex];
      nextButton?.scrollIntoView({ block: "nearest" });
      if (drawer.contains(document.activeElement)) {
        nextButton?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.key === "Enter") {
      // Let the delete button handle Enter instead of restoring its row.
      if (event.target instanceof HTMLElement && event.target.closest("button[aria-label]")) {
        return;
      }
      if (!highlightedEntry) return;
      event.preventDefault();
      event.stopPropagation();
      onRestore(highlightedEntry);
      return;
    }
    if (event.key === "Backspace" && (event.metaKey || event.ctrlKey)) {
      if (!highlightedEntry) return;
      event.preventDefault();
      event.stopPropagation();
      onDelete(highlightedEntry);
    }
  });

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- registers the drawer's form and subscribes capture-phase pointerdown and keydown listeners for outside close and keyboard navigation
  useEffect(() => {
    const drawer = drawerRef.current;
    if (drawer) drawerForms.set(drawer, composerFormRef);
    const onPointerDown = (event: PointerEvent) => closeOnOutsidePointer(event);
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      if (drawer) drawerForms.delete(drawer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [composerFormRef]);

  return (
    <div
      ref={drawerRef}
      data-composer-stash-drawer="true"
      className={cn(
        overlayMotionFromEdge,
        // Sits in the tray's place and edge, so the list reads as the composer growing.
        "grid gap-px rounded-t-xl border border-b-0 border-(--card-edge) bg-(--surface-raised) p-1.5 text-body text-popover-foreground shadow-(--shadow-1)",
      )}
    >
      <ScrollArea radius="none" scrollFade className="h-auto max-h-[min(24rem,40dvh)]">
        <ul role="list" aria-label={t("Stashed prompts")} className="grid gap-px">
          {entries.length === 0 ? (
            <li className="flex min-h-8.5 items-center rounded-(--r-ctl) px-2 py-1.5 text-xs text-muted-foreground">
              {t("Nothing stashed yet.")}
              {stashShortcutLabel
                ? ` ${t("Press {shortcut} with a prompt in the composer to stash it.", {
                    shortcut: stashShortcutLabel,
                  })}`
                : null}
            </li>
          ) : (
            entries.map((entry) => {
              const highlighted = highlightedEntry?.id === entry.id;
              const imageCount = entry.attachments.length;
              const fileCount = entry.files?.length ?? 0;
              const droppedCount = missingImageCount(entry);
              return (
                <li
                  key={entry.id}
                  data-stash-entry={entry.id}
                  data-highlighted={highlighted || undefined}
                  className={cn(
                    "group/se relative flex h-8 items-center gap-2.5 rounded-(--r-ctl) ps-2 pe-1.5",
                    highlighted && "bg-(--sel)",
                  )}
                  onMouseMove={() => {
                    if (highlightedId !== entry.id) setHighlightedId(entry.id);
                  }}
                  onFocus={() => setHighlightedId(entry.id)}
                >
                  <BookmarkIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground outline-none before:absolute before:inset-0 before:rounded-(--r-ctl) focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring"
                    data-stash-restore={entry.id}
                    aria-label={t("Restore stashed prompt: {prompt}", {
                      prompt: stashEntrySnippet(entry, t),
                    })}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => onRestore(entry)}
                  >
                    {stashEntrySnippet(entry, t)}
                  </button>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    {entry.pendingImageCount ? (
                      <span>
                        {entry.pendingImageCount === 1
                          ? t("saving {count} image…", { count: entry.pendingImageCount })
                          : t("saving {count} images…", { count: entry.pendingImageCount })}
                      </span>
                    ) : droppedCount > 0 ? (
                      <span className="text-warning-foreground">
                        {droppedCount === 1
                          ? t("{count} image dropped", { count: droppedCount })
                          : t("{count} images dropped", { count: droppedCount })}
                      </span>
                    ) : null}
                    {imageCount > 0 ? (
                      <span className="inline-flex items-center gap-0.75 tabular-nums">
                        <ImageIcon className="size-3.25" aria-hidden />
                        {imageCount}
                      </span>
                    ) : null}
                    {fileCount > 0 ? (
                      <span className="inline-flex items-center gap-0.75 tabular-nums">
                        <FileIcon className="size-3.25" aria-hidden />
                        {fileCount}
                      </span>
                    ) : null}
                    <time
                      dateTime={entry.createdAt}
                      className="shrink-0 tabular-nums max-sm:hidden"
                    >
                      <RelativeTime timestamp={entry.createdAt} />
                    </time>
                    {highlighted ? (
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        className="relative z-10"
                        aria-label={t("Delete stashed prompt")}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => onDelete(entry)}
                      >
                        <XIcon />
                      </Button>
                    ) : null}
                  </span>
                </li>
              );
            })
          )}
        </ul>
      </ScrollArea>
    </div>
  );
});
