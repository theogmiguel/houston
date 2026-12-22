import type { OrchestrationV2PlanStep } from "@houston-app/contracts";
import { CircleCheckIcon, CircleIcon } from "lucide-react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";

import { ThreadDetailsRow, ThreadDetailsRowContent } from "../ui/thread-details-row";
import { ThreadDetailsGroup } from "./ThreadDetailsSection";
import { StreamingGlyph } from "./TimelineRowParts";

/** The agent's current list, one row per step. Nothing renders without steps. */
export function ThreadDetailsTasks({ steps }: { steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const t = useT();
  return (
    <ThreadDetailsGroup>
      {steps.length === 0 ? null : (
        <ul
          aria-label={t("Tasks")}
          data-thread-details-tasks=""
          className="m-0 max-h-[13.5rem] list-none overflow-y-auto overscroll-contain p-0"
        >
          {steps.map((step) => (
            <li key={step.id} aria-current={step.status === "running" ? "step" : undefined}>
              <ThreadDetailsRow>
                <ThreadDetailsRowContent
                  icon={
                    step.status === "completed" ? (
                      <CircleCheckIcon aria-label={t("Done")} />
                    ) : step.status === "running" ? (
                      <StreamingGlyph />
                    ) : (
                      <CircleIcon aria-label={t("Pending")} />
                    )
                  }
                  label={
                    <span className={cn(step.status !== "running" && "text-muted-foreground")}>
                      {step.text}
                    </span>
                  }
                />
              </ThreadDetailsRow>
            </li>
          ))}
        </ul>
      )}
    </ThreadDetailsGroup>
  );
}
