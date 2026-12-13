import { translate } from "../../i18n/translate";

/** The unversioned releases page `docs/user/install.md` already sends readers to. */
export const INVITE_RELEASES_URL = "https://github.com/theogmiguel/houston/releases";

const INVITE_MESSAGE_SOURCE =
  "I have been using Houston, a local-first desktop app for coding agents. " +
  "It is available for Windows (download the installer) and for Linux (download the .deb or .AppImage, choosing by architecture). " +
  "Get it here: {url}";

/** The one invite message for the interface locale: both platforms, the releases link, nothing personal. */
export function inviteMessage(locale: string): string {
  return translate(locale, INVITE_MESSAGE_SOURCE, { url: INVITE_RELEASES_URL });
}
