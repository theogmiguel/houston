import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";

import { useT } from "../../../i18n/useT";
import { useOpenProviderInstanceId } from "../openProviderInstance";
import {
  normalizeSettingsPathname,
  SETTINGS_INNER_SCREENS,
  SETTINGS_TABS,
  settingsSectionDomId,
} from "./sections";

/** The back row of a page one level below a tab: the tab's name and the screen's title. */
export function InnerScreenBar() {
  const t = useT();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const instanceId = useOpenProviderInstanceId();
  const screen = SETTINGS_INNER_SCREENS[pathname];
  const tab = SETTINGS_TABS.find((candidate) => candidate.value === screen?.tab);
  if (!screen || !tab) return null;

  return (
    <div className="flex min-w-0 items-center gap-2 text-body">
      <Link
        to={tab.to}
        hash={settingsSectionDomId(screen.section)}
        state={{ settingsTargetHighlight: false }}
        className="flex shrink-0 items-center gap-1.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-phone:min-h-11"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        {t(tab.label)}
      </Link>
      {/* An agent's screen draws its own title, with the instance and machine to switch. */}
      {instanceId === undefined ? (
        <>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
          <h2 className="min-w-0 truncate text-heading font-semibold">{t(screen.title)}</h2>
        </>
      ) : null}
    </div>
  );
}
