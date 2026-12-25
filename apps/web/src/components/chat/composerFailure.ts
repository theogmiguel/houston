import type { OrchestrationV2TurnItem, RunId } from "@houston-app/contracts";
import { CHATGPT_WORKSPACE_ADMIN_REQUEST } from "@houston-app/shared/usageLimits";
import { createContext, useContext } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { toastManager } from "../ui/toast";

export function copyAdminRequest() {
  void writeTextToClipboard(CHATGPT_WORKSPACE_ADMIN_REQUEST, "admin request").then(
    () =>
      toastManager.add({
        type: "success",
        title: "Request copied",
        description: "Send it to your workspace admin.",
      }),
    () => toastManager.add({ type: "error", title: "Could not copy the request" }),
  );
}

export function getThreadErrorBannerMessage(error: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(error);
  } catch {
    return error;
  }
  if (typeof payload !== "object" || payload === null || !("error" in payload)) {
    return error;
  }
  const nestedError = payload.error;
  if (typeof nestedError !== "object" || nestedError === null || !("message" in nestedError)) {
    return error;
  }
  return typeof nestedError.message === "string" && nestedError.message.trim().length > 0
    ? nestedError.message
    : error;
}

export function getThreadErrorBannerKey(threadKey: string, error: string | null): string | null {
  return error === null ? null : `${threadKey}\u0000${error}`;
}

export function shouldShowThreadErrorBanner(
  threadKey: string,
  error: string | null,
  isDismissed: boolean,
): boolean {
  return getThreadErrorBannerKey(threadKey, error) !== null && !isDismissed;
}

/** What the composer says about a failure right now. */
export interface ComposerFailure {
  /** The error in the tray; null once it is dismissed or absent. */
  readonly error: string | null;
  /** The run whose usage limit has a line in the tray. */
  readonly limitRunId: RunId | null;
}

const ComposerFailureContext = createContext<ComposerFailure>({ error: null, limitRunId: null });
export const ComposerFailureProvider = ComposerFailureContext.Provider;

/** Whether the composer already shows this failure, so the timeline need not. */
export function useComposerShowsFailure(item: OrchestrationV2TurnItem | undefined): boolean {
  const { error, limitRunId } = useContext(ComposerFailureContext);
  if (item?.type !== "error") return false;
  if (item.failure.class === "usage_limit" && item.runId !== null && item.runId === limitRunId) {
    return true;
  }
  const shown = error?.trim() ?? "";
  const message = item.failure.message.trim();
  return (
    shown.length > 0 && message.length > 0 && (shown.includes(message) || message.includes(shown))
  );
}

const sessionDismissedThreadErrorBannerKeys = new Set<string>();

export function dismissThreadErrorBannerForSession(bannerKey: string | null): void {
  if (bannerKey !== null) {
    sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  }
}

export function isThreadErrorBannerDismissedForSession(bannerKey: string | null): boolean {
  return bannerKey !== null && sessionDismissedThreadErrorBannerKeys.has(bannerKey);
}
