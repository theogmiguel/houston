import {
  Navigate,
  Outlet,
  createFileRoute,
  redirect,
  useChildMatches,
  useLocation,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Swap } from "../components/ui/swap";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { useEnvironments } from "../state/environments";
import { SettingsScopeNotice } from "../components/settings/SettingsScopeNotice";
import {
  hasProjectAxis,
  SETTINGS_DEVICE_ONLY_PATHS,
  SETTINGS_MACHINE_ONLY_PATHS,
} from "../components/settings/shell/AppliesTo";
import { normalizeSettingsPathname } from "../components/settings/shell/sections";
import { SettingsShell } from "../components/settings/shell/SettingsShell";
import {
  DrawnSettingsSectionContext,
  useSettingsSection,
} from "../components/settings/shell/useSettingsSection";
import { validateSettingsScopeSearch } from "../components/settings/settingsScope";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "../components/settings/settingsScopeNavigation";
import {
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  keepsProjectScope,
} from "../components/settings/settingsSearch";

const LEADING_HASH = /^#/;

function SettingsScopeBoundary({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { scope, connectedEnvironments, search } = useSettingsScope();
  const { environments } = useEnvironments();
  const hash = useLocation({ select: (location) => location.hash }).replace(LEADING_HASH, "");
  const searchTarget = getSettingsSearchTargetScope(hash);
  const autoSettlementAvailability = searchTarget?.requiresThreadAutoSettlement
    ? getThreadAutoSettlementSearchAvailability(environments, scope)
    : null;
  // A tab hides what a project cannot change, so a link to a shared row leaves the project.
  if (
    pathname === "/settings/threads" &&
    (scope.kind === "project" || scope.kind === "checkout") &&
    searchTarget &&
    !keepsProjectScope({ id: hash })
  ) {
    return (
      <Navigate
        to="/settings/threads"
        search={{ project: undefined, machine: search.machine, checkout: undefined }}
        hash={hash}
        replace
      />
    );
  }
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    autoSettlementAvailability &&
    !autoSettlementAvailability.isTargetAvailable
  ) {
    return (
      <SettingsScopeNotice
        target="environment"
        targetId={hash}
        eligibleEnvironmentIds={autoSettlementAvailability.eligibleEnvironmentIds}
      >
        {autoSettlementAvailability.eligibleEnvironmentIds.length > 0
          ? `${searchTarget.title} requires a supporting environment. Choose one to continue.`
          : `${searchTarget.title} requires a supporting environment. Connect or update an environment to continue.`}
      </SettingsScopeNotice>
    );
  }
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    !isSettingsSearchScopeAvailable(searchTarget.scope, scope.kind)
  ) {
    const target =
      searchTarget.scope === "environment" ||
      searchTarget.scope === "project" ||
      searchTarget.scope === "checkout"
        ? searchTarget.scope
        : "all";
    return (
      <SettingsScopeNotice target={target} targetId={hash}>
        {`${searchTarget.title} is not available for the selected target. Choose its owning scope to continue.`}
      </SettingsScopeNotice>
    );
  }
  if (
    pathname === "/settings/connections" ||
    SETTINGS_DEVICE_ONLY_PATHS.has(pathname) ||
    SETTINGS_MACHINE_ONLY_PATHS.has(pathname) ||
    pathname === "/settings/projects"
  ) {
    return children;
  }
  if (scope.kind === "unavailable")
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          Reconnect {scope.label} to change its settings.
        </p>
      </SettingsPageContainer>
    );
  }
  return children;
}

/**
 * The routed page, only while it is the one this layer was drawn for. The location changes before
 * the next page has loaded, and until then the outlet still renders the last one.
 */
function SettingsOutlet({ pathname }: { readonly pathname: string }) {
  const routed = useChildMatches({ select: (matches) => matches.at(-1)?.pathname });
  const isDrawnPage =
    routed === undefined ||
    normalizeSettingsPathname(routed) === normalizeSettingsPathname(pathname);
  return isDrawnPage ? <Outlet /> : null;
}

function SettingsContent() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { search, environment } = useSettingsScope();
  const section = useSettingsSection();
  const contentScopeKey =
    pathname === "/settings/diagnostics" || pathname === "/settings/providers"
      ? environment?.environmentId
      : JSON.stringify(search);

  return (
    <SettingsShell>
      <Swap
        swapKey={`${pathname}:${section?.id ?? ""}:${contentScopeKey}`}
        className="min-h-0 flex flex-1 flex-col"
        contentClassName="min-h-0 flex flex-1 flex-col"
        innerClassName="min-h-0 flex flex-1 flex-col"
      >
        <DrawnSettingsSectionContext value={section}>
          <SettingsScopeBoundary pathname={pathname}>
            <SettingsOutlet pathname={pathname} />
          </SettingsScopeBoundary>
        </DrawnSettingsSectionContext>
      </Swap>
    </SettingsShell>
  );
}

function SettingsRouteLayout() {
  const rawSearch = validateSettingsScopeSearch({ ...Route.useSearch() });
  const section = useSettingsSection();
  const navigate = Route.useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  // Most sections have no project axis; the URL keeps the choice for those that do.
  // The Connections tab has a column per machine, so a chosen one narrows nothing there.
  const scopeSearch =
    pathname === "/settings/connections"
      ? {}
      : hasProjectAxis(pathname, section)
        ? rawSearch
        : { ...rawSearch, project: undefined, checkout: undefined };
  return (
    <SettingsScopeProvider
      search={scopeSearch}
      // Providers and secrets are set up one machine at a time.
      singleEnvironment={pathname === "/settings/providers" || pathname === "/settings/secrets"}
      onChange={(next) => {
        // Send every axis so retain middleware recognizes "all" as an explicit target.
        void navigate({
          to: pathname,
          search: () => ({
            project: next.project,
            machine: next.machine,
            checkout: next.checkout,
            ...(section === undefined ? {} : { section: section.id }),
          }),
          hash: "",
          resetScroll: false,
        });
      }}
    >
      <SettingsContent />
    </SettingsScopeProvider>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: validateSettingsRouteSearch,
  search: { middlewares: [retainSettingsScope] },
  beforeLoad: async ({ location, search }) => {
    if (location.pathname === "/settings") {
      throw redirect({ to: "/settings/threads", search: true, replace: true });
    }
    // The usage route moves itself; redirecting here too would bounce between the two.
    if (location.pathname === "/settings/usage") return;
    // Imported here because a static import would load the whole search index at boot.
    const { movedSettingsPath } = await import("../components/settings/settingsSearch");
    const moved = movedSettingsPath(location.pathname, location.hash);
    if (moved) {
      throw redirect({
        to: moved.to,
        search: { ...search, section: moved.section },
        hash: true,
        replace: true,
      });
    }
    // Agents are listed on the Connections tab; this route is one agent's screen.
    const { instanceId } = search as { readonly instanceId?: string };
    if (location.pathname === "/settings/providers" && !instanceId) {
      throw redirect({
        to: "/settings/connections",
        search: true,
        hash: true,
        replace: true,
      });
    }
  },
  component: SettingsRouteLayout,
});
