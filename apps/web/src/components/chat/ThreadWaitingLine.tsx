import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";
import { presentPendingBackgroundWork } from "@houston-app/client-runtime/state/thread-execution";
import { threadWaitReason } from "@houston-app/client-runtime/state/thread-waiting";
import type { ThreadWaitReason } from "@houston-app/shared/threadWaiting";
import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinuteMs } from "~/hooks/useNowMinute";
import { useT } from "~/i18n/useT";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { formatThreadWaitSentence } from "~/threads/waitingSentence";
import { cn } from "~/lib/utils";
import { THREAD_WAITING_LINE_CLS } from "../ui/thread-waiting";
import { ThreadStatusKindGlyph, type ThreadStatusKind } from "../ui/thread-state-glyph";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

// The child list and its popover open rarely: keep them, and the shell readers behind
// them, off the boot path.
const WaitingChildrenPopover = lazy(() => import("./ThreadWaitingChildrenPopover"));

function waitReasonGlyphKind(reason: ThreadWaitReason): ThreadStatusKind {
  switch (reason.kind) {
    case "question":
    case "approval":
      return "needs";
    case "usage_limit":
    case "usage_limited":
      return "limited";
    case "sign_in":
    case "stopping":
    case "subagents":
    case "other_thread":
    case "queued":
    case "background":
      return "waiting";
  }
}

/**
 * One line saying why a thread waits, on the pane's tab bar and on the sidebar row.
 * A wait with children opens a list of every waiting child, each linked.
 */
export function ThreadWaitingLine({
  thread,
  reason: givenReason,
  variant = "pane",
  className,
}: {
  readonly thread: EnvironmentThreadShell;
  /** The reason the caller already derived, so one row derives it once. */
  readonly reason?: ThreadWaitReason;
  readonly variant?: "pane" | "sidebar";
  readonly className?: string;
}) {
  const t = useT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMs = useNowMinuteMs();
  const reason = givenReason ?? threadWaitReason(thread);
  const instanceLabel = useAtomValue(
    serverEnvironment.providersValueAtom(thread.environmentId),
    (providers) => {
      if (reason?.providerInstanceId === undefined) return null;
      return (
        deriveProviderInstanceEntries(providers ?? []).find(
          (entry) => entry.instanceId === reason.providerInstanceId,
        )?.displayName ?? null
      );
    },
  );
  if (reason === null) return null;
  const backgroundTitle =
    reason.kind === "background"
      ? presentPendingBackgroundWork(thread.pendingBackgroundTasks)?.title
      : undefined;
  const sentence = formatThreadWaitSentence(reason, {
    timestampFormat,
    instanceLabel,
    ...(backgroundTitle === undefined ? {} : { backgroundTitle }),
    nowMs,
    translate: t,
  });
  const content = (
    <>
      <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
        <ThreadStatusKindGlyph kind={waitReasonGlyphKind(reason)} />
      </span>
      <span className="min-w-0 truncate">{sentence}</span>
    </>
  );
  const lineClassName = cn(
    "flex min-w-0",
    THREAD_WAITING_LINE_CLS,
    variant === "sidebar" && "max-w-full",
    className,
  );
  const plain = (
    <span
      aria-label={sentence}
      className={lineClassName}
      data-waiting-surface={variant}
      data-thread-waiting-line={reason.kind}
    >
      {content}
    </span>
  );
  const hasChildren = (reason.childThreadIds ?? []).length > 0;
  if (!hasChildren) {
    // The line truncates on a narrow surface: the tooltip keeps the cut-off reset time readable.
    return (
      <Tooltip>
        <TooltipTrigger render={plain} />
        <TooltipPopup side="bottom" align="start">
          {sentence}
        </TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Suspense fallback={plain}>
      <WaitingChildrenPopover
        thread={thread}
        reason={reason}
        sentence={sentence}
        variant={variant}
        lineClassName={lineClassName}
      >
        {content}
      </WaitingChildrenPopover>
    </Suspense>
  );
}
