import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import { isDesktopHost } from "~/env";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { ListPage, ListSearch } from "../ui/list-page";
import { RefreshIcon } from "../ui/refresh-icon";
import { workspaceAreaProps } from "../../lib/workspaceFocus";

export function PullRequestsColumn({
  refreshing,
  onRefresh,
  searchInput,
  filters,
  rightPanelControl,
  titlebarControls,
  rightPanelOpen,
  maximizedAway,
  view,
  onView,
  queueCount,
  queueParked,
  listBody,
  queueBody,
  scrollRef,
  phone = false,
}: {
  /** A phone swaps the header row for its page bar and stacks the controls at 44px. */
  phone?: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  searchInput: ReactNode;
  /** The filter menus beside the search field. */
  filters: ReactNode;
  rightPanelControl: ReactNode;
  titlebarControls: ReactNode;
  rightPanelOpen: boolean;
  maximizedAway: boolean;
  view: "requests" | "queue";
  onView: (view: "requests" | "queue") => void;
  queueCount: number | null;
  queueParked: boolean;
  listBody: ReactNode;
  queueBody: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const contentArea = workspaceAreaProps("pull-requests", 1, "Pull requests");
  const searchRootRef = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- window keydown listener focuses the visible search input on Cmd/Ctrl+F
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key.toLowerCase() !== "f" || !(event.metaKey || event.ctrlKey)) return;
      if (event.altKey || event.shiftKey) return;
      event.preventDefault();
      const input = searchRootRef.current?.querySelector("input");
      input?.focus();
      input?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const queue = view === "queue";
  const queueLink = queue ? null : (
    <Button
      size={phone ? "default" : "sm"}
      variant="ghost"
      className={phone ? "ms-auto max-phone:h-11 max-phone:-mx-0.5" : undefined}
      onClick={() => onView("queue")}
    >
      Merge queue
      {queueCount === null ? null : (
        <span
          className={cn(
            "tabular-nums",
            queueParked ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {queueCount}
        </span>
      )}
      <ChevronRightIcon aria-hidden />
    </Button>
  );
  const back = (
    <Button
      size={phone ? "default" : "sm"}
      variant="ghost"
      className={phone ? "max-phone:h-11" : undefined}
      onClick={() => onView("requests")}
    >
      <ChevronLeftIcon aria-hidden />
      Pull requests
    </Button>
  );

  return (
    <div
      {...contentArea}
      inert={maximizedAway}
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-x-hidden bg-background",
        // The list takes whatever the right panel leaves; the panel's left-edge handle sets the split.
        maximizedAway ? "w-0 flex-none" : "flex-1",
      )}
    >
      <ListPage
        title={queue ? "Merge queue" : "Pull requests"}
        phone={phone}
        phoneActions={
          queue ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              className="-mr-3.5 size-11"
              aria-label="Refresh pull requests"
              onClick={onRefresh}
              disabled={refreshing}
            >
              <RefreshIcon size="md" refreshing={refreshing} />
            </Button>
          )
        }
        desktop={isDesktopHost}
        reserveNativeControls={!rightPanelOpen}
        headerStart={titlebarControls}
        headerEnd={rightPanelControl}
        filtersRef={searchRootRef}
        scrollRef={scrollRef}
        filters={
          queue ? (
            back
          ) : (
            <>
              <ListSearch>{searchInput}</ListSearch>
              {filters}
            </>
          )
        }
        trailing={queueLink}
      >
        {queue ? queueBody : listBody}
      </ListPage>
    </div>
  );
}
