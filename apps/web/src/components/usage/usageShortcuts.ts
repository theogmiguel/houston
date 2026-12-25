import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@houston-app/contracts";
import { resolveShortcutCommand, type ShortcutEventLike } from "../../keybindings";

export const METRIC_OPTIONS = [
  { label: "Cost", command: "usage.cost" },
  { label: "Tokens", command: "usage.tokens" },
  { label: "Limits", command: "usage.limits" },
] as const satisfies readonly { label: string; command: KeybindingCommand }[];

export const WINDOW_OPTIONS = [
  { label: "24 hours", command: "usage.period.day" },
  { label: "7 days", command: "usage.period.week" },
  { label: "30 days", command: "usage.period.month" },
  { label: "90 days", command: "usage.period.quarter" },
] as const satisfies readonly { label: string; command: KeybindingCommand }[];

export function resolveUsageShortcut(
  event: ShortcutEventLike & { target: EventTarget | null },
  keybindings: ResolvedKeybindingsConfig,
) {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest(
        '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal])',
      ))
  ) {
    return null;
  }

  return resolveShortcutCommand(event, keybindings, {
    context: { usagePageOpen: true },
  });
}

export function isUsagePagePath(pathname: string): boolean {
  return pathname === "/usage";
}
