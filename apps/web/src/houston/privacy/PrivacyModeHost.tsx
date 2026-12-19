import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@houston-app/shared/composerContextClipboard";
import { useEffect } from "react";

import { PrivacyPill } from "~/components/ui/privacy-pill";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { selectionTextWithOriginals, startDomMasker } from "./domMasker";
import { createTextMasker } from "./maskText";
import { usePrivacyIdentity } from "./usePrivacyIdentity";

/** Switches privacy mode and persists it; the toggle shortcut and the pill both end here. */
export function setPrivacyMode(enabled: boolean): Promise<void> {
  return updateClientSettings({ privacyModeEnabled: enabled });
}

// Bubbling, so it runs after a component's own copy handler (the markdown view writes the selected
// DOM, which holds the markers) and has the last word on what reaches the clipboard.
function writeOriginalsOnCopy(event: ClipboardEvent): void {
  const { clipboardData } = event;
  const selection = window.getSelection();
  if (selection === null || clipboardData === null) return;
  const originals = selectionTextWithOriginals(selection);
  if (originals === null) return;
  const contextFragment = clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME);
  clipboardData.setData("text/plain", originals.text);
  clipboardData.setData(
    "text/html",
    contextFragment
      ? encodeComposerContextClipboardHtml(originals.text, contextFragment, originals.html)
      : originals.html,
  );
  event.preventDefault();
}

/**
 * Masks personal data on screen while privacy mode is on. Stored data, requests and what the
 * copy buttons write are untouched; only what the page shows changes.
 */
export function PrivacyModeHost() {
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  const identity = usePrivacyIdentity(enabled);
  const masker = createTextMasker(identity);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- keeps the document's text masked, and the copy listener attached, only while privacy mode is on
  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.dataset.privacyMode = "on";
    // The head holds the document title, which the window title bar shows.
    const dom = startDomMasker([document.body, document.head], masker);
    document.addEventListener("copy", writeOriginalsOnCopy);
    return () => {
      document.removeEventListener("copy", writeOriginalsOnCopy);
      dom.stop();
      delete root.dataset.privacyMode;
    };
  }, [enabled, masker]);

  return null;
}

/** The "Privacy on" pill while privacy mode is on; pressing it turns the mode off. */
export function PrivacyModePill({ className }: { className?: string }) {
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  return enabled ? (
    <PrivacyPill
      {...(className === undefined ? {} : { className })}
      onClick={() => void setPrivacyMode(false)}
    />
  ) : null;
}
