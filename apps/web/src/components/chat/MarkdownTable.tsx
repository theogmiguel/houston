import { Check, Copy } from "lucide";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  serializeTableElementToCsv,
  serializeTableElementToMarkdown,
} from "../../markdown-clipboard";
import { MorphIcon } from "../MorphIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { CODE_BLOCK_FLOATING_ACTIONS_CLS, CODE_BLOCK_GROUP_CLS } from "../ui/work-log-recipes";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { reportMarkdownActionFailure } from "./markdownActionFailure";

/** Moves a node without detaching it where the browser can, so focus inside it survives. */
function moveInto(parent: Element, node: Element) {
  const { moveBefore } = parent as Element & {
    moveBefore?: (node: Node, child: Node | null) => void;
  };
  if (moveBefore !== undefined && parent.isConnected && node.isConnected) {
    moveBefore.call(parent, node, null);
  } else {
    parent.appendChild(node);
  }
}

// ScrollArea measures itself on mount, so only a table observed wider than its lane gets one.
// The table renders through a portal into a host node that moves between lane and scroll area,
// so the swap keeps its subtree mounted.
function TableScroll({ children }: { children: ReactNode }) {
  const [host] = useState(() => document.createElement("div"));
  const laneRef = useRef<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const place = (slot: HTMLDivElement | null) => {
    if (slot !== null && host.parentNode !== slot) moveInto(slot, host);
  };
  // React reattaches both refs on a re-render, in either order; the hidden lane must not win.
  const placeInLane = (lane: HTMLDivElement | null) => {
    laneRef.current = lane;
    if (!overflows) place(lane);
  };
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- observes the table's and the lane's widths to swap in the scroll area before paint
  useEffect(() => {
    const lane = laneRef.current;
    const table = host.querySelector("table");
    if (overflows || !lane || !table) return;
    const widths = new Map<Element, number>();
    return observeResize([lane, table], (entries) => {
      for (const entry of entries) {
        widths.set(entry.target, entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width);
      }
      if ((widths.get(table) ?? 0) > (widths.get(lane) ?? Infinity) + 0.5) setOverflows(true);
    });
  }, [host, overflows]);
  return (
    <>
      {overflows && (
        <ScrollArea radius="none" chainVerticalScroll scrollFade className="w-full max-w-full">
          <div ref={place} />
        </ScrollArea>
      )}
      <div
        ref={placeInLane}
        className={overflows ? "hidden" : "w-full max-w-full overflow-x-auto"}
      />
      {createPortal(children, host)}
    </>
  );
}

export function MarkdownTable({ children, ...props }: ComponentProps<"table">) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard<"markdown" | "csv">({
    timeout: 1200,
    onError: (cause, format) =>
      reportMarkdownActionFailure({ operation: "copy-table", format }, cause),
  });
  const copyLabel = copied ? "Copied" : "Copy table";

  const handleCopy = (format: "markdown" | "csv") => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    copyToClipboard(
      format === "markdown"
        ? serializeTableElementToMarkdown(table)
        : serializeTableElementToCsv(table),
      format,
    );
  };

  return (
    <div
      ref={containerRef}
      className={cn("chat-markdown-table-container relative", CODE_BLOCK_GROUP_CLS)}
    >
      <TableScroll>
        <table {...props}>{children}</table>
      </TableScroll>
      <div className={cn("absolute end-0 top-1 flex select-none", CODE_BLOCK_FLOATING_ACTIONS_CLS)}>
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={copyLabel}
                    />
                  }
                />
              }
            >
              <MorphIcon className="size-3" icon={copied ? Check : Copy} />
            </TooltipTrigger>
            <TooltipPopup side="top">{copyLabel}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => handleCopy("markdown")}>Copy as Markdown</MenuItem>
            <MenuItem onClick={() => handleCopy("csv")}>Copy as CSV</MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
