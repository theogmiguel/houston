import type { DesktopTrayState } from "@houston-app/contracts";
import { useEffect, useState } from "react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

/** Only shown when the desktop has a working tray; without one it cannot hide anything. */
const TRAY_LABELS = { tray: "Keeps Houston in the tray", quit: "Quits Houston" } as const;

export function KeepInTraySetting() {
  const bridge = window.hostBridge;
  const [state, setState] = useState<DesktopTrayState | null | undefined>(() =>
    bridge?.trayState ? undefined : null,
  );
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- reads the native tray's persisted state, which has no atom source
  useEffect(() => {
    if (!bridge?.trayState) return;
    let active = true;
    void bridge
      .trayState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => {
        if (active) setState(null);
      });
    return () => {
      active = false;
    };
  }, [bridge]);

  if (!state?.available) return null;

  return (
    <SettingsRow
      {...searchableSetting("keep-in-tray")}
      description="Closing the window hides Houston instead of quitting. Agents keep running, and the tray icon shows what they are doing."
      status={error}
      control={
        <Select
          value={state.keepInTray ? "tray" : "quit"}
          disabled={updating}
          onValueChange={async (value) => {
            if (!bridge?.setKeepInTray || (value !== "tray" && value !== "quit")) return;
            const checked = value === "tray";
            setError(null);
            setUpdating(true);
            try {
              const next = await bridge.setKeepInTray(checked);
              if (next) setState(next);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Could not save the tray setting.");
            }
            setUpdating(false);
          }}
        >
          <SelectTrigger size="sm" aria-label="Closing the window">
            <SelectValue>{state.keepInTray ? TRAY_LABELS.tray : TRAY_LABELS.quit}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem hideIndicator value="tray">
              {TRAY_LABELS.tray}
            </SelectItem>
            <SelectItem hideIndicator value="quit">
              {TRAY_LABELS.quit}
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}
