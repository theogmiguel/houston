import { X } from "lucide-react";
import type { KeyboardEvent } from "react";

import { cn } from "~/lib/utils";

import { Button } from "./button";
import { LiveDot } from "./live-dot";
import { ScrollArea } from "./scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

export interface TerminalTabItem {
  readonly id: string;
  readonly label: string;
  readonly closeLabel: string;
  /** A process is running in the session. */
  readonly running: boolean;
}

const ARROW_STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

/** The sessions of a terminal as tabs in its bar; past the bar's width they scroll. */
export function TerminalTabs({
  tabs,
  activeId,
  canClose,
  onSelect,
  onClose,
}: {
  readonly tabs: ReadonlyArray<TerminalTabItem>;
  readonly activeId: string;
  readonly canClose: boolean;
  readonly onSelect: (id: string) => void;
  readonly onClose: (id: string) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const step = ARROW_STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const next = tabs[(index + (rtl ? -step : step) + tabs.length) % tabs.length];
    if (!next) return;
    onSelect(next.id);
  };
  return (
    <ScrollArea
      hideScrollbars
      scrollFade
      radius="none"
      className="h-auto w-auto min-w-0 flex-initial"
    >
      <div
        role="tablist"
        aria-label="Terminal sessions"
        className="flex w-max items-center gap-0.5"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          return (
            <div
              key={tab.id}
              ref={active ? revealTab : undefined}
              className={cn(
                "group/terminal-tab relative flex h-7 shrink-0 items-center rounded-(--r-ctl) max-phone:h-11",
                active
                  ? "bg-(--sel) text-foreground"
                  : "text-muted-foreground hover:bg-hover hover:text-foreground",
              )}
              onAuxClick={(event) => {
                if (event.button !== 1 || !canClose) return;
                event.preventDefault();
                onClose(tab.id);
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className={cn(
                  "flex h-full max-w-48 items-center gap-1.5 rounded-(--r-ctl) px-2 text-body focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  canClose && active && "pointer-coarse:pe-7",
                )}
                onClick={() => onSelect(tab.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {tab.running ? <LiveDot label="Running" /> : null}
                <span className="truncate">{tab.label}</span>
              </button>
              {canClose ? (
                <span
                  className={cn(
                    "absolute end-0.5 rounded-(--r-badge) bg-(--pane) opacity-0 group-hover/terminal-tab:opacity-100 has-focus-visible:opacity-100",
                    active && "pointer-coarse:opacity-100",
                  )}
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-micro"
                          variant="ghost"
                          aria-label={tab.closeLabel}
                          onClick={() => onClose(tab.id)}
                        />
                      }
                    >
                      <X />
                    </TooltipTrigger>
                    <TooltipPopup>{tab.closeLabel}</TooltipPopup>
                  </Tooltip>
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}

function revealTab(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
