import { useClientSettings, useClientSettingsHydrated } from "./hooks/useSettings";

const WEB_ADDRESS = /^(?:https?:|\/\/)/i;

/**
 * The gate every website icon goes through: unless icons are wanted, an address on the web
 * is no address, and the caller shows its generic icon.
 */
export function useWebsiteIconSource(): (url: string | null) => string | null {
  // Until the saved settings are read, nobody knows that the switch is on.
  const hydrated = useClientSettingsHydrated();
  const enabled = useClientSettings((settings) => settings.websiteIconsEnabled);
  return (url) => (url !== null && WEB_ADDRESS.test(url) && !(hydrated && enabled) ? null : url);
}
