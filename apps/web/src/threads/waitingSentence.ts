import type { TimestampFormat } from "@houston-app/contracts/settings";
import type { ThreadWaitReason } from "@houston-app/shared/threadWaiting";

import type { Translate } from "~/i18n/useT";
import { formatUpcomingTimestamp } from "~/timestampFormat";

export interface ThreadWaitSentenceInput {
  readonly timestampFormat: TimestampFormat;
  /** The provider instance's display name, for a held limit. */
  readonly instanceLabel?: string | null;
  /** The background bar's title, for remaining background work. */
  readonly backgroundTitle?: string | null;
  /** Current time, so an age follows the parent render tick. */
  readonly nowMs?: number;
  /** The active locale's translator; English source text when absent. */
  readonly translate?: Translate;
}

const PLACEHOLDER = /\{(\w+)\}/g;

const english: Translate = (source, params) => {
  if (params === undefined) return source;
  return source.replace(PLACEHOLDER, (placeholder, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
};

/** A wait's age, in the capture's minutes form: "42 min", "2h 5m", "3d". */
export function formatWaitAge(since: string, nowMs: number, t: Translate = english): string | null {
  const started = Date.parse(since);
  if (Number.isNaN(started)) return null;
  const minutes = Math.floor(Math.max(0, nowMs - started) / 60_000);
  if (minutes < 1) return t("just now");
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  return `${Math.floor(hours / 24)}d`;
}

function withAge(sentence: string, since: string | undefined, nowMs: number, t: Translate): string {
  if (since === undefined) return sentence;
  const age = formatWaitAge(since, nowMs, t);
  return age === null ? sentence : `${sentence} · ${age}`;
}

/** A reported reset that already passed is not promised as a future time. */
function resetPassed(resetAt: string | null, nowMs: number): boolean {
  if (resetAt === null) return false;
  const at = Date.parse(resetAt);
  return Number.isFinite(at) && at <= nowMs;
}

/**
 * The one line a waiting reason reads as, in the client's timestamp setting.
 * A reason with no readable time still names what it waits on.
 */
export function formatThreadWaitSentence(
  reason: ThreadWaitReason,
  input: ThreadWaitSentenceInput,
): string {
  const t = input.translate ?? english;
  const nowMs = input.nowMs ?? Date.now();
  const resetAt = reason.resetAt ?? null;
  const passed = resetPassed(resetAt, nowMs);
  const reset =
    resetAt === null || passed
      ? ""
      : formatUpcomingTimestamp(resetAt, input.timestampFormat, nowMs);
  const instance = typeof input.instanceLabel === "string" ? input.instanceLabel.trim() : "";
  switch (reason.kind) {
    case "question":
      return withAge(t("Question for you"), reason.since, nowMs, t);
    case "approval":
      return withAge(t("Approval for you"), reason.since, nowMs, t);
    case "sign_in":
      return t("Waiting for sign-in");
    case "stopping":
      return t("Stopping");
    case "usage_limit": {
      const named = instance.length === 0 ? t("limit") : t("{name} limit", { name: instance });
      if (passed) return t("Held · {name} reset passed", { name: named });
      return reset.length === 0
        ? t("Held · {name} reset not reported", { name: named })
        : t("Held · {name} resets {time}", { name: named, time: reset });
    }
    case "usage_limited":
      if (passed) return t("Limited · reset passed");
      return reset.length === 0
        ? t("Limited · reset not reported")
        : t("Limited · resets {time}", { time: reset });
    case "subagents":
      return t(
        reason.count === 1 ? "Waiting on {count} subagent" : "Waiting on {count} subagents",
        { count: reason.count ?? 0 },
      );
    case "other_thread":
      return t("Waiting on another thread");
    case "queued":
      switch (reason.holdKind) {
        case "load":
          return t("Queued · memory");
        case "context_compaction":
          return t("Queued · compacting");
        case "workspace_preparation":
          return t("Queued · workspace");
        case "disabled_instance":
          return t("Held · provider turned off");
        case "stopped_thread":
          return t("Queued · after stop");
        case "usage_limit":
          if (passed) return t("Queued · limit reset passed");
          return reset.length === 0
            ? t("Queued · limit")
            : t("Queued · limit resets {time}", { time: reset });
        default:
          return t("Queued");
      }
    case "background":
      return input.backgroundTitle?.trim() || t("Waiting on background work");
  }
}
