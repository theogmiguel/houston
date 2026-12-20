import { ChartNoAxesColumnIcon, MonitorIcon, MoonIcon, SettingsIcon, SunIcon } from "lucide-react";
import type { ReactNode } from "react";
import { memo } from "react";
import { Link, useNavigate } from "@tanstack/react-router";

import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { useIsPhone } from "../../mobile/usePhone";
import { cn } from "../../lib/utils";
import { HoustonWordmark } from "../HoustonWordmark";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../../environmentIdentification";
import { Badge } from "../ui/badge";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { nextRailThemeMode, railThemeLabel } from "./railTheme";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarUsageSummary } from "./SidebarUsageSummary";
import { SidebarUpdateArchitectureWarning } from "./SidebarUpdatePill";
import { SidebarUpdatesButton } from "./SidebarUpdatesButton";
import { observeResize } from "~/lib/observeResize";
import { useT } from "~/i18n/useT";
import { PrivacyModePill } from "~/houston/privacy/PrivacyModeHost";

/**
 * The rail's brand row: Houston's mark and name, the "Privacy on" pill while privacy mode is on,
 * and the sidebar's hide control at the right. It keeps the top bar's height so it lines up with the
 * window controls and the top bar of the pane beside it.
 */
export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isDesktopHost,
  showHideControl = true,
}: {
  isDesktopHost: boolean;
  /** The phone's home is the rail itself, so it has nothing to hide. */
  showHideControl?: boolean;
}) {
  const t = useT();

  return (
    <div
      data-drag-region="deep"
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 px-2",
        isDesktopHost && "drag-region",
      )}
    >
      <div className="relative z-10 flex h-9 min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <SidebarBrand />
        <EnvironmentStageBadge className="ml-1" />
        <PrivacyModePill className="ml-1" />
      </div>
      {showHideControl ? (
        <SidebarTrigger
          aria-label={t("Hide sidebar")}
          className="relative z-10 size-7! shrink-0 [-webkit-app-region:no-drag]"
        />
      ) : null}
    </div>
  );
});

/** The "Dev" or "Nightly" badge beside the name on channels that show it; nothing elsewhere. */
function EnvironmentStageBadge({ className }: { className: string }) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  if (pillLabel === null) return null;
  return (
    <div className={cn("flex h-7 shrink-0 items-center", className)}>
      <Badge data-environment-identification="pill" size="sm" variant="secondary">
        {pillLabel}
      </Badge>
    </div>
  );
}

export function SidebarBrandWidthProbe({
  onWidthChange,
}: {
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[calc(var(--workspace-controls-left)-0.75rem)] flex">
        <SidebarBrandMark />
        {/* The row's own spacing: a gap and margin before each badge, then after the last the hide button and the row padding. */}
        <EnvironmentStageBadge className="ml-3" />
        <PrivacyModePill className="ml-3 mr-10" />
      </div>
    </div>
  );
}

function SidebarBrand() {
  const t = useT();
  return (
    <Link
      aria-label={t("Go to threads")}
      className="relative z-10 ml-[calc(var(--workspace-controls-left)-0.75rem)] flex h-7 w-fit min-w-0 shrink items-center overflow-hidden rounded-(--control-radius) text-foreground outline-none ring-ring focus-visible:ring-2 focus-visible:ring-inset"
      to="/"
    >
      <SidebarBrandMark />
    </Link>
  );
}

function SidebarBrandMark() {
  return (
    <HoustonWordmark
      aria-label="Houston"
      className="min-w-0 gap-2 truncate text-base text-foreground"
      markClassName="size-[26px]"
    />
  );
}

function SidebarUtilityItem({
  icon,
  label,
  tooltip = label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  /** The hover label; the name with its shortcut when one opens it. */
  tooltip?: ReactNode;
  onClick: (source: Element) => void;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={label}
              onClick={(event) => onClick(event.currentTarget)}
              size="icon"
              className="size-7 [&_svg]:size-[15px]"
            >
              {icon}
            </SidebarMenuButton>
          }
        />
        <TooltipPopup side="top">{tooltip}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

export const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const t = useT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const { appearanceMode, setAppearanceMode } = useTheme();
  const themeLabel = railThemeLabel(appearanceMode);
  const ThemeIcon =
    appearanceMode === "dark" ? MoonIcon : appearanceMode === "light" ? SunIcon : MonitorIcon;
  const cycleTheme = (source: Element) => {
    setAppearanceMode(nextRailThemeMode(appearanceMode), source);
  };
  const isPhone = useIsPhone();
  const handleUsageClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: isPhone ? "/usage" : "/settings/usage" });
  };
  const handleSettingsClick = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({ to: "/settings" });
  };

  return (
    <SidebarMenu className="flex-row items-center">
      <SidebarUtilityItem
        icon={<SettingsIcon />}
        label={t("Settings")}
        onClick={handleSettingsClick}
      />
      <SidebarUtilityItem
        icon={<ChartNoAxesColumnIcon />}
        label={t("Usage")}
        tooltip={<SidebarUsageSummary />}
        onClick={handleUsageClick}
      />
      <SidebarUtilityItem
        icon={<ThemeIcon />}
        label={t("Theme: {name}", { name: themeLabel })}
        onClick={cycleTheme}
      />
      <li aria-hidden className="min-w-0 flex-1" />
      <SidebarUpdatesButton />
      <SidebarThreadUndoNotice />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  return (
    <SidebarFooter className="mt-auto">
      <SidebarUpdateArchitectureWarning />
      <SidebarUtilityMenu />
    </SidebarFooter>
  );
});
