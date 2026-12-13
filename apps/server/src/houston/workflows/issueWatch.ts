// A wait on an issue: what it keeps for the engine to look at, and when it has got where it wanted.
import * as Schema from "effect/Schema";

import type { IssueAddress, IssueDetail } from "../../workflows/WorkflowForge.ts";

export const ISSUE_UNTIL = ["closed", "reopened", "labeled"] as const;
export type IssueUntil = (typeof ISSUE_UNTIL)[number];

/** What a wait on an issue keeps for the engine to look at. */
export interface IssueWatch {
  readonly kind: "issue";
  readonly until: IssueUntil;
  /** The label `labeled` waits for. */
  readonly label?: string;
  readonly issue: IssueAddress;
}

/** Where an issue stands, as a wait on it gives it. */
export const IssueStanding = Schema.Struct({
  state: Schema.Literals(["open", "closed"]),
  labels: Schema.Array(Schema.String),
  url: Schema.String,
});
export type IssueStanding = typeof IssueStanding.Type;

export const issueStandingOf = (
  detail: Pick<IssueDetail, "state" | "labels" | "url">,
): IssueStanding => ({
  state: detail.state.category,
  labels: detail.labels.map((label) => label.name),
  url: detail.url,
});

/**
 * Whether the issue has got where the wait wanted it. `reopened` is an event after the wait
 * opened, so an issue that was already open does not count; `closed` and `labeled` are where the
 * issue stands now, so an issue that already is does.
 */
export const issueReached = (
  watch: Pick<IssueWatch, "until" | "label">,
  detail: Pick<IssueDetail, "state" | "labels" | "events">,
  openedAtMs: number,
): boolean => {
  switch (watch.until) {
    case "closed":
      return detail.state.category === "closed";
    case "labeled":
      return detail.labels.some((label) => label.name === watch.label);
    case "reopened":
      return (
        detail.state.category === "open" &&
        detail.events.some(
          (event) => event.kind === "reopened" && Date.parse(event.createdAt) >= openedAtMs,
        )
      );
  }
};
