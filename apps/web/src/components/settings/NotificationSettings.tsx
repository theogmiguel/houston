import { settlePromise } from "@houston-app/client-runtime/state/runtime";
import { useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
  waitingNotificationMode,
} from "../../threadNotifications";
import { OptionRow } from "./shell/OptionRow";
import { ValueSelect } from "./tabs/threads/ValueSelect";
import { searchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type NotificationMode = keyof typeof NOTIFICATION_MODE_LABELS;
type AlertRow = "waiting" | "finished";

const MODE_OPTIONS = (Object.keys(NOTIFICATION_MODE_LABELS) as NotificationMode[]).map((value) => ({
  value,
  label: NOTIFICATION_MODE_LABELS[value],
}));

/** The two alert rows: what a question or approval does, and what a finished or failed run does. */
export function NotificationSettings() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const finished = settings.notificationMode;
  const waiting = waitingNotificationMode(settings);
  const [permission, setPermission] = useState<{ row: AlertRow; message: string } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const desktopNotifier = window.hostBridge?.notifyThread;

  const save = (row: AlertRow, mode: NotificationMode) =>
    updateSettings(
      row === "waiting"
        ? { waitingNotificationMode: mode }
        : // An unset waiting mode follows this one, so keep what it means before changing it.
          { notificationMode: mode, waitingNotificationMode: waiting },
    );

  const applyMode = async (row: AlertRow, value: NotificationMode) => {
    setPermission(null);
    const refuse = (message: string) => setPermission({ row, message });
    if (hasNotificationSound(value)) unlockNotificationAudio();
    if (hasDesktopNotifications(value) && desktopNotifier) {
      const support = await window.hostBridge
        ?.notificationsSupported()
        .catch(() => ({ supported: false, reason: null }));
      if (!support?.supported) {
        refuse(
          support?.reason
            ? `This computer cannot show notifications: ${support.reason} Sound only is still available.`
            : "This computer has no running notification service. Sound only is still available.",
        );
        return;
      }
      save(row, value);
      return;
    }
    if (hasDesktopNotifications(value)) {
      if (typeof Notification === "undefined" || !window.isSecureContext) {
        refuse(
          "Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.",
        );
        return;
      }
      setRequesting(true);
      const result = await settlePromise(() => Notification.requestPermission());
      setRequesting(false);
      if (result._tag === "Failure") {
        refuse("Notifications are unavailable in this browser. Sound only is still available.");
        return;
      }
      if (result.value !== "granted") {
        refuse(
          "Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.",
        );
        return;
      }
    }
    save(row, value);
  };

  const row = (
    id: "waiting-notifications" | "thread-notifications",
    alert: AlertRow,
    mode: NotificationMode,
  ) => (
    <OptionRow
      {...searchableSetting(id)}
      status={permission?.row === alert ? permission.message : null}
      control={
        <ValueSelect
          label={searchableSetting(id).title}
          disabled={requesting}
          value={mode}
          options={MODE_OPTIONS}
          onChange={(value) => void applyMode(alert, value)}
        />
      }
    />
  );

  return (
    <>
      {row("waiting-notifications", "waiting", waiting)}
      {row("thread-notifications", "finished", finished)}
    </>
  );
}
