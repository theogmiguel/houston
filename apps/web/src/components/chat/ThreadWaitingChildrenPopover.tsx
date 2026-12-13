import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
} from "@houston-app/client-runtime/state/models";
import type { ThreadWaitReason } from "@houston-app/shared/threadWaiting";
import { useState, type ReactNode } from "react";
import { useNowSecond } from "~/hooks/useNowSecond";
import { useT, type Translate } from "~/i18n/useT";
import { useThreadShell, useThreadShells } from "~/state/entities";
import { useThreadOpen } from "~/threads/threadOpenContext";
import { cn } from "~/lib/utils";
import { Popover, PopoverTrigger } from "../ui/popover";
import {
  THREAD_WAITING_TRIGGER_CLS,
  ThreadWaitingChildRow,
  ThreadWaitingPopoverContent,
} from "../ui/thread-waiting";

/** A child's state as its own shell reports it, for the subagent list. */
function waitingChildState(child: EnvironmentThreadShell, t: Translate): string {
  if (child.hasPendingApprovals || child.pendingSubagentRequest === "approval") {
    return t("Approval");
  }
  if (child.hasPendingUserInput || child.pendingSubagentRequest === "user_input") {
    return t("Question");
  }
  if (child.pendingStartHold != null) {
    return child.pendingStartHold.kind === "usage_limit" ? t("Held · limit") : t("Queued");
  }
  switch (child.runtime?.status) {
    case "preparing":
    case "starting":
      return t("Starting");
    case "queued":
      return t("Queued");
    case "running":
      return child.blockedOnThreadWait === true ? t("Waiting") : t("Working");
    case "waiting":
      return t("Waiting");
    case "failed":
      return child.runtime.lastErrorClass === "usage_limit" ? t("Limited") : t("Failed");
    default:
      return t("Waiting");
  }
}

function childElapsedStartedAt(child: EnvironmentThreadShell): string | null {
  return (
    resolveThreadWorkingStartedAt(child) ??
    child.latestRun?.startedAt ??
    child.latestRun?.requestedAt ??
    null
  );
}

/** One waiting child: its title, state and elapsed time, opening its thread where it runs. */
function WaitingChildRow({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: NonNullable<ThreadWaitReason["childThreadIds"]>[number];
}) {
  const t = useT();
  const openThread = useThreadOpen();
  const nowMs = useNowSecond();
  // A delegated child can live in a linked environment; its id is unique across them.
  const local = useThreadShell(scopeThreadRef(environmentId, threadId));
  const all = useThreadShells(local === null);
  const child = local ?? all.find((thread) => thread.id === threadId) ?? null;
  if (child === null) return null;
  const startedAt = childElapsedStartedAt(child);
  const elapsed =
    startedAt === null
      ? null
      : formatWorkingDurationLabel(Math.max(0, nowMs - Date.parse(startedAt)));
  const state = waitingChildState(child, t);
  return (
    <ThreadWaitingChildRow
      data-waiting-child={child.id}
      onClick={() => openThread(scopeThreadRef(child.environmentId, child.id))}
      title={child.title}
      state={state}
      elapsed={elapsed}
      aria-label={`${child.title}, ${state}${elapsed === null ? "" : `, ${elapsed}`}`}
    />
  );
}

/** The waiting line as a trigger for its child list; loaded on the first wait with children. */
export default function ThreadWaitingChildrenPopover({
  thread,
  reason,
  sentence,
  variant,
  lineClassName,
  children,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly reason: ThreadWaitReason;
  readonly sentence: string;
  readonly variant: "pane" | "sidebar";
  readonly lineClassName: string;
  readonly children: ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ids = reason.childThreadIds ?? [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={sentence}
            data-waiting-surface={variant}
            data-thread-waiting-line={reason.kind}
            onClick={(event) => event.stopPropagation()}
            className={cn(lineClassName, THREAD_WAITING_TRIGGER_CLS)}
          />
        }
      >
        {children}
      </PopoverTrigger>
      {open ? (
        <ThreadWaitingPopoverContent label={t("Waiting subagents")}>
          <ul className="flex min-w-[14rem] flex-col gap-0.5">
            {ids.map((id) => (
              <li key={id}>
                <WaitingChildRow environmentId={thread.environmentId} threadId={id} />
              </li>
            ))}
          </ul>
        </ThreadWaitingPopoverContent>
      ) : null}
    </Popover>
  );
}
