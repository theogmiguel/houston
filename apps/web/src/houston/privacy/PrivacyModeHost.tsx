import { lazy, Suspense } from "react";

import { PrivacyPill } from "~/components/ui/privacy-pill";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

// The masking engine loads on first use, so a cold start that never turns privacy on skips it.
const PrivacyMasking = lazy(() =>
  import("./PrivacyMasking").then((module) => ({ default: module.PrivacyMasking })),
);

/** Switches privacy mode and persists it; the toggle shortcut and the pill both end here. */
export function setPrivacyMode(enabled: boolean): Promise<void> {
  return updateClientSettings({ privacyModeEnabled: enabled });
}

/** Mounts the masking engine while privacy mode is on. */
export function PrivacyModeHost() {
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  return enabled ? (
    <Suspense fallback={null}>
      <PrivacyMasking />
    </Suspense>
  ) : null;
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
