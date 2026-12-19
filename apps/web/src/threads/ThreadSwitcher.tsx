import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { scopedThreadKey } from "@houston-app/client-runtime/environment";
import type { ScopedThreadRef } from "@houston-app/contracts";
import { createPortal } from "react-dom";

import {
  ThreadSwitcherBackdrop,
  ThreadSwitcherEmpty,
  ThreadSwitcherList,
  ThreadSwitcherMeta,
  ThreadSwitcherRow,
  ThreadSwitcherTitle,
} from "../components/ui/thread-switcher";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { useT } from "../i18n/useT";
import {
  projectGroupsSpanEnvironments,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useThreadShell } from "../state/entities";
import {
  closeThreadSwitcher,
  commitThreadSwitcher,
  setThreadSwitcherIndex,
  useThreadSwitcherStore,
} from "./threadSwitcher";

interface ProjectPlacement {
  readonly projectName: string;
  readonly machineLabel: string | null;
}

function placementOf(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  thread: EnvironmentThreadShell,
): ProjectPlacement | null {
  for (const group of groups) {
    const member = group.memberProjects.find(
      (candidate) =>
        candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
    );
    if (member) return { projectName: group.displayName, machineLabel: member.environmentLabel };
  }
  return null;
}

function SwitcherRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly selected: boolean;
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly showMachine: boolean;
  readonly onSelect: () => void;
  readonly onHover: () => void;
}) {
  const t = useT();
  const thread = useThreadShell(props.threadRef);
  if (thread === null) return null;
  const placement = placementOf(props.groups, thread);
  const title = thread.title.trim() || t("New thread");
  return (
    <ThreadSwitcherRow
      selected={props.selected}
      onClick={props.onSelect}
      onPointerMove={props.onHover}
    >
      <ThreadSwitcherTitle title={title}>{title}</ThreadSwitcherTitle>
      {placement === null ? null : (
        <ThreadSwitcherMeta>
          <span className="min-w-0 truncate">{placement.projectName}</span>
          {props.showMachine && placement.machineLabel !== null ? (
            <span className="min-w-0 truncate">{placement.machineLabel}</span>
          ) : null}
        </ThreadSwitcherMeta>
      )}
    </ThreadSwitcherRow>
  );
}

/** Rows read live thread and project data, so they mount only while the switcher is open. */
function ThreadSwitcherPanel(props: {
  readonly entries: ReadonlyArray<ScopedThreadRef>;
  readonly index: number;
}) {
  const t = useT();
  const groups = useSidebarProjectGroups();
  const showMachine = projectGroupsSpanEnvironments(groups);
  return createPortal(
    <ThreadSwitcherBackdrop
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeThreadSwitcher();
      }}
    >
      <ThreadSwitcherList role="listbox" aria-label={t("Recent threads")}>
        {props.entries.length === 0 ? (
          <ThreadSwitcherEmpty>{t("No recent threads")}</ThreadSwitcherEmpty>
        ) : (
          props.entries.map((ref, index) => (
            <SwitcherRow
              key={scopedThreadKey(ref)}
              threadRef={ref}
              selected={index === props.index}
              groups={groups}
              showMachine={showMachine}
              onSelect={() => commitThreadSwitcher(index)}
              onHover={() => setThreadSwitcherIndex(index)}
            />
          ))
        )}
      </ThreadSwitcherList>
    </ThreadSwitcherBackdrop>,
    document.body,
  );
}

/** The Ctrl+Tab list: recently focused threads, newest first, the selection moving down. */
export function ThreadSwitcher() {
  const state = useThreadSwitcherStore();
  if (!state.open) return null;
  return <ThreadSwitcherPanel entries={state.entries} index={state.index} />;
}
