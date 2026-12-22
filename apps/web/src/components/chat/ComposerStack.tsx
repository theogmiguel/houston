import type { OrchestrationV2PlanStep, ScopedThreadRef } from "@houston-app/contracts";
import type { CSSProperties, ReactNode, Ref } from "react";

import { COMPOSER_STACK_FOOT_CLS } from "../ui/chat-chrome-recipes";
import { ComposerTaskStatus } from "../ui/composer-task-status";
import { Swap } from "../ui/swap";
import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { ComposerSurface } from "./ComposerSurface";

export interface ComposerStackTasks {
  readonly planId: string;
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
}

/**
 * The composer with everything docked above it: child approvals, the thread's error, the approval
 * that takes the composer's place, machine notices, the task list and background work.
 */
export function ComposerStack({
  anchorRef,
  style,
  threadRef,
  phoneShell,
  errorBanner,
  approvalCard,
  approvalRequestId,
  approvalQueue,
  environmentBanners,
  draftBanners,
  tasks,
  backgroundWorkCard,
  subagentBar,
  busy,
  children,
}: {
  readonly anchorRef: Ref<HTMLDivElement>;
  readonly style: CSSProperties | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly phoneShell: boolean;
  readonly errorBanner: ReactNode;
  readonly approvalCard: ReactNode;
  /** Set while an approval takes the composer's place. */
  readonly approvalRequestId: string | null;
  /** The queued messages, shown here only while an approval hides the composer that holds them. */
  readonly approvalQueue: ReactNode;
  readonly environmentBanners: ReadonlyArray<ComposerBannerStackItem>;
  /** Notices of a new thread's centered composer, drawn under it. */
  readonly draftBanners: ReadonlyArray<ComposerBannerStackItem>;
  readonly tasks: ComposerStackTasks | null;
  readonly backgroundWorkCard: ReactNode;
  readonly subagentBar: ReactNode;
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div ref={anchorRef} className="relative z-10" style={style}>
      <ChildThreadApprovals threadRef={threadRef} />
      {errorBanner ? <div className="mb-1">{errorBanner}</div> : null}
      <Swap swapKey={approvalRequestId ?? "none"}>{approvalCard}</Swap>
      {approvalQueue}
      {environmentBanners.length > 0 ? (
        <div className="mb-1">
          <ComposerBannerStack items={environmentBanners} detached />
        </div>
      ) : null}
      {tasks === null ? null : <ComposerTaskStatus key={tasks.planId} steps={tasks.steps} />}
      {backgroundWorkCard ? <div className="mb-1">{backgroundWorkCard}</div> : null}
      <ComposerSurface.Shell className={approvalRequestId === null ? undefined : "hidden"}>
        <ComposerSurface.Host inert={busy} aria-busy={busy}>
          <div className="relative z-10">
            {subagentBar}
            {children}
          </div>
        </ComposerSurface.Host>
        {draftBanners.length > 0 ? (
          // Out of flow, like the headline, so a notice never moves the centered composer.
          // Short windows pin the composer to the bottom, where an out-of-flow notice
          // would fall off-screen, so there it takes space and lifts the composer.
          <div className="absolute inset-x-0 top-full flex flex-col gap-1 pt-4 [@media(max-height:34rem)]:static">
            <ComposerBannerStack items={draftBanners} detached />
          </div>
        ) : null}
      </ComposerSurface.Shell>
      <div aria-hidden className={phoneShell ? "h-4" : COMPOSER_STACK_FOOT_CLS} />
    </div>
  );
}
