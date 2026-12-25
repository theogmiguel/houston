import { formatProviderSkillDisplayName } from "@houston-app/shared/inlineSkills";
import type { ComposerPathSearchTarget } from "@houston-app/client-runtime/state/threads";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectEntry,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type PullRequestContextMetadata,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@houston-app/contracts";
import {
  BotIcon,
  ChartNoAxesColumnIcon,
  ChromeIcon,
  CpuIcon,
  EraserIcon,
  EyeIcon,
  FilePlus2Icon,
  HistoryIcon,
  ListTodoIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  Minimize2Icon,
  PenLineIcon,
  SparklesIcon,
  TerminalIcon,
} from "lucide-react";
import { memo, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import type { TerminalCommandEntry } from "../../composerTerminalCommands";
import { cn } from "~/lib/utils";
import type { Translate } from "~/i18n/useT";
import { observeResize } from "~/lib/observeResize";
import { Command, CommandGroup, CommandGroupLabel, CommandItem, CommandList } from "../ui/command";
import { SKILL_PREVIEW_PANE_CLS } from "../ui/composer-skill-recipes";
import {
  COMPOSER_MENU_CLS,
  COMPOSER_MENU_END_CLS,
  COMPOSER_MENU_ICON_SLOT_CLS,
  COMPOSER_MENU_NAME_CLS,
  COMPOSER_MENU_NOTE_CLS,
  COMPOSER_MENU_ROW_CLS,
  COMPOSER_MENU_STATUS_CLS,
} from "../ui/composer-picker-recipes";
import { overlayMotionFromEdge } from "../ui/overlayMotion";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { slashCommandSections } from "./composerSlashCommandSearch";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";

type ComposerCommandItemDetails = {
  /** The heading this row sits under; rows of a group are adjacent. */
  group?: string;
  /** The typed text, drawn in bold where the name contains it. */
  match?: string;
  /** A quiet word at the end of the row: a source or a place. */
  end?: string;
};

export type ComposerCommandItem = ComposerCommandItemDetails &
  (
    | {
        id: string;
        type: "path";
        path: string;
        pathKind: ProjectEntry["kind"];
        searchTarget: ComposerPathSearchTarget;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "slash-command";
        command: ComposerSlashCommand;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "terminal-command";
        entry: TerminalCommandEntry;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "provider-slash-command";
        provider: ProviderDriverKind;
        command: ServerProviderSlashCommand;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "skill";
        provider: ProviderDriverKind;
        skill: ServerProviderSkill;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "skill-expand";
        provider: ProviderDriverKind;
        skill: ServerProviderSkill;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "pull-request";
        pullRequest: PullRequestContextMetadata;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "thread";
        thread: ScopedThreadRef;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "environment";
        environmentId: EnvironmentId;
        machine: EnvironmentMachineKind;
        label: string;
        description: string;
      }
    | {
        id: string;
        type: "model";
        instanceId: ProviderInstanceId;
        model: string;
        driverKind: ProviderDriverKind;
        providerDisplayName: string;
        acpRegistryAgentId: string | undefined;
        acpRegistryIconUrl: string | undefined;
        label: string;
        description: string;
      }
  );

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  items: ReadonlyArray<ComposerCommandItem>;
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  /** Shown beside the list for the highlighted item; only the `:` skill menu has one. */
  preview?: ReactNode;
  translate?: Translate;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const t = props.translate ?? ((source: string) => source);
  const listRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- scrolls the highlighted menu item's DOM node into view
  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [props.activeItemId]);

  const sections = props.triggerKind === "slash-command" ? slashCommandSections(props.items) : null;
  const withPreview = props.triggerKind === "skill-expand" && props.preview !== undefined;
  const renderItem = (item: ComposerCommandItem) => (
    <ComposerCommandMenuItem
      key={item.id}
      optionId={composerSuggestionOptionId(props.listId, item.id)}
      item={item}
      triggerKind={props.triggerKind}
      resolvedTheme={props.resolvedTheme}
      isActive={props.activeItemId === item.id}
      onHighlight={props.onHighlightedItemChange}
      onSelect={props.onSelect}
    />
  );

  const groups = sections ? null : groupAdjacentItems(props.items);

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue) => {
        props.onHighlightedItemChange(
          typeof highlightedValue === "string" ? highlightedValue : null,
        );
      }}
    >
      <div
        ref={listRef}
        className={cn(overlayMotionFromEdge, COMPOSER_MENU_CLS)}
        data-composer-command-drawer="true"
      >
        {props.items.length > 0 ? (
          <div
            className={cn(
              "grid min-h-0 grid-cols-1",
              withPreview && "sm:grid-cols-[minmax(11rem,2fr)_3fr]",
            )}
          >
            <CommandList
              variant="menu"
              id={props.listId}
              aria-label={
                props.triggerKind ? t(LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]) : undefined
              }
              className={
                withPreview
                  ? "min-h-0 scroll-pb-1.5 max-h-36 sm:max-h-90"
                  : "min-h-0 scroll-pb-1.5 max-h-90"
              }
            >
              {(sections ?? groups ?? []).map((section) => (
                <CommandGroup key={section.id} className="flex flex-col not-first:mt-1.5">
                  {section.title ? (
                    <CommandGroupLabel variant="menu">{t(section.title)}</CommandGroupLabel>
                  ) : null}
                  {section.items.map(renderItem)}
                </CommandGroup>
              ))}
            </CommandList>
            {withPreview ? (
              <div data-composer-skill-preview="true" className={SKILL_PREVIEW_PANE_CLS}>
                {props.preview}
              </div>
            ) : null}
          </div>
        ) : (
          <p className={COMPOSER_MENU_STATUS_CLS} data-composer-menu-status="true">
            {props.isLoading
              ? props.triggerKind === "skill" ||
                props.triggerKind === "skill-expand" ||
                props.triggerKind === "slash-command"
                ? t("Searching workspace skills...")
                : props.triggerKind === "pull-request"
                  ? t("Finding pull request...")
                  : t("Searching workspace files...")
              : props.emptyStateText !== undefined
                ? t(props.emptyStateText)
                : props.triggerKind === "skill"
                  ? t("No skills found. Try / to browse provider commands.")
                  : props.triggerKind === "path"
                    ? t("No matching files or folders.")
                    : t("No matching command.")}
          </p>
        )}
      </div>
    </Command>
  );
});

function groupAdjacentItems(items: ReadonlyArray<ComposerCommandItem>) {
  const groups: Array<{ id: string; title: string | null; items: ComposerCommandItem[] }> = [];
  for (const item of items) {
    const title = item.group ?? null;
    const last = groups.at(-1);
    if (last && last.title === title) last.items.push(item);
    else groups.push({ id: title ?? "ungrouped", title, items: [item] });
  }
  return groups;
}

/** The label with the typed text in bold, at its first occurrence. */
function MatchedName(props: { label: string; match: string | undefined }) {
  const at = props.match ? props.label.toLowerCase().indexOf(props.match.toLowerCase()) : -1;
  if (at < 0) return <span className="text-foreground">{props.label}</span>;
  const end = at + props.match!.length;
  return (
    <span className="text-secondary-foreground">
      {props.label.slice(0, at)}
      <b className="font-semibold text-foreground">{props.label.slice(at, end)}</b>
      {props.label.slice(end)}
    </span>
  );
}

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  optionId: string;
  item: ComposerCommandItem;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem) => void;
}) {
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill" ? props.item.skill : null;
  const pullRequestPresentation =
    props.item.type === "pull-request" ? resolvePullRequestState(props.item.pullRequest) : null;

  return (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      value={props.item.id}
      data-composer-item-id={props.item.id}
      active={props.isActive}
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(props.item.id);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        props.onSelect(props.item);
      }}
      className={COMPOSER_MENU_ROW_CLS}
    >
      <span className={COMPOSER_MENU_ICON_SLOT_CLS}>
        {props.item.type === "path" ? (
          <PierreEntryIcon
            pathValue={props.item.path}
            kind={props.item.pathKind}
            theme={props.resolvedTheme}
          />
        ) : pullRequestPresentation ? (
          <pullRequestPresentation.Icon
            role="img"
            aria-label={pullRequestPresentation.label}
            className={pullRequestPresentation.toneClassName}
          />
        ) : props.item.type === "environment" ? (
          <EnvironmentMachineIcon kind={props.item.machine} aria-hidden="true" />
        ) : props.item.type === "model" ? (
          <ProviderInstanceIcon
            driverKind={props.item.driverKind}
            displayName={props.item.providerDisplayName}
            acpRegistryAgentId={props.item.acpRegistryAgentId}
            acpRegistryIconUrl={props.item.acpRegistryIconUrl}
            iconClassName="size-3.5"
          />
        ) : (
          <ComposerCommandItemGlyph item={props.item} />
        )}
      </span>
      <span className={COMPOSER_MENU_NAME_CLS}>
        {isSlashSkill ? (
          <>
            <span className="text-muted-foreground">/skill:</span>
            <MatchedName
              label={formatProviderSkillDisplayName(isSlashSkill)}
              match={props.item.match?.replace(SKILL_PREFIX_PATTERN, "")}
            />
          </>
        ) : (
          <MatchedName label={props.item.label} match={props.item.match} />
        )}
      </span>
      {props.item.description ? (
        <ComposerCommandItemDescription
          text={props.item.description}
          className={COMPOSER_MENU_NOTE_CLS}
        />
      ) : null}
      {props.item.end ? <span className={COMPOSER_MENU_END_CLS}>{props.item.end}</span> : null}
    </CommandItem>
  );
});

const ComposerCommandItemDescription = memo(function ComposerCommandItemDescription(props: {
  text: string;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- the tooltip is offered only while the one-line description overflows its cell
  useLayoutEffect(() => {
    const element = ref.current;
    if (element) setIsTruncated(element.scrollWidth > element.clientWidth);
  });

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- a narrower composer can truncate the description without the text changing
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeResize(element, () => {
      setIsTruncated(element.scrollWidth > element.clientWidth);
    });
  }, []);

  const description = (
    <span ref={ref} className={props.className}>
      {props.text}
    </span>
  );
  if (!props.text || !isTruncated) return description;
  return (
    <Tooltip>
      <TooltipTrigger render={description} />
      <TooltipPopup>{props.text}</TooltipPopup>
    </Tooltip>
  );
});

function ComposerCommandItemGlyph({ item }: { item: ComposerCommandItem }) {
  switch (item.type) {
    case "thread":
      return <MessageSquareIcon aria-hidden="true" />;
    case "slash-command": {
      return SLASH_COMMAND_ICONS[item.command] ?? <BotIcon aria-hidden="true" />;
    }
    case "terminal-command":
      return <TerminalIcon aria-hidden="true" />;
    case "provider-slash-command": {
      return providerSlashCommandIcon(item.command.name.toLowerCase());
    }
    case "skill":
    case "skill-expand":
      return <SparklesIcon aria-hidden="true" />;
    default:
      return null;
  }
}

const SKILL_PREFIX_PATTERN = /^\/(skill:)?/u;

const SLASH_COMMAND_ICONS: Partial<Record<ComposerSlashCommand, ReactNode>> = {
  model: <CpuIcon aria-hidden="true" />,
  plan: <ListTodoIcon aria-hidden="true" />,
  default: <PenLineIcon aria-hidden="true" />,
  side: <MessageCircleIcon aria-hidden="true" />,
  btw: <MessageCircleIcon aria-hidden="true" />,
  resume: <HistoryIcon aria-hidden="true" />,
  chrome: <ChromeIcon aria-hidden="true" />,
  clear: <EraserIcon aria-hidden="true" />,
};

function providerSlashCommandIcon(name: string) {
  if (name.includes("compact")) return <Minimize2Icon aria-hidden="true" />;
  if (name.includes("usage")) return <ChartNoAxesColumnIcon aria-hidden="true" />;
  if (name === "review") return <EyeIcon aria-hidden="true" />;
  if (name === "init") return <FilePlus2Icon aria-hidden="true" />;
  return <TerminalIcon aria-hidden="true" />;
}

export function composerSuggestionOptionId(listId: string, itemId: string): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string> = {
  path: "Files and folders",
  "pull-request": "Pull requests",
  "slash-command": "Commands",
  skill: "Skills",
  "skill-expand": "Skills",
};
