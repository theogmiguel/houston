import { resolveEnvironmentMachineKind, type ScopedProjectRef } from "@houston-app/contracts";
import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import { isScratchProject } from "@houston-app/client-runtime/state/projects";
import { useAtomValue } from "@effect/atom-react";
import { CheckIcon, FolderPlusIcon, MessageSquareDashedIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import type { DraftId } from "~/composerDraftStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { isTriagePrompt } from "~/hooks/useStartTriage";
import { useT } from "~/i18n/useT";
import { shortcutLabelForCommand } from "~/keybindings";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { openAddProjectDialog } from "../AddProjectDialog";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "../ui/combobox";
import { CommandShortcut } from "../ui/command";
import { LayoutLauncherChip, LayoutLauncherChips } from "../ui/layout-launcher";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ADD_PROJECT_VALUE,
  NO_PROJECT_VALUE,
  buildDraftProjectPickerItems,
  filterDraftProjectPickerItems,
  type DraftProjectPickerItem,
} from "./DraftProjectPicker.logic";
import { DraftProjectName } from "./DraftProjectName";
import { TriageDraftHero } from "./TriageDraftHero";
import { useLauncherProjects } from "./useLauncherProjects";

/** Chips drawn before the rest go to the searchable picker: four fit one line of the composer. */
export const MAX_PROJECT_CHIPS = 4;

/** Where the new thread starts: the projects as chips, No project and Add project. */
export function DraftHeroProjects({
  draftId,
  activeProjectRef,
}: {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
}) {
  const t = useT();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { entries, activeKey, spanEnvironments } = useLauncherProjects(activeProjectRef);
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const pickerFilter = useComboboxFilter();
  const highlightedRef = useRef<string | null>(null);
  // A boolean, so typing in a draft does not re-render the chips.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  // A later pick wins over a scratch folder that is still being made.
  const pendingScratchRef = useRef<symbol | null>(null);

  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));
  const scratchTarget = scratchEnvironmentId(activeProjectRef?.environmentId ?? null);
  const hasScratch = scratchWorkspaceRootFor(scratchTarget) !== null;

  const retarget = (projectRef: ScopedProjectRef) => {
    if (!draftId) return;
    pendingScratchRef.current = null;
    void openThread(projectRef, { navigate: false, detachedDraftId: draftId });
  };
  const startScratch = async () => {
    if (scratchTarget === null || isScratchDraft) return;
    const request = Symbol("scratch");
    pendingScratchRef.current = request;
    const project = await openScratchProject(scratchTarget);
    if (!project || pendingScratchRef.current !== request) return;
    retarget(scopeProjectRef(project.environmentId, project.id));
  };
  const selectEntry = (projectKey: string) => {
    const entry = entries.find((candidate) => candidate.group.projectKey === projectKey);
    if (!entry || (projectKey === activeKey && !isScratchDraft)) return;
    retarget(scopeProjectRef(entry.targetProject.environmentId, entry.targetProject.id));
  };

  // The active project always has a chip, taking the last place when it sorts further down.
  const head = entries.slice(0, MAX_PROJECT_CHIPS);
  const active = entries.find((entry) => entry.group.projectKey === activeKey);
  const chips =
    active === undefined || head.includes(active) ? head : [...head.slice(0, -1), active];
  const overflow = entries.length > chips.length;

  const pickerItems: readonly DraftProjectPickerItem[] = useOrderWhileOpen(
    buildDraftProjectPickerItems({
      projects: entries.map(({ group }) => ({
        value: group.projectKey,
        label: group.displayName,
      })),
      showNoProject: hasScratch,
    }),
    (item) => item.value,
    pickerOpen,
  );
  const filteredItems = filterDraftProjectPickerItems(pickerItems, pickerQuery, (item, query) =>
    pickerFilter.contains(item, query, () => item.searchTerms.join(" ")),
  );
  const selectedItem =
    pickerItems.find((item) => item.value === (isScratchDraft ? NO_PROJECT_VALUE : activeKey)) ??
    null;
  const machines = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );
  const noProjectShortcut = shortcutLabelForCommand(keybindings, "chat.newWithoutProject");

  if (isScratchDraft && isTriageDraftPrompt) {
    const environment = environments.find(
      (entry) => entry.environmentId === activeProject.environmentId,
    );
    return (
      <div className="pb-6">
        <TriageDraftHero
          machineLabel={environment?.label ?? null}
          serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
        />
      </div>
    );
  }

  return (
    <LayoutLauncherChips role="group" aria-label={t("Project")}>
      {chips.map(({ group }) => {
        const selected = !isScratchDraft && group.projectKey === activeKey;
        return (
          <Tooltip key={group.projectKey}>
            <TooltipTrigger
              render={
                <LayoutLauncherChip
                  active={selected}
                  aria-pressed={selected}
                  onClick={() => selectEntry(group.projectKey)}
                />
              }
            >
              <DraftProjectName value={group.displayName} singleLine />
              {spanEnvironments ? (
                <ProjectEnvironmentBadge
                  group={group}
                  primaryEnvironmentId={primaryEnvironmentId}
                  machineByEnvironmentId={machines}
                />
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="top">{group.displayName}</TooltipPopup>
          </Tooltip>
        );
      })}
      {overflow ? (
        <Combobox
          items={pickerItems}
          filteredItems={filteredItems}
          autoHighlight
          itemToStringLabel={(item) => item.label}
          isItemEqualToValue={(a, b) => a.value === b.value}
          open={pickerOpen}
          onItemHighlighted={(item) => {
            highlightedRef.current = item?.value ?? null;
          }}
          onOpenChange={(open) => {
            setPickerOpen(open);
            setPickerQuery("");
          }}
          value={selectedItem}
          onValueChange={(item) => {
            if (!item) return;
            setPickerOpen(false);
            if (item.value === ADD_PROJECT_VALUE) openAddProjectDialog();
            else if (item.value === NO_PROJECT_VALUE) void startScratch();
            else selectEntry(item.value);
          }}
        >
          <ComboboxTrigger render={<LayoutLauncherChip />} data-draft-project-trigger="">
            {t("{count} more", { count: entries.length - chips.length })}
          </ComboboxTrigger>
          <ComboboxPopup align="start" className="w-72 overflow-hidden">
            <ComboboxSearchInput
              aria-label={t("Search projects")}
              placeholder={t("Search projects...")}
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              onKeyDown={(event) => {
                const group = entries.find(
                  (entry) => entry.group.projectKey === highlightedRef.current,
                )?.group;
                if (
                  !group ||
                  !canPinProjectGroup(group) ||
                  !isProjectPinShortcut(event, keybindings)
                ) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                toggleProjectGroupPin(group);
              }}
            />
            <ComboboxEmpty>{t("No matching projects.")}</ComboboxEmpty>
            <ComboboxList>
              {(item: DraftProjectPickerItem) => {
                const group = entries.find((entry) => entry.group.projectKey === item.value)?.group;
                return (
                  <ComboboxItem
                    key={item.value}
                    dividerAbove={item.kind === "no-project" && filteredItems[0] !== item}
                    hideIndicator
                    value={item}
                  >
                    {item.kind === "add-project" ? (
                      <FolderPlusIcon className="size-4 shrink-0" />
                    ) : item.kind === "no-project" ? (
                      <MessageSquareDashedIcon className="size-4 shrink-0" />
                    ) : null}
                    <Tooltip>
                      <TooltipTrigger render={<span className="min-w-0 flex-1 text-sm" />}>
                        <DraftProjectName value={item.label} />
                      </TooltipTrigger>
                      <TooltipPopup side="top">{item.label}</TooltipPopup>
                    </Tooltip>
                    {group && spanEnvironments ? (
                      <ProjectEnvironmentBadge
                        group={group}
                        primaryEnvironmentId={primaryEnvironmentId}
                        machineByEnvironmentId={machines}
                      />
                    ) : null}
                    {group && canPinProjectGroup(group) ? (
                      <ProjectPinButton
                        name={group.displayName}
                        pinned={group.pinned}
                        shortcutLabel={shortcutLabelForCommand(keybindings, "thread.pin")}
                        onToggle={() => toggleProjectGroupPin(group)}
                      />
                    ) : null}
                    {item.kind === "no-project" ? (
                      <span className="ml-auto flex shrink-0 items-center gap-1.5">
                        {noProjectShortcut ? (
                          <CommandShortcut>{noProjectShortcut}</CommandShortcut>
                        ) : null}
                        {isScratchDraft ? <CheckIcon aria-hidden className="size-3.5" /> : null}
                      </span>
                    ) : null}
                  </ComboboxItem>
                );
              }}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <LayoutLauncherChip
              active={isScratchDraft}
              aria-pressed={isScratchDraft}
              aria-disabled={!hasScratch || undefined}
              onClick={() => void startScratch()}
            />
          }
        >
          {t("No project")}
        </TooltipTrigger>
        <TooltipPopup side="top">
          {!hasScratch
            ? t("No connected environment offers a scratch folder.")
            : noProjectShortcut
              ? `${t("No project")} (${noProjectShortcut})`
              : t("No project")}
        </TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <LayoutLauncherChip
              aria-label={t("Add project")}
              onClick={() => openAddProjectDialog()}
            />
          }
        >
          <PlusIcon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipPopup side="top">{t("Add project")}</TooltipPopup>
      </Tooltip>
    </LayoutLauncherChips>
  );
}
