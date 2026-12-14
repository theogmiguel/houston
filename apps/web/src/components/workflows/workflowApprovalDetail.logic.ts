import type { HoustonWorkflowApprovalDetail } from "@houston-app/contracts";

import { shortHash } from "./workflowPresentation";

/** What a review of one file may show: the file as read, or why nothing is shown yet. */
export type ApprovalDetailView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "changed"; readonly message: string }
  | { readonly kind: "ready"; readonly detail: HoustonWorkflowApprovalDetail };

/**
 * Decides whether the detail a query holds may be shown as the review of `expectedHash`. A query
 * keeps its last success while it reads again and after a read fails, so that success can be the
 * file as it was before the request: its source and permissions must not stand in for the
 * request's, and a decision must not be taken on them.
 */
export function resolveApprovalDetail(
  query: {
    readonly data: HoustonWorkflowApprovalDetail | null;
    readonly error: string | null;
    readonly isPending: boolean;
  },
  name: string,
  expectedHash: string | null,
): ApprovalDetailView {
  if (query.error !== null) {
    return { kind: "failed", message: `Could not read ${name}: ${query.error}` };
  }
  if (query.data === null) return { kind: "loading" };
  const shown = query.data.approval.hash;
  if (expectedHash === null || shown === expectedHash) return { kind: "ready", detail: query.data };
  if (query.isPending) return { kind: "loading" };
  return {
    kind: "changed",
    message: `${name} is ${shortHash(shown)} now, not the ${shortHash(expectedHash)} this request covers. Ask the agent to request the approval again.`,
  };
}
