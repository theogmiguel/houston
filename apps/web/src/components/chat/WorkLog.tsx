import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  WORK_LOG_FOCUS_RING_CLS,
  WORK_LOG_LINE_CLS,
  WORK_LOG_ICON_CLS,
  WORK_LOG_ICON_BOX_CLS,
  WORK_LOG_LABEL_CLS,
  WORK_LOG_LABEL_WRAP_CLS,
  WORK_LOG_LABEL_CLIP_CLS,
  WORK_LOG_BESIDE_CLS,
  WORK_LOG_ROW_CLS,
  WORK_LOG_BLOCK_CLS,
  WORK_LOG_DETAILS_CLS,
} from "../ui/timeline-row-recipes";
import { cn } from "../../lib/utils";

const GroupedRows = createContext(false);

/** Groups may span virtualized timeline items. Each part owns its trailing space. */
export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean | undefined;
  children: ReactNode;
}) {
  return <div className={WORK_LOG_BLOCK_CLS[continues ? "group-header" : layout]}>{children}</div>;
}

export function WorkLogList({ children }: { children: ReactNode }) {
  return (
    <GroupedRows value>
      <div className="flex min-w-0 flex-col ps-4">{children}</div>
    </GroupedRows>
  );
}

type RowContent = {
  icon?: ReactNode;
  label: ReactNode;
  /** Links right after the label. They sit outside a toggle, which would hide them from assistive tech. */
  beside?: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({
  icon,
  label,
  beside,
  trailing,
  wrapLabel,
  ...lineProps
}: RowContent & LineProps) {
  const toggleRing = lineProps.role === "button" && WORK_LOG_FOCUS_RING_CLS;
  return (
    <div
      {...(beside ? {} : lineProps)}
      className={cn(
        WORK_LOG_LINE_CLS,
        wrapLabel ? "items-start" : "items-center",
        !beside && toggleRing,
      )}
    >
      <div
        {...(beside ? lineProps : {})}
        className={cn("flex min-w-0 items-baseline gap-1.5", beside ? toggleRing : "flex-1")}
      >
        {icon ? (
          <span className={WORK_LOG_ICON_CLS}>
            <span className={WORK_LOG_ICON_BOX_CLS}>
              <span className="flex size-full items-center justify-center">{icon}</span>
            </span>
          </span>
        ) : null}
        <div
          className={cn(
            WORK_LOG_LABEL_CLS,
            wrapLabel ? WORK_LOG_LABEL_WRAP_CLS : WORK_LOG_LABEL_CLIP_CLS,
          )}
        >
          {label}
        </div>
      </div>
      {beside ? <div className={WORK_LOG_BESIDE_CLS}>{beside}</div> : null}
      {trailing}
    </div>
  );
}

function useRowClassName(interactive: boolean, focusable = interactive) {
  const grouped = use(GroupedRows);
  return cn(
    WORK_LOG_ROW_CLS,
    grouped ? "py-0" : "py-0.5",
    interactive && "cursor-pointer",
    focusable && WORK_LOG_FOCUS_RING_CLS,
  );
}

export function WorkLogButton({
  icon,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  const className = useRowClassName(true);
  return (
    <button {...buttonProps} type="button" className={className}>
      <WorkLogLine icon={icon} label={label} trailing={trailing} wrapLabel={wrapLabel} />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps | undefined;
};

/**
 * Div disclosure permits selectable detail and nested actions. `toggle` goes on
 * the header line only: assistive tech hides a button's children.
 */
export function WorkLogRow({
  icon,
  label,
  beside,
  trailing,
  wrapLabel = false,
  toggle,
  children,
  ...rowProps
}: RowContent & RowProps) {
  const className = useRowClassName(rowProps.onClick !== undefined, false);
  const detailsId = useId();
  return (
    <div {...rowProps} className={className}>
      <WorkLogLine
        aria-controls={toggle ? detailsId : undefined}
        {...toggle}
        icon={icon}
        label={label}
        beside={beside}
        trailing={trailing}
        wrapLabel={wrapLabel}
      />
      {toggle ? <div id={detailsId}>{children}</div> : children}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "compact-panel" | "media";

  followLive?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- pins the scroller's scrollTop to the bottom after each commit while following live output
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  return (
    <div
      ref={scrollerRef}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        atLiveEdgeRef.current = scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
      }}
      className={WORK_LOG_DETAILS_CLS[kind]}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}
