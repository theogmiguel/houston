import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useT } from "../../../i18n/useT";
import { SETTINGS_BACK_LINK_CLS, SETTINGS_TITLE_CLS } from "../../ui/settings-shell-recipes";
import { useOpenProviderInstanceId } from "../openProviderInstance";
import { findSettingsSection, normalizeSettingsPathname, SETTINGS_INNER_SCREENS } from "./sections";
import { useSettingsSection } from "./useSettingsSection";

/** The title of a section or screen, under the way back when a section opened it. */
export function SettingsScreenHeader({ action }: { readonly action?: ReactNode }) {
  const t = useT();
  const pathname = useLocation({
    select: (location) => normalizeSettingsPathname(location.pathname),
  });
  const instanceId = useOpenProviderInstanceId();
  const shown = useSettingsSection();
  const screen = SETTINGS_INNER_SCREENS[pathname];
  const parent = screen ? findSettingsSection(screen.section) : undefined;
  const title = shown?.title ?? screen?.title;
  if (title === undefined) return null;

  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      {/* A screen listed among the sections has none to go back to. */}
      {parent && parent.section.to !== pathname ? (
        <Link
          to={parent.tab.to}
          search={{ section: parent.section.id }}
          className={SETTINGS_BACK_LINK_CLS}
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t(parent.section.title)}
        </Link>
      ) : null}
      {/* An agent's screen draws its own title, with the instance and machine to switch. */}
      {instanceId === undefined ? (
        <div className="flex min-h-7 w-full min-w-0 items-center gap-4">
          <h2 className={SETTINGS_TITLE_CLS}>{t(title)}</h2>
          {action ? <div className="ms-auto shrink-0">{action}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
