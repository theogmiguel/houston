import { PrivacyNote } from "~/components/ui/privacy-pill";
import { useClientSettings } from "~/hooks/useSettings";

/**
 * The terminal draws on a canvas and the process owns what it prints, so privacy mode cannot mask
 * it without changing cell widths; this tells the person recording that it stays readable.
 */
export function PrivacyTerminalNote() {
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  if (!enabled) return null;
  return <PrivacyNote className="right-2 bottom-1.5">Terminal output isn’t masked</PrivacyNote>;
}
