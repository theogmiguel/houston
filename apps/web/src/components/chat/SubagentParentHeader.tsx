import { ArrowUpRightIcon, UsersIcon, WorkflowIcon } from "lucide-react";

import { Button } from "../ui/button";

export function SubagentParentHeader(props: {
  readonly title: string;
  /** A provider-native workflow's thread reads as the parent's workflow, not as a sub-agent. */
  readonly kind?: "subagent" | "workflow" | undefined;
  readonly environmentLabel?: string | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  const Icon = props.kind === "workflow" ? WorkflowIcon : UsersIcon;
  return (
    <div
      data-subagent-parent-header
      className="flex h-[34px] min-w-0 shrink-0 items-center gap-2 border-b border-border bg-(--pane-head) ps-3 pe-1.5 text-xs text-(--t2)"
    >
      <Icon aria-hidden className="size-3.25 shrink-0 text-(--houston)" />
      <span className="min-w-0 truncate">
        {props.kind === "workflow" ? "Workflow of" : "Subagent of"}{" "}
        <b className="font-semibold text-(--t1)">{props.title}</b>
        {props.environmentLabel ? ` on ${props.environmentLabel}` : null}
      </span>
      <span className="flex-1" />
      {props.onOpen === undefined ? null : (
        <Button size="xs" variant="ghost" onClick={props.onOpen}>
          <ArrowUpRightIcon className="size-3.25" />
          Open parent
        </Button>
      )}
    </div>
  );
}
