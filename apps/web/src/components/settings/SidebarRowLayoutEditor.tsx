import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ChevronDownIcon,
  ClockIcon,
  CpuIcon,
  FolderIcon,
  GitBranchIcon,
  GripVerticalIcon,
  LaptopIcon,
  PlusIcon,
  TagIcon,
  TerminalIcon,
  TypeIcon,
  UsersIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "~/lib/utils";
import { useT, type Translate } from "~/i18n/useT";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { useStoredSidebarRowLayout } from "../sidebar/sidebarRowLayoutContext";
import {
  SIDEBAR_ROW_ITEMS,
  findSidebarRowToken,
  insertSidebarRowSpacer,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  sidebarRowItemForms,
  storedSidebarRowLayout,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLayout,
  type SidebarRowLine,
  type SidebarRowToken,
} from "../../threads/sidebarRowLayout";
import { Button } from "../ui/button";
import {
  ROW_EDITOR_CAPTION_CLS,
  ROW_EDITOR_CHIP_CLS,
  ROW_EDITOR_CHIP_DRAGGING_CLS,
  ROW_EDITOR_CHIP_FACE_CLS,
  ROW_EDITOR_CHIP_LIFTED_CLS,
  ROW_EDITOR_CHIP_SPACER_CLS,
  ROW_EDITOR_CHOICE_CLS,
  ROW_EDITOR_CHOICE_OFF_CLS,
  ROW_EDITOR_CHOICE_ON_CLS,
  ROW_EDITOR_FORM_TRIGGER_CLS,
  ROW_EDITOR_HANDLE_CLS,
  ROW_EDITOR_LANE_CLS,
  ROW_EDITOR_LANE_HIDDEN_CLS,
  ROW_EDITOR_LANE_OVER_CLS,
  ROW_EDITOR_LANE_REFUSED_CLS,
  ROW_EDITOR_LANE_SHOWN_CLS,
  ROW_EDITOR_MUTED_CLS,
  ROW_EDITOR_SKETCH_BAR_CLS,
  ROW_EDITOR_SKETCH_CLS,
  ROW_EDITOR_SKETCH_ROW_CLS,
  ROW_EDITOR_SPACER_FACE_CLS,
  rowEditorWhen,
} from "../ui/sidebar-row-editor-recipes";
import { SIDEBAR_SR_ONLY_CLS } from "../ui/sidebar-sections";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { saveSidebarRowLayout } from "./sidebarRowLayoutSettings";
import { SidebarRowPreviewColumn } from "./SidebarRowPreview";

const LINES = ["top", "middle", "bottom", "hidden"] as const;

function useItemLabel() {
  const t = useT();
  return (id: SidebarRowItemId) => t(SIDEBAR_ROW_ITEMS.find((item) => item.id === id)?.label ?? id);
}

function lineLabels(t: Translate): Record<SidebarRowLine, string> {
  return {
    top: t("Top"),
    middle: t("Middle"),
    bottom: t("Bottom"),
    hidden: t("Hidden"),
  };
}

/** What each form is called, for the chip and its menu. */
function formLabelOf(t: Translate, form: SidebarRowItemForm): string {
  switch (form) {
    case "compact":
      return t("Icon only");
    case "wide":
      return t("Icon and name");
    case "truncate":
      return t("One line");
    case "wrap":
      return t("Wrap to two lines");
    case "always":
      return t("Always");
    case "mixed":
      return t("Only when projects differ");
  }
}

const ITEM_ICONS: Record<Exclude<SidebarRowItemId, "spacer">, typeof TypeIcon> = {
  title: TypeIcon,
  projectName: FolderIcon,
  environment: LaptopIcon,
  branch: GitBranchIcon,
  tags: TagIcon,
  terminals: TerminalIcon,
  subagents: UsersIcon,
  pullRequest: PullRequestGlyph.pullRequest,
  issues: IssueGlyph.issue,
  agents: CpuIcon,
  time: ClockIcon,
};

const tokenIdOf = (layout: SidebarRowLayout, key: string | number) =>
  findSidebarRowToken(layout, String(key))?.token.id ?? "spacer";

type DropTarget = { line: SidebarRowLine; index: number };
type Drag = { key: string; target: DropTarget | null };

interface DragGeometry {
  origin: { x: number; y: number };
  lines: ReadonlyArray<{ line: SidebarRowLine; rect: DOMRect }>;
  items: ReadonlyArray<{ key: string; line: SidebarRowLine; rect: DOMRect }>;
}

function measureGeometry(root: HTMLElement, activatorEvent: Event): DragGeometry {
  const pointer = activatorEvent as PointerEvent;
  return {
    origin: { x: pointer.clientX ?? 0, y: pointer.clientY ?? 0 },
    lines: [...root.querySelectorAll<HTMLElement>("[data-layout-line]")].map((element) => ({
      line: element.dataset.layoutLine as SidebarRowLine,
      rect: element.getBoundingClientRect(),
    })),
    items: [...root.querySelectorAll<HTMLElement>("[data-layout-key]")].map((element) => ({
      key: element.dataset.layoutKey ?? "",
      line: element.dataset.layoutItemLine as SidebarRowLine,
      rect: element.getBoundingClientRect(),
    })),
  };
}

/** Slack around a lane that still counts as over it, in px, so a drop near its edge lands in it. */
const LANE_HIT_SLOP_PX = 4;

/** The lane under the pointer, and how many of its other items sit before the pointer. */
function dropTargetAt(
  geometry: DragGeometry,
  key: string,
  tokenId: SidebarRowItemId | undefined,
  point: { x: number; y: number },
): DropTarget | null {
  const lane = geometry.lines.find(
    ({ rect }) =>
      point.y >= rect.top - LANE_HIT_SLOP_PX && point.y <= rect.bottom + LANE_HIT_SLOP_PX,
  );
  if (!lane) return null;
  if (lane.line === "hidden" && tokenId === "title") return null;
  const index = geometry.items.filter(
    (item) =>
      item.line === lane.line &&
      item.key !== key &&
      (item.rect.bottom < point.y ||
        (item.rect.top <= point.y && item.rect.left + item.rect.width / 2 < point.x)),
  ).length;
  return { line: lane.line, index };
}

/** Pointer drag, arrow keys on a focused chip and each chip's menu all end in `saveSidebarRowLayout`. */
export function SidebarRowLayoutEditor() {
  const t = useT();
  const label = useItemLabel();
  const layout = useStoredSidebarRowLayout();
  const names = lineLabels(t);
  // Nothing moves while dragging: an insertion mark shows the drop spot, and the layout changes once
  // on drop. Positions are measured when the drag starts so the mark cannot shift its own target.
  const [drag, setDrag] = useState<Drag | null>(null);
  // The drop reads the latest target, which a release in the same frame as a move has not rendered.
  const dragRef = useRef<Drag | null>(null);
  const geometryRef = useRef<DragGeometry | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusKeyRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The dialog keeps arrow keys from reaching a keyboard drag, so a focused chip moves on arrows
  // directly and every chip has a menu; the sensor itself is pointer only.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const updateDrag = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const handleDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    geometryRef.current = rootRef.current ? measureGeometry(rootRef.current, activatorEvent) : null;
    updateDrag({ key: String(active.id), target: null });
  };
  const handleDragMove = ({ active, delta }: DragMoveEvent) => {
    const geometry = geometryRef.current;
    if (!geometry) return;
    const key = String(active.id);
    const target = dropTargetAt(geometry, key, findSidebarRowToken(layout, key)?.token.id, {
      x: geometry.origin.x + delta.x,
      y: geometry.origin.y + delta.y,
    });
    const current = dragRef.current;
    if (
      current?.key === key &&
      current.target?.line === target?.line &&
      current.target?.index === target?.index
    )
      return;
    updateDrag({ key, target });
  };
  const endDrag = () => {
    geometryRef.current = null;
    updateDrag(null);
  };
  const handleDragEnd = () => {
    const current = dragRef.current;
    if (current?.target)
      void saveSidebarRowLayout(
        moveSidebarRowToken(layout, current.key, current.target.line, current.target.index),
      );
    endDrag();
  };
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- Escape must cancel the drag before the dialog's own Escape handler closes the dialog.
  useEffect(() => {
    if (drag === null) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      endDrag();
    };
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => window.removeEventListener("keydown", cancelOnEscape, true);
  });
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- A moved item remounts in its new lane; refocus it before the dialog's focus handling lands on an older control.
  useLayoutEffect(() => {
    const key = focusKeyRef.current;
    if (key === null) return;
    const element = rootRef.current?.querySelector<HTMLElement>(
      `[data-layout-key="${CSS.escape(key)}"]`,
    );
    if (!element) return;
    focusKeyRef.current = null;
    element.focus({ preventScroll: true });
  });

  /** Moves a token and announces where it went; shared by arrow keys and the chip menu. */
  const moveTo = (key: string, target: DropTarget) => {
    const found = findSidebarRowToken(layout, key);
    if (!found) return;
    const next = moveSidebarRowToken(layout, key, target.line, target.index);
    const item = label(found.token.id);
    const moved = findSidebarRowToken(next, key);
    if (moved === null) {
      // A spacer moved to Hidden is removed, so focus goes to what now sits in its place.
      const saved = resolveSidebarRowLayout(storedSidebarRowLayout(next))[found.line];
      focusKeyRef.current = (saved[found.index] ?? saved[found.index - 1])?.key ?? null;
      setAnnouncement(t("Removed {item}.", { item }));
    } else {
      // Saving renumbers spacers by position, so focus the token now at the moved one's place.
      focusKeyRef.current =
        resolveSidebarRowLayout(storedSidebarRowLayout(next))[moved.line][moved.index]?.key ?? key;
      setAnnouncement(
        t("{item} moved to {line}, position {position} of {count}.", {
          item,
          line: names[target.line],
          position: moved.index + 1,
          count: next[target.line].length,
        }),
      );
    }
    void saveSidebarRowLayout(next);
  };
  const moveWithKey = (key: string, event: ReactKeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const found = findSidebarRowToken(layout, key);
    if (!found) return;
    const lineIndex = LINES.indexOf(found.line);
    let target: DropTarget | null = null;
    if (event.key === "ArrowLeft") {
      if (found.index > 0) target = { line: found.line, index: found.index - 1 };
    } else if (event.key === "ArrowRight") {
      if (found.index < layout[found.line].length - 1) {
        target = { line: found.line, index: found.index + 1 };
      }
    } else {
      const line = LINES[lineIndex + (event.key === "ArrowUp" ? -1 : 1)];
      if (line && !(line === "hidden" && found.token.id === "title")) {
        target = { line, index: Math.min(found.index, layout[line].length) };
      }
    }
    if (target !== null) moveTo(key, target);
  };
  const draggedToken = drag ? findSidebarRowToken(layout, drag.key)?.token : undefined;

  return (
    <DndContext
      sensors={sensors}
      // Scrolling mid-drag would move everything away from the measured positions.
      autoScroll={false}
      accessibility={{
        screenReaderInstructions: {
          draggable: t(
            "Use the arrow keys to move this item: left and right within its line, up and down to another line.",
          ),
        },
        announcements: {
          onDragStart: ({ active }) =>
            t("Picked up {item}.", { item: label(tokenIdOf(layout, active.id)) }),
          onDragOver: () => undefined,
          onDragMove: () => undefined,
          onDragEnd: ({ active }) =>
            dragRef.current?.target
              ? t("Dropped {item}.", { item: label(tokenIdOf(layout, active.id)) })
              : t("Put {item} back.", { item: label(tokenIdOf(layout, active.id)) }),
          onDragCancel: ({ active }) =>
            t("Put {item} back.", { item: label(tokenIdOf(layout, active.id)) }),
        },
      }}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
      onDragCancel={endDrag}
    >
      <div ref={rootRef} className="flex flex-col gap-5">
        <div aria-live="polite" className={SIDEBAR_SR_ONLY_CLS}>
          {announcement}
        </div>
        <section className="flex flex-col gap-2">
          <SidebarRowPreviewColumn layout={layout} />
        </section>
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className={ROW_EDITOR_CAPTION_CLS}>{t("Layout · drag items to move them")}</span>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                void saveSidebarRowLayout(
                  insertSidebarRowSpacer(layout, "bottom", Number.POSITIVE_INFINITY).layout,
                )
              }
            >
              <PlusIcon aria-hidden />
              {t("Spacer")}
            </Button>
          </div>
          <div className="flex flex-col gap-1.5">
            {LINES.map((line) => (
              <Lane
                key={line}
                layout={layout}
                line={line}
                label={names[line]}
                tokens={layout[line]}
                draggingKey={drag?.key ?? null}
                insertAt={drag?.target?.line === line ? drag.target.index : null}
                refusesDrag={line === "hidden" && draggedToken?.id === "title"}
                onKeyMove={moveWithKey}
                onMoveTo={moveTo}
              />
            ))}
          </div>
        </section>
        <p className={cn("-mt-3", ROW_EDITOR_CAPTION_CLS)}>
          {t(
            "A thread's status, such as Working or Done, shows in place of its time. With the time hidden, the status stays at the end of the top line.",
          )}
        </p>
        <RowHeightChoice layout={layout} />
      </div>
      {/* The dialog animates with a transform, which would offset a fixed overlay inside it. */}
      {createPortal(
        <DragOverlay dropAnimation={null} zIndex={100}>
          {draggedToken ? <ItemChip token={draggedToken} lifted /> : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

// Negative margins cancel the lane's gap, so the mark does not push items aside.
const INSERTION_MARK_CLASS_NAME = "-mx-1 h-5 w-0.5 shrink-0 rounded-full bg-primary";

function Lane(props: {
  layout: SidebarRowLayout;
  line: SidebarRowLine;
  label: string;
  tokens: ReadonlyArray<SidebarRowToken>;
  draggingKey: string | null;
  insertAt: number | null;
  refusesDrag: boolean;
  onKeyMove: (key: string, event: ReactKeyboardEvent) => void;
  onMoveTo: (key: string, target: DropTarget) => void;
}) {
  const t = useT();
  const hidden = props.line === "hidden";
  const over = props.insertAt !== null;
  // The insertion index skips the dragged item, matching how a move removes it first.
  const nodes: ReactNode[] = [];
  let position = 0;
  const marker = (
    <span key="insert" aria-hidden data-layout-insert="" className={INSERTION_MARK_CLASS_NAME} />
  );
  for (const token of props.tokens) {
    if (props.insertAt === position && token.key !== props.draggingKey) nodes.push(marker);
    if (token.key !== props.draggingKey) position++;
    nodes.push(
      <DraggableChip
        key={token.key}
        layout={props.layout}
        token={token}
        line={props.line}
        dragging={token.key === props.draggingKey}
        onKeyMove={props.onKeyMove}
        onMoveTo={props.onMoveTo}
      />,
    );
  }
  if (props.insertAt !== null && position <= props.insertAt) nodes.push(marker);
  return (
    <div
      data-layout-line={props.line}
      role="group"
      aria-label={props.label}
      className={cn(
        ROW_EDITOR_LANE_CLS,
        hidden ? ROW_EDITOR_LANE_HIDDEN_CLS : ROW_EDITOR_LANE_SHOWN_CLS,
        rowEditorWhen(over, ROW_EDITOR_LANE_OVER_CLS),
        props.refusesDrag && ROW_EDITOR_LANE_REFUSED_CLS,
      )}
    >
      <span className={cn("w-14 shrink-0", ROW_EDITOR_CAPTION_CLS)}>{props.label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {nodes}
        {hidden && props.tokens.length === 0 && props.insertAt === null ? (
          <span className={ROW_EDITOR_CAPTION_CLS}>{t("Drop an item here to hide it.")}</span>
        ) : null}
      </div>
    </div>
  );
}

function DraggableChip(props: {
  layout: SidebarRowLayout;
  token: SidebarRowToken;
  line: SidebarRowLine;
  dragging: boolean;
  onKeyMove: (key: string, event: ReactKeyboardEvent) => void;
  onMoveTo: (key: string, target: DropTarget) => void;
}) {
  const t = useT();
  const label = useItemLabel();
  const { attributes, listeners, setNodeRef } = useDraggable({ id: props.token.key });
  const [menuOpen, setMenuOpen] = useState(false);
  const chipRef = useRef<HTMLSpanElement>(null);
  const name = label(props.token.id);
  const isSpacer = props.token.id === "spacer";
  const hasForms = sidebarRowItemForms(props.token.id).length > 0;
  const handle = (
    <span
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onKeyDown={(event) => {
        // The chip's menu is its only pointer-free way to move to a line by name.
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          setMenuOpen(true);
          return;
        }
        props.onKeyMove(props.token.key, event);
      }}
      data-layout-key={props.token.key}
      data-layout-item-line={props.line}
      aria-label={t("Move {item}", { item: name })}
      aria-haspopup="menu"
      className={cn(ROW_EDITOR_HANDLE_CLS)}
    >
      <ItemChip token={props.token} joined />
    </span>
  );
  return (
    <span
      ref={chipRef}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={cn(
        ROW_EDITOR_CHIP_CLS,
        isSpacer && ROW_EDITOR_CHIP_SPACER_CLS,
        props.dragging && ROW_EDITOR_CHIP_DRAGGING_CLS,
      )}
    >
      {isSpacer ? (
        handle
      ) : (
        <Tooltip>
          <TooltipTrigger render={handle} />
          <TooltipPopup side="top">{name}</TooltipPopup>
        </Tooltip>
      )}
      <ItemMenu
        layout={props.layout}
        token={props.token}
        line={props.line}
        name={name}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchor={chipRef}
        hasForms={hasForms}
        onMoveTo={props.onMoveTo}
      />
    </span>
  );
}

/**
 * Show as (items with forms) and Move to. An item with forms opens it from its form label; every
 * chip opens it from its context menu, so nothing needs a pointer to change.
 */
function ItemMenu(props: {
  layout: SidebarRowLayout;
  token: SidebarRowToken;
  line: SidebarRowLine;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
  hasForms: boolean;
  onMoveTo: (key: string, target: DropTarget) => void;
}) {
  const t = useT();
  const names = lineLabels(t);
  const forms = sidebarRowItemForms(props.token.id);
  const spacer = props.token.id === "spacer";
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange}>
      {props.hasForms ? (
        <MenuTrigger
          render={<button type="button" className={ROW_EDITOR_FORM_TRIGGER_CLS} />}
          aria-label={t("Options for {item}", { item: props.name })}
        >
          {props.token.form ? <span>{formLabelOf(t, props.token.form)}</span> : null}
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
        </MenuTrigger>
      ) : null}
      <MenuPopup align="start" anchor={props.hasForms ? undefined : props.anchor}>
        {forms.length > 0 ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>{t("Show {item} as", { item: props.name })}</MenuGroupLabel>
              <MenuRadioGroup
                value={props.token.form}
                onValueChange={(form: SidebarRowItemForm) =>
                  void saveSidebarRowLayout(
                    setSidebarRowTokenForm(props.layout, props.token.key, form),
                  )
                }
              >
                {forms.map((form) => (
                  <MenuRadioItem key={form} value={form} closeOnClick>
                    <span className="flex items-center gap-3">
                      <span className="flex-1">{formLabelOf(t, form)}</span>
                      <span className="flex size-3.5 shrink-0">
                        <MenuRadioItemIndicator />
                      </span>
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuGroup>
          <MenuGroupLabel>{t("Move {item}", { item: props.name })}</MenuGroupLabel>
          {LINES.map((line) => {
            const refused = line === "hidden" && props.token.id === "title";
            return (
              <MenuItem
                key={line}
                disabled={line === props.line || refused}
                onClick={() =>
                  props.onMoveTo(props.token.key, {
                    line,
                    index: Number.POSITIVE_INFINITY,
                  })
                }
              >
                {line === "hidden" && spacer
                  ? t("Remove spacer")
                  : t("Move to {line}", { line: names[line] })}
              </MenuItem>
            );
          })}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** A chip names its item; the preview above shows how the sidebar draws it. */
function ItemChip(props: { token: SidebarRowToken; lifted?: boolean; joined?: boolean }) {
  const t = useT();
  const label = useItemLabel();
  if (props.token.id === "spacer") {
    return <span className={ROW_EDITOR_SPACER_FACE_CLS}>{t("space")}</span>;
  }
  const Icon = ITEM_ICONS[props.token.id];
  return (
    <span
      className={cn(
        ROW_EDITOR_CHIP_FACE_CLS,
        props.lifted && ROW_EDITOR_CHIP_LIFTED_CLS,
        props.joined && "h-6 pe-1",
      )}
    >
      <GripVerticalIcon aria-hidden className={cn("size-3 shrink-0", ROW_EDITOR_MUTED_CLS)} />
      <Icon aria-hidden className={cn("size-3.5 shrink-0", ROW_EDITOR_MUTED_CLS)} />
      <span className="min-w-0 truncate">{label(props.token.id)}</span>
      {/* A joined chip shows its form label in the menu trigger beside it. */}
      {props.token.form && !props.joined ? (
        <span className={cn("shrink-0", ROW_EDITOR_MUTED_CLS)}>
          {formLabelOf(t, props.token.form)}
        </span>
      ) : null}
    </span>
  );
}

/** Two sketched choices: rows that fold empty lines, or rows that all keep every line. */
function RowHeightChoice({ layout }: { layout: SidebarRowLayout }) {
  const t = useT();
  const fixed = layout.keepLines.length > 0;
  const setFixed = (kept: boolean) =>
    void saveSidebarRowLayout(
      setSidebarRowLineKept(setSidebarRowLineKept(layout, "middle", kept), "bottom", kept),
    );
  return (
    <section className="flex flex-col gap-2">
      <span id="sidebar-row-height-label" className={ROW_EDITOR_CAPTION_CLS}>
        {t("Row height")}
      </span>
      <RadioGroup
        aria-labelledby="sidebar-row-height-label"
        value={fixed ? "same" : "fit"}
        onValueChange={(value) => setFixed(value === "same")}
        className="grid grid-cols-1 sm:grid-cols-2"
      >
        {(["fit", "same"] as const).map((choice) => {
          const chosen = (choice === "same") === fixed;
          return (
            <label
              key={choice}
              className={cn(
                ROW_EDITOR_CHOICE_CLS,
                rowEditorWhen(chosen, ROW_EDITOR_CHOICE_ON_CLS, ROW_EDITOR_CHOICE_OFF_CLS),
              )}
            >
              <HeightSketch same={choice === "same"} />
              <Radio value={choice} />
              {choice === "same" ? t("Same height") : t("Fit each thread")}
            </label>
          );
        })}
      </RadioGroup>
    </section>
  );
}

// Lines each sketched thread has: one full, one with only a title, one without a last line.
const SKETCH_ROWS = [
  { key: "full", lines: [true, true, true] },
  { key: "title-only", lines: [false, true, false] },
  { key: "no-last-line", lines: [true, true, false] },
] as const;
const SKETCH_LINES = ["project", "title", "details"] as const;
const SKETCH_LINE_WIDTHS = ["w-3/5", "w-full", "w-4/5"] as const;

function HeightSketch({ same }: { same: boolean }) {
  // Fit each thread drops a thread's empty lines; Same height keeps them as blank space.
  return (
    <span aria-hidden className={ROW_EDITOR_SKETCH_CLS}>
      {SKETCH_ROWS.map(({ key, lines }) => (
        <span key={key} className={ROW_EDITOR_SKETCH_ROW_CLS}>
          {SKETCH_LINES.map((name, line) =>
            lines[line] || same ? (
              <span
                key={name}
                className={cn(
                  ROW_EDITOR_SKETCH_BAR_CLS,
                  SKETCH_LINE_WIDTHS[line],
                  lines[line] && (line === 1 ? "bg-(--t1)" : "bg-(--t2)"),
                )}
              />
            ) : null,
          )}
        </span>
      ))}
    </span>
  );
}
