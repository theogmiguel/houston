import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { minuteTick } from "@houston-app/client-runtime/clock";
import { useCallback, useSyncExternalStore } from "react";

import { formatRelativeTimeLabel } from "../../timestampFormat";

export function compactSidebarTimeLabel(label: string): string {
  if (label === "just now") return "now";
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

export function threadTimeTimestamp(
  thread: Pick<EnvironmentThreadShell, "latestUserMessageAt" | "updatedAt">,
): string {
  return thread.latestUserMessageAt ?? thread.updatedAt;
}

/**
 * A relative label that re-renders only when its text changes: the snapshot is the label, so
 * a minute tick that leaves "13h" as "13h" does not repaint the row.
 */
function useRelativeLabel(read: (nowMinute: string) => string): string {
  const snapshot = useCallback(() => read(minuteTick.getSnapshot()), [read]);
  return useSyncExternalStore(minuteTick.subscribe, snapshot, snapshot);
}

/** The rail row's age without the trailing "ago"; "just now" keeps its word. */
export function rowAgeText(timestamp: string, nowMinute: string): string {
  return formatRelativeTimeLabel(timestamp, Date.parse(`${nowMinute}:00.000Z`)).replace(
    / ago$/,
    "",
  );
}

/** The rail row's age text, ticking with the minute but repainting only when it changes. */
export function ThreadTimeText({ timestamp }: { timestamp: string }) {
  const read = useCallback((nowMinute: string) => rowAgeText(timestamp, nowMinute), [timestamp]);
  const label = useRelativeLabel(read);
  return <>{label}</>;
}

/**
 * The rail's relative age in the board's vocabulary: now, 4m, 2h, 3d. It
 * subscribes to the minute tick itself, so only this label re-renders.
 */
export function SidebarRowTime({ timestamp }: { timestamp: string | null }) {
  const read = useCallback(
    (nowMinute: string) =>
      timestamp === null
        ? ""
        : compactSidebarTimeLabel(
            formatRelativeTimeLabel(timestamp, Date.parse(`${nowMinute}:00.000Z`)),
          ),
    [timestamp],
  );
  const label = useRelativeLabel(read);
  return timestamp === null ? null : (
    <span className="text-2xs text-secondary-label tabular-nums">{label}</span>
  );
}
