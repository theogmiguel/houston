import { ChevronRightIcon, DownloadIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { useT } from "../../../../i18n/useT";
import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";
import { Spinner } from "../../../ui/spinner";
import { ThreadStatusKindInkGlyph } from "../../../ui/thread-state-glyph";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../ui/tooltip";
import type { Cell } from "./connectionsModel";
import type { Machine } from "./useMachines";

/** The name column and one column per machine; every card and the headings share it. */
export function connectionsGrid(machineCount: number): CSSProperties {
  // One machine always fits; only several need a floor, below which the columns scroll.
  const column = machineCount > 1 ? "minmax(9.5rem,1fr)" : "minmax(0,1fr)";
  return { gridTemplateColumns: `${column} repeat(${machineCount},${column})` };
}

export const connectionsMinWidth = (machineCount: number): CSSProperties =>
  machineCount > 1 ? { minWidth: `${(machineCount + 1) * 9.5 + machineCount + 2}rem` } : {};

function ConnectionCell({
  cell,
  label,
  onPress,
}: {
  readonly cell: Cell;
  /** Names the connection and machine for assistive technology. */
  readonly label: string;
  readonly onPress: () => void;
}) {
  const t = useT();
  const text = t(cell.text);
  const name = `${text}: ${label}`;
  if (cell.tone === "pending") {
    return (
      <span role="status" className="flex h-7 items-center gap-2 text-muted-foreground">
        <Spinner tone="muted" size="sm" />
        {text}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-col items-start justify-center py-1">
      {cell.tone === "attention" ? (
        <span className="flex h-7 items-center gap-2">
          <ThreadStatusKindInkGlyph kind="needs" />
          <Button variant="outline" size="xs" aria-label={name} onClick={onPress}>
            {text}
          </Button>
        </span>
      ) : (
        <Button
          variant="ghost-muted"
          size="xs"
          className="-ms-2"
          aria-label={name}
          onClick={onPress}
        >
          {cell.tone === "ready" ? <ThreadStatusKindInkGlyph kind="ready" /> : null}
          {cell.tone === "get" ? <DownloadIcon /> : null}
          <span className="ps-1">{text}</span>
        </Button>
      )}
      {cell.error === undefined ? null : (
        <span role="alert" className="text-xs break-words text-destructive">
          {t(cell.error, cell.errorParams)}
        </span>
      )}
    </span>
  );
}

export function ConnectionRow({
  name,
  mark,
  nested = false,
  machines,
  cell,
  onPress,
  onOpen,
}: {
  readonly name: string;
  readonly mark: ReactNode;
  readonly nested?: boolean;
  readonly machines: ReadonlyArray<Machine>;
  readonly cell: (machine: Machine) => Cell | undefined;
  readonly onPress: (machine: Machine, cell: Cell) => void;
  /** Makes the name open the connection's own screen. */
  readonly onOpen?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <div
      data-connection-row={name}
      className="grid min-h-11 items-center gap-x-4 text-body"
      style={connectionsGrid(machines.length)}
    >
      <span
        className={cn(
          "sticky left-0 z-10 flex min-w-0 items-center gap-2.5 self-stretch bg-card",
          nested && "ps-6",
        )}
      >
        <span className="grid size-4 shrink-0 place-items-center">{mark}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              onOpen ? (
                <Button variant="ghost" className="-ms-2.5 min-w-0 shrink" onClick={onOpen} />
              ) : (
                <span className="truncate" />
              )
            }
          >
            {onOpen ? (
              <>
                <span className="truncate font-normal text-foreground">{name}</span>
                <ChevronRightIcon className="text-muted-foreground" />
              </>
            ) : (
              name
            )}
          </TooltipTrigger>
          <TooltipPopup>{name}</TooltipPopup>
        </Tooltip>
      </span>
      {machines.map((machine) => {
        if (machine.state === "loading") {
          return (
            <span key={machine.environmentId} className="text-muted-foreground">
              {t("Checking")}
            </span>
          );
        }
        const value = machine.state === "offline" ? undefined : cell(machine);
        if (value === undefined) {
          return (
            <span
              key={machine.environmentId}
              className="flex items-center gap-2 text-muted-foreground"
            >
              <ThreadStatusKindInkGlyph kind="idle" />
              {t("Unknown")}
            </span>
          );
        }
        return (
          <ConnectionCell
            key={machine.environmentId}
            cell={value}
            label={t("{name} on {machine}", { name, machine: machine.label })}
            onPress={() => onPress(machine, value)}
          />
        );
      })}
    </div>
  );
}
