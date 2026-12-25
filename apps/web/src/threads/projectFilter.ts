import type { EnvironmentId } from "@houston-app/contracts";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";

type FilterableGroup = Pick<SidebarProjectSnapshot, "projectKey">;
type MachineFilterableGroup = Pick<SidebarProjectSnapshot, "memberProjects" | "memberProjectRefs">;

/** A connected machine the rail can be limited to. */
export interface SidebarMachineOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly isPrimary: boolean;
}

/** The connected machines, this computer first and the rest by label. */
export function buildSidebarMachines(input: {
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly labelOf: (environmentId: EnvironmentId) => string | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
}): SidebarMachineOption[] {
  return input.connectedEnvironmentIds
    .map((environmentId) => ({
      environmentId,
      label: input.labelOf(environmentId) ?? "Remote",
      isPrimary: environmentId === input.primaryEnvironmentId,
    }))
    .toSorted(
      (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.label.localeCompare(b.label),
    );
}

/**
 * The stored machine while it is still connected. A machine that went away means all
 * machines, and the filter returns with the machine instead of emptying the rail.
 */
export function activeMachineFilterId(
  machines: ReadonlyArray<Pick<SidebarMachineOption, "environmentId">>,
  stored: string | null,
): EnvironmentId | null {
  return machines.find((machine) => machine.environmentId === stored)?.environmentId ?? null;
}

/**
 * The groups with a project on the machine, each narrowed to its members there. A null machine
 * keeps every group whole.
 */
export function applyMachineFilter<T extends MachineFilterableGroup>(
  groups: ReadonlyArray<T>,
  environmentId: string | null,
): T[] {
  if (environmentId === null) return [...groups];
  return groups.flatMap((group) => {
    const memberProjects = group.memberProjects.filter(
      (member) => member.environmentId === environmentId,
    );
    if (memberProjects.length === 0) return [];
    return [
      {
        ...group,
        memberProjects,
        memberProjectRefs: group.memberProjectRefs.filter(
          (ref) => ref.environmentId === environmentId,
        ),
      },
    ];
  });
}

/**
 * The groups the filter keeps. A stored key whose project is gone matches
 * nothing, and a filter that matches nothing means all projects, so the filter
 * returns with its project instead of emptying the rail.
 */
export function applyProjectFilter<T extends FilterableGroup>(
  groups: ReadonlyArray<T>,
  keys: ReadonlyArray<string>,
): T[] {
  if (keys.length === 0) return [...groups];
  const kept = groups.filter((group) => keys.includes(group.projectKey));
  return kept.length === 0 ? [...groups] : kept;
}

/** The stored keys that still name a project, in the order the rail lists them. */
export function activeProjectFilterKeys(
  groups: ReadonlyArray<FilterableGroup>,
  keys: ReadonlyArray<string>,
): string[] {
  if (keys.length === 0) return [];
  return groups.filter((group) => keys.includes(group.projectKey)).map((group) => group.projectKey);
}

/** Shift-click adds or removes one project; a plain click chooses only that project, or clears it when it was the only one. */
export function nextProjectFilterKeys(
  active: ReadonlyArray<string>,
  clickedKey: string | null,
  additive: boolean,
): string[] {
  if (clickedKey === null) return [];
  if (additive) {
    return active.includes(clickedKey)
      ? active.filter((key) => key !== clickedKey)
      : [...active, clickedKey];
  }
  return active.length === 1 && active[0] === clickedKey ? [] : [clickedKey];
}

/** Whether a thread's workspace is one of the groups the filter keeps. */
export function groupContainsWorkspace(
  group: Pick<SidebarProjectSnapshot, "memberProjectRefs">,
  workspace: { readonly environmentId: string; readonly projectId: string },
): boolean {
  return group.memberProjectRefs.some(
    (ref) => ref.environmentId === workspace.environmentId && ref.projectId === workspace.projectId,
  );
}

/**
 * Pinned projects lead, then the order the caller gives. Threads with no
 * project (the scratch group) always sit at the foot of the rail.
 */
export function orderSidebarProjectGroups(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
): SidebarProjectSnapshot[] {
  const open = groups.filter((group) => !group.archived);
  const projects = open.filter((group) => !group.isScratch);
  const scratch = open.filter((group) => group.isScratch);
  return [
    ...projects.filter((group) => group.pinned),
    ...projects.filter((group) => !group.pinned),
    ...scratch,
  ];
}
