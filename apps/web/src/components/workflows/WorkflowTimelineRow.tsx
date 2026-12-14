import { use } from "react";

import type { TimelineRow } from "../chat/timelineRowContext";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { WorkflowApprovalCard } from "./WorkflowApprovalCard";
import { WorkflowRunLink } from "./WorkflowRunLink";

/** A workflow request or run its agent started, drawn among the thread's own rows. */
export function WorkflowTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "workflow" }> }) {
  const ctx = use(TimelineRowCtx);
  const environmentId = ctx.activeThreadEnvironmentId;
  return (
    <div className="min-w-0 px-1 max-phone:px-0">
      {row.item.kind === "approval" ? (
        <WorkflowApprovalCard environmentId={environmentId} item={row.item} />
      ) : (
        <WorkflowRunLink
          environmentId={environmentId}
          threadKey={ctx.routeThreadKey}
          run={row.item.run}
        />
      )}
    </div>
  );
}
