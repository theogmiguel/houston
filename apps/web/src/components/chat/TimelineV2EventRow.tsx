import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { SHOW_MORE_CLS } from "../ui/timeline-row-recipes";
import { use } from "react";
import { useT } from "~/i18n/useT";
import { WorkLogBlock } from "./WorkLog";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { LinkRequestCard } from "./LinkRequestCard";
import { ProjectRequestCard } from "./ProjectRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const { item, visibility } = row.projectedItem;
  if (item.type === "subagent") {
    return <V2SubagentLines key={row.id} row={row} />;
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "project_request") {
    return (
      <ProjectRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}

function V2SubagentLines({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const t = useT();
  const ctx = use(TimelineRowCtx);
  const disclosure = row.agentDisclosure;
  const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
  return (
    <WorkLogBlock continues={row.continuesWorkLog}>
      {(row.subagents ?? [row.projectedItem]).map(({ item }) => (
        <V2LifecycleRow
          environmentId={ctx.activeThreadEnvironmentId}
          key={item.id}
          item={item}
          runs={ctx.runs}
          onOpenThread={ctx.onOpenThread}
        />
      ))}
      {disclosure ? (
        <button
          type="button"
          aria-expanded={disclosure.expanded}
          data-scroll-anchor-ignore
          onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
          className={SHOW_MORE_CLS}
        >
          {disclosure.expanded
            ? t("Show less")
            : t("Show {count} more", { count: disclosure.count })}
          <Chevron aria-hidden className="size-3.5 shrink-0" />
        </button>
      ) : null}
    </WorkLogBlock>
  );
}
