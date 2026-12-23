import { scopedProjectKey } from "@houston-app/client-runtime/environment";
import {
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@houston-app/client-runtime/state/project-grouping";
import { isScratchProject } from "@houston-app/client-runtime/state/projects";
import type { ScopedProjectRef } from "@houston-app/contracts";

import { createWslEnvironmentPredicate } from "~/connection/desktopLocal";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useClientSettings } from "~/hooks/useSettings";
import {
  buildSidebarProjectPickerEntries,
  buildSidebarProjectSnapshots,
  projectGroupsSpanEnvironments,
} from "~/sidebarProjectGrouping";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { sortLogicalProjectsForSidebar } from "../Sidebar.logic";

/**
 * The projects a new thread can start in, in the sidebar's order, the scratch one left out.
 * `ordered: false` leaves thread activity unread, for a caller that lists no projects.
 */
export function useLauncherProjects(
  preferredProjectRef: ScopedProjectRef | null,
  { ordered = true }: { readonly ordered?: boolean } = {},
) {
  const projects = useProjects();
  const threads = useQuietThreadShells(ordered);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const settings = useClientSettings(selectProjectGroupingSettings);
  const sortOrder = useClientSettings((current) => current.sidebarProjectSortOrder);
  const { scratchWorkspaceRootFor } = useScratchProject();
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const groups = sortLogicalProjectsForSidebar(
    buildSidebarProjectSnapshots({
      projects,
      settings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
      isWslEnvironment: createWslEnvironmentPredicate(environments),
    }),
    threads,
    sortOrder,
  );
  const entries = buildSidebarProjectPickerEntries({
    groups: pickableProjectGroups(groups),
    preferredProjectRef,
  }).filter(
    ({ targetProject }) =>
      !isScratchProject(targetProject, scratchWorkspaceRootFor(targetProject.environmentId)),
  );
  const activeKey =
    preferredProjectRef === null
      ? null
      : (groups.find((group) =>
          group.memberProjectRefs.some(
            (ref) => scopedProjectKey(ref) === scopedProjectKey(preferredProjectRef),
          ),
        )?.projectKey ?? null);
  return {
    entries,
    activeKey,
    spanEnvironments: projectGroupsSpanEnvironments(groups),
  };
}
