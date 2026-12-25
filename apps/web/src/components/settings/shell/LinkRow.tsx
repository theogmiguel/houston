import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useT } from "../../../i18n/useT";
import { useOptionalSettingsScope } from "../SettingsScopeContext";
import { useSettingsSearchTarget } from "../settingsLayout";

/** A row that opens another screen. */
export function LinkRow({
  id,
  label,
  value,
  icon: Icon,
  to,
  search,
  hash,
  projectVisible = false,
}: {
  readonly id?: string;
  readonly label: ReactNode;
  readonly value?: ReactNode;
  readonly icon?: LucideIcon;
  readonly to: NonNullable<LinkProps["to"]>;
  readonly search?: LinkProps["search"];
  readonly hash?: string;
  /** Keeps the row under a chosen project. */
  readonly projectVisible?: boolean;
}) {
  const t = useT();
  const targetRef = useSettingsSearchTarget<HTMLAnchorElement>(id);
  const scopeKind = useOptionalSettingsScope()?.scope.kind;
  if ((scopeKind === "project" || scopeKind === "checkout") && !projectVisible) return null;

  return (
    <Link
      ref={targetRef}
      {...(id === undefined ? {} : { id })}
      to={to}
      {...(search === undefined ? {} : { search })}
      {...(hash === undefined ? {} : { hash })}
      data-slot="settings-row"
      className="flex min-h-11 items-center gap-3 px-4 py-2 text-body outline-none hover:bg-hover/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
      <span className="min-w-0 flex-1 truncate">
        {typeof label === "string" ? t(label) : label}
      </span>
      {value === undefined ? null : (
        <span className="min-w-0 truncate text-muted-foreground">{value}</span>
      )}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}
