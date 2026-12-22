import type { ScopedThreadRef } from "@houston-app/contracts";
import type { CSSProperties, ReactNode, Ref } from "react";

import { COMPOSER_STACK_FOOT_CLS } from "../ui/chat-chrome-recipes";
import { ComposerTray, type TrayLine } from "../ui/composer-tray";
import { Swap } from "../ui/swap";
import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { ComposerSurface } from "./ComposerSurface";

/**
 * The composer with what stands above it: child approvals, the approval that takes the
 * composer's place and background work. Notices, the queue and the task list are tray lines the
 * composer draws; a card that replaces the composer keeps them under it.
 */
export function ComposerStack({
  anchorRef,
  style,
  threadRef,
  phoneShell,
  approvalCard,
  approvalRequestId,
  trayLines,
  renderQueue,
  draftLines,
  backgroundWorkCard,
  subagentBar,
  busy,
  children,
}: {
  readonly anchorRef: Ref<HTMLDivElement>;
  readonly style: CSSProperties | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly phoneShell: boolean;
  readonly approvalCard: ReactNode;
  /** Set while an approval takes the composer's place. */
  readonly approvalRequestId: string | null;
  /** The thread's error, machine notices and tasks, drawn here only while the composer is gone. */
  readonly trayLines: ReadonlyArray<TrayLine>;
  readonly renderQueue:
    | ((render: (lines: ReadonlyArray<TrayLine>) => ReactNode) => ReactNode)
    | null;
  /** Notices of a new thread's centered composer, drawn under it. */
  readonly draftLines: ReadonlyArray<TrayLine>;
  readonly backgroundWorkCard: ReactNode;
  readonly subagentBar: ReactNode;
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  const replaced = approvalRequestId !== null;
  const replacedTray = (queueLines: ReadonlyArray<TrayLine>) => (
    <ComposerTray lines={[...trayLines, ...queueLines]} detached className="mt-1" />
  );
  return (
    <div ref={anchorRef} className="relative z-10" style={style}>
      <ChildThreadApprovals threadRef={threadRef} />
      <Swap swapKey={approvalRequestId ?? "none"}>{approvalCard}</Swap>
      {replaced ? (renderQueue ? renderQueue(replacedTray) : replacedTray([])) : null}
      {backgroundWorkCard ? <div className="mb-1">{backgroundWorkCard}</div> : null}
      <ComposerSurface.Shell className={replaced ? "hidden" : undefined}>
        <ComposerSurface.Host inert={busy} aria-busy={busy}>
          <div className="relative z-10">
            {subagentBar}
            {children}
          </div>
        </ComposerSurface.Host>
        {draftLines.length > 0 ? (
          // Out of flow, like the headline, so a notice never moves the centered composer.
          // Short windows pin the composer to the bottom, where an out-of-flow notice
          // would fall off-screen, so there it takes space and lifts the composer.
          <div className="absolute inset-x-0 top-full pt-4 [@media(max-height:34rem)]:static">
            <ComposerTray lines={draftLines} detached />
          </div>
        ) : null}
      </ComposerSurface.Shell>
      <div aria-hidden className={phoneShell ? "h-4" : COMPOSER_STACK_FOOT_CLS} />
    </div>
  );
}
