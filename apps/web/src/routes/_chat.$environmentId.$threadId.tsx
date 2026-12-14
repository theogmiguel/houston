import { createFileRoute } from "@tanstack/react-router";

import { workflowRunOfSearch } from "../components/workflows/workflowRunOpen";

// The _chat layout owns ChatView so draft promotion keeps it mounted. `workflowRun` is the run the
// thread has open in place of its conversation.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (raw: Record<string, unknown>): { workflowRun?: string } => {
    const workflowRun = workflowRunOfSearch(raw);
    return workflowRun === null ? {} : { workflowRun };
  },
  component: () => null,
});
