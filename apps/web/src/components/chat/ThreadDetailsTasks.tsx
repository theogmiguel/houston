import type { OrchestrationV2PlanStep } from "@houston-app/contracts";
import { CircleCheckIcon, CircleIcon } from "lucide-react";

import { useT } from "~/i18n/useT";

import { DETAILS_SCROLL_LIST_CLS, DETAILS_TASK_REST_CLS } from "../ui/thread-details-recipes";
import { ThreadDetailsRow, ThreadDetailsRowContent } from "../ui/thread-details-row";
import { ThreadDetailsGroup } from "./ThreadDetailsSection";
import { StreamingGlyph } from "./TimelineRowParts";

/** The agent's current list, one row per step. Nothing renders without steps. */
export function ThreadDetailsTasks({ steps }: { steps: ReadonlyArray<OrchestrationV2PlanStep> }) {
  const t = useT();
  const labelClass = (step: OrchestrationV2PlanStep) =>
    step.status === "running" ? undefined : DETAILS_TASK_REST_CLS;
  return (
    <ThreadDetailsGroup>
      {steps.length === 0 ? null : (
        <ul
          aria-label={t("Tasks")}
          data-thread-details-tasks=""
          className={DETAILS_SCROLL_LIST_CLS}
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
                  label={<span className={labelClass(step)}>{step.text}</span>}
                />
              </ThreadDetailsRow>
            </li>
          ))}
        </ul>
      )}
    </ThreadDetailsGroup>
  );
}
