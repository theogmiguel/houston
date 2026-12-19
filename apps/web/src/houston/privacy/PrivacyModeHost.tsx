import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@houston-app/shared/composerContextClipboard";
import { useEffect } from "react";

import { PrivacyPill } from "~/components/ui/privacy-pill";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { htmlWithOriginals, selectionMasks, startDomMasker, textWithOriginals } from "./domMasker";
import { createTextMasker } from "./maskText";
import { usePrivacyIdentityKey } from "./usePrivacyIdentity";

/** Switches privacy mode and persists it; the toggle shortcut and the pill both end here. */
export function setPrivacyMode(enabled: boolean): Promise<void> {
  return updateClientSettings({ privacyModeEnabled: enabled });
}

// Bubbling, so it runs after a component's own copy handler. The markdown view has already
// written its markdown and HTML from the selected DOM, which holds the markers: those keep their
// structure and get the originals put back; only a copy nothing wrote is built from the selection.
function writeOriginalsOnCopy(event: ClipboardEvent): void {
  const { clipboardData } = event;
  const selection = window.getSelection();
  if (selection === null || clipboardData === null) return;
  const masks = selectionMasks(selection);
  if (masks === null) return;
  const contextFragment = clipboardData.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME);

  const writtenText = clipboardData.getData("text/plain");
  const writtenHtml = clipboardData.getData("text/html");
  const restoredText = writtenText === "" ? null : textWithOriginals(writtenText, masks.edits);
  const restoredHtml = writtenHtml === "" ? null : htmlWithOriginals(writtenHtml, masks.edits);
  if (restoredText !== null && restoredHtml !== null) {
    clipboardData.setData("text/plain", restoredText);
    clipboardData.setData("text/html", restoredHtml);
    event.preventDefault();
    return;
  }

  const text = textWithOriginals(selection.toString(), masks.edits);
  if (text === null) return;
  clipboardData.setData("text/plain", text);
  clipboardData.setData(
    "text/html",
    contextFragment
      ? encodeComposerContextClipboardHtml(text, contextFragment, masks.html)
      : masks.html,
  );
  event.preventDefault();
}

/**
 * Masks personal data on screen while privacy mode is on. Stored data, requests and what the
 * copy buttons write are untouched; only what the page shows changes.
 */
export function PrivacyModeHost() {
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  // Built from the key's value, so a state push that changes no name keeps the masker, its memo
  // and the document's masked text.
  const identityKey = usePrivacyIdentityKey(enabled);
  const masker = createTextMasker({ accountNames: JSON.parse(identityKey) as string[] });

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
