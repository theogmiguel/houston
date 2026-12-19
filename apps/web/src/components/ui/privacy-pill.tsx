import type { ReactNode } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";

/**
 * The "Privacy on" status pill. It sits in the flow of the chrome that holds it (the sidebar's
 * brand row, or the title bar beside the sidebar toggle once the sidebar is closed), so it never
 * covers a header. A button: pressing it turns privacy mode off.
 */
function PrivacyPill({ onClick, className }: { onClick: () => void; className?: string }) {
  const t = useT();
  return (
    <button
      type="button"
      data-slot="privacy-pill"
      aria-label={t("Privacy on. Click to turn off.")}
      onClick={onClick}
      className={cn(
        "pointer-events-auto flex h-4.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-popover px-2 font-medium text-3xs text-foreground shadow-sm outline-none ring-ring [-webkit-app-region:no-drag] hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset",
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />
      {t("Privacy on")}
    </button>
  );
}

/** A quiet one-line caption laid over the corner of the surface it qualifies. */
function PrivacyNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-slot="privacy-note"
      className={cn(
        "pointer-events-none absolute z-20 rounded-sm bg-popover/90 px-1.5 py-0.5 text-3xs text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

export { PrivacyNote, PrivacyPill };
