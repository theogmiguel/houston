// Issues and pull requests as a workflow file sees them: triggers, calls for inside a step, and a
// wait on a pull request for the body.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import {
  ISSUE_UNTIL,
  IssueStanding,
  type IssueUntil,
  type IssueWatch,
} from "../houston/workflows/issueWatch.ts";
import { withUntrusted } from "../houston/workflows/untrusted.ts";
import { checkOptions } from "./options.ts";
import { issuesOpened, pullRequestsOpened } from "./triggers.ts";
import type { InRun } from "./workflow.ts";
import { waitAs } from "./workflow.ts";
import {
  type IssueAddress,
  type PullRequestAddress,
  PullRequestStanding,
  type PullRequestUntil,
  type PullRequestWatch,
  WorkflowForge,
} from "./WorkflowForge.ts";

const PULL_REQUEST_UNTIL: ReadonlyArray<PullRequestUntil> = [
  "checks",
  "merged",
  "closed",
  "approved",
  "changes-requested",
  "commented",
];

// What comes back carries words strangers wrote, so each prose field is `Untrusted`: a brief,
// a question or a title built from it names whose words they are.
const forge = <A, E>(
  what: "issue" | "pull request",
  use: (forge: WorkflowForge["Service"]) => Effect.Effect<A, E>,
) => Effect.map(Effect.flatMap(WorkflowForge, use), (result) => withUntrusted(what, result));

/**
 * The project's issues, in whichever tracker it uses. `opened` is a trigger; the rest are for
 * inside `step` or `onEnd`. An issue is named by what a trigger or `list` gave, or by
 * `{ project, url }`.
 */
export const issues = {
  opened: issuesOpened,
  list: (query: Parameters<WorkflowForge["Service"]["issues"]["list"]>[0]) => {
    checkOptions("issues.list", query, [
      "project",
      "state",
      "labels",
      "query",
      "assignee",
      "sort",
      "limit",
    ]);
    return forge("issue", (all) => all.issues.list(query));
  },
  read: (issue: IssueAddress) => forge("issue", (all) => all.issues.read(issue)),
  comment: (issue: IssueAddress, body: string) =>
    forge("issue", (all) => all.issues.comment(issue, body)),
  /** Move the issue to one of its `states`, as `read` lists them. */
  setState: (issue: IssueAddress, state: string) =>
    forge("issue", (all) => all.issues.setState(issue, state)),
  create: (input: Parameters<WorkflowForge["Service"]["issues"]["create"]>[0]) => {
    checkOptions("issues.create", input, ["project", "title", "body", "labels", "assignees"]);
    return forge("issue", (all) => all.issues.create(input));
  },
  /**
   * Wait in the body until the issue gets somewhere: `closed` until it is closed (at once if it
   * already is), `labeled` until it carries `label`, `reopened` until it is reopened after the
   * wait began. Gives where it stands, or nothing after `timeout`. The tracker is asked about
   * once a minute.
   */
  wait: (
    name: string,
    issue: IssueAddress,
    options: {
      readonly until: IssueUntil;
      readonly label?: string;
      readonly timeout?: Duration.Input;
    },
  ): Effect.Effect<Option.Option<IssueStanding>, never, InRun> => {
    checkOptions(`issues.wait("${name}")`, options, ["until", "label", "timeout"]);
    if (!ISSUE_UNTIL.includes(options.until)) {
      throw new Error(
        `issues.wait("${name}") cannot wait until ${String(options.until)}: until is one of ${ISSUE_UNTIL.join(", ")}.`,
      );
    }
    if (options.until === "labeled" && (options.label ?? "") === "") {
      throw new Error(
        `issues.wait("${name}") waits until labeled, so it needs the label to wait for, as in { until: "labeled", label: "ready" }.`,
      );
    }
    if (options.until !== "labeled" && options.label !== undefined) {
      throw new Error(
        `issues.wait("${name}") was given label ${String(options.label)} but waits until ${options.until}: label goes with until "labeled".`,
      );
    }
    return Effect.orDie(
      waitAs("wait", name, {
        returns: IssueStanding,
        timeout: options.timeout,
        watch: {
          kind: "issue",
          until: options.until,
          ...(options.label === undefined ? {} : { label: options.label }),
          issue:
            "url" in issue && "project" in issue
              ? { project: issue.project, url: issue.url }
              : {
                  projectId: issue.projectId,
                  tracker: issue.tracker,
                  host: issue.host,
                  scope: issue.scope,
                  key: issue.key,
                },
        } satisfies IssueWatch,
      }),
    );
  },
};

/**
 * The project's pull requests on its git host. `opened` is a trigger; the rest are for inside
 * `step` or `onEnd`. A pull request is named by what a trigger or `list` gave, or by
 * `{ project, url }`.
 */
export const pullRequests = {
  opened: pullRequestsOpened,
  list: (query: Parameters<WorkflowForge["Service"]["pullRequests"]["list"]>[0]) => {
    checkOptions("pullRequests.list", query, ["project", "state", "query", "limit"]);
    return forge("pull request", (all) => all.pullRequests.list(query));
  },
  read: (pullRequest: PullRequestAddress) =>
    forge("pull request", (all) => all.pullRequests.read(pullRequest)),
  comment: (pullRequest: PullRequestAddress, body: string) =>
    forge("pull request", (all) => all.pullRequests.comment(pullRequest, body)),
  /** `merge`, `close`, `ready`, `update-branch` and the host's other actions on a pull request. */
  act: (
    pullRequest: PullRequestAddress,
    action: Parameters<WorkflowForge["Service"]["pullRequests"]["act"]>[1],
    options?: Parameters<WorkflowForge["Service"]["pullRequests"]["act"]>[2],
  ) => {
    checkOptions("pullRequests.act", options, ["mergeMethod"]);
    return forge("pull request", (all) => all.pullRequests.act(pullRequest, action, options));
  },
  /**
   * Wait in the body until the pull request gets somewhere: `checks` until none is still running
   * (a required check not yet reported is not listed, so `passing` can come early), `merged` or
   * `closed` until it is no longer open, `approved` or `changes-requested` until the reviews add
   * up to that, `commented` until someone comments after the wait began. Any ends once it is
   * merged or closed. Gives where it stands, or nothing after `timeout`. The host is asked about
   * once a minute.
   */
  wait: (
    name: string,
    pullRequest: PullRequestAddress,
    options: { readonly until: PullRequestUntil; readonly timeout?: Duration.Input },
  ): Effect.Effect<Option.Option<PullRequestStanding>, never, InRun> => {
    checkOptions(`pullRequests.wait("${name}")`, options, ["until", "timeout"]);
    if (!PULL_REQUEST_UNTIL.includes(options.until)) {
      throw new Error(
        `pullRequests.wait("${name}") cannot wait until ${String(options.until)}: until is one of ${PULL_REQUEST_UNTIL.join(", ")}.`,
      );
    }
    return Effect.orDie(
      waitAs("wait", name, {
        returns: PullRequestStanding,
        timeout: options.timeout,
        watch: {
          kind: "pullRequest",
          until: options.until,
          // Only the address: a listing's row carries far more than a wait needs to keep.
          pullRequest:
            "url" in pullRequest && "project" in pullRequest
              ? { project: pullRequest.project, url: pullRequest.url }
              : {
                  projectId: pullRequest.projectId,
                  host: pullRequest.host,
                  repository: pullRequest.repository,
                  number: pullRequest.number,
                },
        } satisfies PullRequestWatch,
      }),
    );
  },
};
