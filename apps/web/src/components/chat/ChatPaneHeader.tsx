import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { ComponentProps, Ref } from "react";
import { createPortal } from "react-dom";

import { isDesktopHost } from "~/env";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { CHAT_PANE_HEADER_CLS, CHAT_PANE_HEADER_DESKTOP_CLS } from "../ui/chat-chrome-recipes";
import { ChatHeader } from "./ChatHeader";
import { PaneBarFacts } from "./PaneBarFacts";
import { ChatHeaderPanelControls, type PanelLayoutControlsProps } from "./PanelLayoutControls";

/**
 * A thread's title row and panel toggles. A layout pane draws no header: its title is the tab, and
 * its details toggle sits at the trailing end of the pane's tab bar.
 */
export function ChatPaneHeader({
  anchorRef,
  shown,
  paneBarSlot,
  rightPanelOpen,
  inlineRightPanelOwnsTitleBar,
  reserveTitleBarControlInset,
  header,
  panelControls,
}: {
  readonly anchorRef: Ref<HTMLElement>;
  readonly shown: boolean;
  /** The pane's tab bar slot, or null for a chat outside a layout pane. */
  readonly paneBarSlot: HTMLElement | null;
  readonly rightPanelOpen: boolean;
  readonly inlineRightPanelOwnsTitleBar: boolean;
  readonly reserveTitleBarControlInset: boolean;
  readonly header: ComponentProps<typeof ChatHeader>;
  readonly panelControls: PanelLayoutControlsProps;
}) {
  return (
    <>
      {shown ? (
        <header
          ref={anchorRef}
          data-chat-header
          data-drag-region="deep"
          className={cn(
            CHAT_PANE_HEADER_CLS,
            isDesktopHost
              ? cn(
                  CHAT_PANE_HEADER_DESKTOP_CLS,
                  rightPanelOpen ? "pl-3 sm:pl-5 pr-0" : "px-3 sm:px-5",
                  !inlineRightPanelOwnsTitleBar &&
                    "custom-chrome:pr-(--workspace-native-controls-inset)",
                  reserveTitleBarControlInset &&
                    !inlineRightPanelOwnsTitleBar &&
                    "wco:pr-(--workspace-native-controls-inset)",
                )
              : cn(
                  "flex h-(--workspace-topbar-height) min-h-(--workspace-topbar-height) shrink-0 items-center pl-(--workspace-gutter-start)",
                  rightPanelOpen ? "pr-0" : "pr-(--workspace-gutter-end)",
                  !inlineRightPanelOwnsTitleBar &&
                    "custom-chrome:pr-(--workspace-native-controls-inset)",
                ),
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          <ChatHeader {...header} />
          <ChatHeaderPanelControls {...panelControls} />
        </header>
      ) : null}
      {paneBarSlot === null
        ? null
        : createPortal(
            <>
              <PaneBarFacts
                threadRef={scopeThreadRef(header.activeThreadEnvironmentId, header.activeThreadId)}
                pullRequest={header.pullRequest}
                pullRequestCount={header.pullRequestCount}
                details={panelControls}
              />
              <ChatHeaderPanelControls {...panelControls} />
            </>,
            paneBarSlot,
          )}
    </>
  );
}
