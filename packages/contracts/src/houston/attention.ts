// What waits on the user across threads: one list the server derives, and the per-item snooze and
// dismiss state it keeps. Questions and approvals are answered in their thread, so only a failure
// can be dismissed.
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt } from "../baseSchemas.ts";
import { ProviderRequestKind } from "../providerPolicy.ts";

export const HOUSTON_ATTENTION_LIMITS = {
  /**
   * Bounds one snapshot's size on the wire. A person acts on a few dozen items at most, and the
   * measured install had 37 questions waiting over three weeks; a snapshot past this says how many
   * more there are.
   */
  items: 200,
  /** A question's prompt is a preview; the thread holds the whole text. */
  questionTextChars: 500,
  /**
   * The longest a snooze can run. It covers a holiday, and an item snoozed past it would be
   * forgotten rather than postponed.
   */
  snoozeDays: 14,
} as const;

export const HoustonAttentionKind = Schema.Literals(["question", "approval", "failure"]);
export type HoustonAttentionKind = typeof HoustonAttentionKind.Type;

/** The kinds a user can remove without acting on the thread. */
export const HOUSTON_ATTENTION_DISMISSABLE_KINDS: ReadonlyArray<HoustonAttentionKind> = ["failure"];

/** A sub-agent's thread points at the thread the user started and says whether that one works. */
export const HoustonAttentionSubagent = Schema.Struct({
  rootThreadId: Schema.String,
  coordinatorRunning: Schema.Boolean,
});
export type HoustonAttentionSubagent = typeof HoustonAttentionSubagent.Type;

const ItemBase = {
  /** Names the item for snooze and dismiss; it changes when the item is a new one. */
  key: Schema.String,
  threadId: Schema.String,
  threadTitle: Schema.String,
  /** When the item began to wait: the request's creation or the failed run's end. */
  since: IsoDateTime,
  subagent: Schema.NullOr(HoustonAttentionSubagent),
};

export const HoustonAttentionItem = Schema.Union([
  Schema.Struct({
    ...ItemBase,
    kind: Schema.Literal("question"),
    requestId: Schema.String,
    /** The first question's text, cut to the limit; null when the thread holds no card for it. */
    text: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    ...ItemBase,
    kind: Schema.Literal("approval"),
    requestId: Schema.String,
    requestKind: ProviderRequestKind,
  }),
  Schema.Struct({
    ...ItemBase,
    kind: Schema.Literal("failure"),
    runId: Schema.String,
  }),
]);
export type HoustonAttentionItem = typeof HoustonAttentionItem.Type;

/** Oldest first. `total` counts every item; `truncated` is true when `items` holds fewer. */
export const HoustonAttentionSnapshot = Schema.Struct({
  items: Schema.Array(HoustonAttentionItem),
  total: NonNegativeInt,
  limit: PositiveInt,
  truncated: Schema.Boolean,
});
export type HoustonAttentionSnapshot = typeof HoustonAttentionSnapshot.Type;

export const HoustonAttentionErrorKind = Schema.Literals([
  "not_found",
  "not_dismissable",
  "invalid_snooze",
  "unavailable",
]);
export type HoustonAttentionErrorKind = typeof HoustonAttentionErrorKind.Type;

export class HoustonAttentionError extends Schema.TaggedError<HoustonAttentionError>()(
  "HoustonAttentionError",
  {
    kind: HoustonAttentionErrorKind,
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export const HoustonAttentionSubscribeInput = Schema.Struct({});
export type HoustonAttentionSubscribeInput = typeof HoustonAttentionSubscribeInput.Type;

export const HoustonAttentionSnoozeInput = Schema.Struct({
  key: Schema.String,
  until: IsoDateTime,
});
export type HoustonAttentionSnoozeInput = typeof HoustonAttentionSnoozeInput.Type;

export const HoustonAttentionDismissInput = Schema.Struct({ key: Schema.String });
export type HoustonAttentionDismissInput = typeof HoustonAttentionDismissInput.Type;

export const HoustonAttentionActResult = Schema.Struct({});
export type HoustonAttentionActResult = typeof HoustonAttentionActResult.Type;
