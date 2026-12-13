import { describe, expect, it } from "vite-plus/test";

import type { ThreadWaitReason } from "@houston-app/shared/threadWaiting";
import { formatThreadWaitSentence, formatWaitAge } from "./waitingSentence";

const NOW = Date.parse("2026-07-28T15:00:00.000Z");
// Built from local wall-clock time, as the app formats it (the runner's zone is not UTC).
const atLocal = (hours: number, minutes: number, dayOffset = 0) => {
  const date = new Date(NOW);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
};
const RESET = atLocal(16, 10);
const PAST_RESET = atLocal(16, 10, -1);
const SINCE = "2026-07-28T10:00:00.000Z";

const sentence = (
  reason: ThreadWaitReason,
  input: { instanceLabel?: string; timestampFormat?: "24-hour" | "12-hour" } = {},
) =>
  formatThreadWaitSentence(reason, {
    timestampFormat: input.timestampFormat ?? "24-hour",
    nowMs: NOW,
    ...(input.instanceLabel === undefined ? {} : { instanceLabel: input.instanceLabel }),
  });

describe("formatThreadWaitSentence", () => {
  it.each<[string, ThreadWaitReason, string, { instanceLabel?: string }?]>([
    ["question", { kind: "question", since: SINCE }, "Question for you · 5h"],
    ["approval", { kind: "approval", since: SINCE }, "Approval for you · 5h"],
    ["sign-in", { kind: "sign_in" }, "Waiting for sign-in"],
    ["stopping", { kind: "stopping" }, "Stopping"],
    [
      "armed limit",
      { kind: "usage_limit", resetAt: RESET, providerInstanceId: "codex" as never },
      "Held · limit resets 16:10",
    ],
    [
      "armed limit with an instance",
      { kind: "usage_limit", resetAt: RESET, providerInstanceId: "codex" as never },
      "Held · Codex limit resets 16:10",
      { instanceLabel: "Codex" },
    ],
    [
      "armed limit without a reset",
      { kind: "usage_limit", resetAt: null },
      "Held · limit reset not reported",
    ],
    [
      "armed limit whose reset passed",
      { kind: "usage_limit", resetAt: PAST_RESET },
      "Held · limit reset passed",
    ],
    ["limited", { kind: "usage_limited", resetAt: RESET }, "Limited · resets 16:10"],
    [
      "limited without a reset",
      { kind: "usage_limited", resetAt: null },
      "Limited · reset not reported",
    ],
    [
      "limited whose reset passed",
      { kind: "usage_limited", resetAt: PAST_RESET },
      "Limited · reset passed",
    ],
    ["one subagent", { kind: "subagents", count: 1 }, "Waiting on 1 subagent"],
    ["two subagents", { kind: "subagents", count: 2 }, "Waiting on 2 subagents"],
    ["another thread", { kind: "other_thread" }, "Waiting on another thread"],
    ["memory hold", { kind: "queued", holdKind: "load" }, "Queued · memory"],
    ["compaction hold", { kind: "queued", holdKind: "context_compaction" }, "Queued · compacting"],
    ["workspace hold", { kind: "queued", holdKind: "workspace_preparation" }, "Queued · workspace"],
    [
      "disabled instance",
      { kind: "queued", holdKind: "disabled_instance" },
      "Held · provider turned off",
    ],
    ["after a stop", { kind: "queued", holdKind: "stopped_thread" }, "Queued · after stop"],
    [
      "limit start hold",
      { kind: "queued", holdKind: "usage_limit", resetAt: RESET },
      "Queued · limit resets 16:10",
    ],
    [
      "limit start hold whose reset passed",
      { kind: "queued", holdKind: "usage_limit", resetAt: PAST_RESET },
      "Queued · limit reset passed",
    ],
    [
      "limit start hold without a reset",
      { kind: "queued", holdKind: "usage_limit", resetAt: null },
      "Queued · limit",
    ],
    ["generic hold", { kind: "queued" }, "Queued"],
    ["background work", { kind: "background", count: 1 }, "Waiting on background work"],
  ])("writes the %s sentence", (_name, reason, expected, input) => {
    expect(sentence(reason, input)).toBe(expected);
  });

  it("names the background work when the bar has a title", () => {
    expect(
      formatThreadWaitSentence(
        { kind: "background", count: 2 },
        { timestampFormat: "24-hour", nowMs: NOW, backgroundTitle: "Waiting on 2 subagents" },
      ),
    ).toBe("Waiting on 2 subagents");
  });

  it("follows the 12-hour timestamp setting", () => {
    expect(
      sentence({ kind: "usage_limited", resetAt: RESET }, { timestampFormat: "12-hour" }),
    ).toBe("Limited · resets 4:10 PM");
  });

  it("routes every sentence through the active translator", () => {
    const t = (source: string) => `pt:${source}`;
    expect(
      formatThreadWaitSentence(
        { kind: "subagents", count: 2 },
        { timestampFormat: "24-hour", nowMs: NOW, translate: t },
      ),
    ).toBe("pt:Waiting on {count} subagents");
    expect(
      formatThreadWaitSentence(
        { kind: "usage_limited", resetAt: RESET },
        { timestampFormat: "24-hour", nowMs: NOW, translate: t },
      ),
    ).toBe("pt:Limited · resets {time}");
  });

  it("keeps a sentence with an unreadable age", () => {
    expect(sentence({ kind: "question", since: "not a date" })).toBe("Question for you");
  });
});

describe("formatWaitAge", () => {
  it.each([
    ["just now", 30_000, "just now"],
    ["minutes", 42 * 60_000, "42 min"],
    ["hours", (2 * 60 + 5) * 60_000, "2h 5m"],
    ["whole hours", 2 * 3_600_000, "2h"],
    ["days", 3 * 86_400_000, "3d"],
  ])("writes %s", (_name, elapsed, expected) => {
    expect(formatWaitAge(new Date(NOW - elapsed).toISOString(), NOW)).toBe(expected);
  });

  it("is null for an unreadable time", () => {
    expect(formatWaitAge("not a date", NOW)).toBeNull();
  });
});
