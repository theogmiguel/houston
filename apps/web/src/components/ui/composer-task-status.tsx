import type { OrchestrationV2PlanStep } from "@houston-app/contracts";
import { CheckCircle2Icon, CircleIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";
import { StreamingGlyph } from "../chat/TimelineRowParts";

/**
 * The agent's todo list as a tray line: the current step and its progress, opening to every step
 * above it. Nothing renders without steps.
 */
export function ComposerTaskStatus({ steps }: { steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  if (steps.length === 0) return null;
  const completed = steps.filter((step) => step.status === "completed").length;
  const current = steps.find((step) => step.status === "running");
  const position = current ? steps.indexOf(current) + 1 : completed;
  const title = current?.text ?? steps.find((step) => step.status !== "completed")?.text;
  return (
    <section
      data-composer-task-status={expanded ? "expanded" : "collapsed"}
      className="flex min-w-0 flex-col border-t border-(--card-edge)"
    >
      {expanded ? (
        <ol className="grid max-h-40 gap-2 overflow-y-auto border-b border-(--card-edge) px-3 py-2.5">
          {steps.map((step) => (
            <li
              key={step.id}
              className={cn(
                "flex min-w-0 items-center gap-2",
                step.status === "pending" ? "text-muted-foreground" : "text-secondary-foreground",
              )}
            >
              {step.status === "completed" ? (
                <CheckCircle2Icon
                  aria-hidden
                  className="size-3.5 shrink-0 text-success-foreground"
                />
              ) : step.status === "running" ? (
                <StreamingGlyph />
              ) : (
                <CircleIcon aria-hidden className="size-3.5 shrink-0 text-(--houston)" />
              )}
              <span className="min-w-0 flex-1 truncate">{step.text}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {step.status === "running"
                  ? t("now")
                  : step.durationMs !== undefined
                    ? `${Math.round(step.durationMs / 1000)}s`
                    : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex h-8.5 w-full min-w-0 cursor-pointer items-center gap-2 ps-3 pe-3 text-start outline-none hover:bg-(--hover) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ListChecksIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-foreground">{title ?? t("Tasks")}</span>
        <span className="flex-1" />
        <span aria-hidden className="flex max-w-24 min-w-0 items-center gap-1 overflow-hidden">
          {steps.map((step) => (
            <span
              key={step.id}
              data-step-status={step.status}
              className={cn(
                "h-[3px] w-3 flex-none rounded-full",
                step.status === "completed"
                  ? "bg-(--t2)"
                  : step.status === "running"
                    ? "bg-(--houston)"
                    : "bg-(--line-strong)",
              )}
            />
          ))}
        </span>
        <span
          aria-label={t("{completed} of {total} tasks done", {
            completed,
            total: steps.length,
          })}
          className="shrink-0 text-muted-foreground tabular-nums"
        >
          {t("{position} of {total}", { position, total: steps.length })}
        </span>
      </button>
    </section>
  );
}
