import { describe, expect, it } from "vite-plus/test";

import { pullRequestCheckDuration, pullRequestNextStep } from "./pullRequestNextStep.logic";

const open = {
  state: "open",
  isDraft: false,
  conflicting: false,
  checksStale: false,
  approvalsRequired: 0,
  checks: [],
  changesRequested: false,
  queued: false,
  primaryAction: null,
} satisfies Parameters<typeof pullRequestNextStep>[0];

describe("where the pull request stands", () => {
  it.each([
    ["merged", { state: "merged", conflicting: true }],
    ["closed", { state: "closed" }],
    ["conflicts", { conflicting: true, checks: [{ status: "failure" }] }],
    ["stale-checks", { checksStale: true }],
    ["approval-needed", { approvalsRequired: 1 }],
    ["failing", { checks: [{ status: "cancelled" }], changesRequested: true }],
    ["changes-requested", { changesRequested: true, isDraft: true }],
    ["draft", { isDraft: true }],
    ["queued", { queued: true }],
    ["running", { checks: [{ status: "pending" }], primaryAction: "merge" }],
    ["ready", { primaryAction: "merge" }],
    ["open", {}],
  ] as const)("says %s", (kind, change) => {
    expect(pullRequestNextStep({ ...open, ...change })).toBe(kind);
  });
});

describe("how long a check ran", () => {
  const took = (completedAt: string) =>
    pullRequestCheckDuration({ startedAt: "2026-09-01T00:00:00Z", completedAt });

  it("reads seconds, minutes and hours", () => {
    expect(took("2026-09-01T00:00:45Z")).toBe("45s");
    expect(took("2026-09-01T00:02:05Z")).toBe("2m 5s");
    expect(took("2026-09-01T01:03:00Z")).toBe("1h 3m");
  });

  it("says nothing without both ends in order", () => {
    expect(pullRequestCheckDuration({ startedAt: "2026-09-01T00:00:00Z" })).toBeNull();
    expect(took("2026-08-31T00:00:00Z")).toBeNull();
  });
});
