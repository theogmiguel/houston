import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { PHONE_PAGE_BAR_CLS } from "../ui/phone-recipes";

/**
 * The bar above a settings page: the breadcrumb and, at the end, the page's actions. The end keeps
 * clear of the native window buttons (`--workspace-native-controls-inset`) in a frameless window,
 * whatever the width: a narrow window turns the page into a phone page that fills the window up to
 * its top edge, where those buttons sit.
 */
export function SettingsContentHeader({
  phone,
  back,
  breadcrumb,
  children,
}: {
  readonly phone: boolean;
  /** The phone's way back to the section list. */
  readonly back?: ReactNode;
  readonly breadcrumb: ReactNode;
  /** The page's actions, shown at the end. */
  readonly children: ReactNode;
}) {
  return (
    <header
      data-drag-region="deep"
      data-slot="settings-content-header"
      className={cn(
        phone ? PHONE_PAGE_BAR_CLS : "flex h-12 shrink-0 items-center gap-2 ps-5 pe-3",
        "custom-chrome:pe-(--workspace-native-controls-inset)",
      )}
    >
      {back}
      {breadcrumb}
      <div className="ms-auto flex items-center gap-1">{children}</div>
    </header>
  );
}
