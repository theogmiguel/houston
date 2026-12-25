import { type OrchestrationV2TurnItem } from "@houston-app/contracts";

type SubagentStatus = OrchestrationV2TurnItem["status"];

export function isSubagentRunning(status: SubagentStatus): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

export function subagentStatusLabel(status: SubagentStatus): string {
  switch (status) {
    case "completed":
      return "Ready";
    case "running":
    case "pending":
      return "Running";
    case "waiting":
      return "Waiting";
    case "failed":
      return "Failed";
    case "idle":
      return "Idle";
    case "cancelled":
    case "interrupted":
      return "Stopped";
  }
}
