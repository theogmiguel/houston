import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  CommandId,
  ContextHandoffId,
  ForwardCompatibleOptional,
  ForwardCompatibleUnion,
  IsoDateTime,
  RunId,
} from "../baseSchemas.ts";
import { ModelSelection } from "../modelSelection.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

/** The handover points the settings offer; 90 leaves room for a handoff note before the window fills. */
export const FAILOVER_HANDOVER_PERCENTS = [80, 85, 90, 95] as const;
export const DEFAULT_FAILOVER_HANDOVER_PERCENT = 90;
export const DEFAULT_FAILOVER_RETURN_AFTER_RESET = true;

/**
 * A stored percent outside 1-99 (a hand edit) reads as 90 rather than failing the whole settings
 * decode; the settings UI only offers {@link FAILOVER_HANDOVER_PERCENTS}.
 */
export const FailoverHandoverPercent = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 })),
    SchemaTransformation.transform<number, unknown>({
      decode: (value) =>
        typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 99
          ? Math.round(value)
          : DEFAULT_FAILOVER_HANDOVER_PERCENT,
      encode: (value) => value,
    }),
  ),
  Schema.withDecodingDefault(Effect.succeed(DEFAULT_FAILOVER_HANDOVER_PERCENT)),
);
export type FailoverHandoverPercent = typeof FailoverHandoverPercent.Type;

/** One provider instance's fallback policy; `setAt` is the last save of this entry. */
export const ProviderFailoverSettings = Schema.Struct({
  fallback: Schema.NullOr(ModelSelection).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  handoverAtPercent: FailoverHandoverPercent,
  returnAfterReset: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_FAILOVER_RETURN_AFTER_RESET)),
  ),
  setAt: IsoDateTime.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type ProviderFailoverSettings = typeof ProviderFailoverSettings.Type;

/**
 * The failover settings block. Declared optional with no block-level default: a payload from a
 * server without the feature has no block at all, which clients read as "no failover surface".
 * Inside the block, `enabled` is false by default (the feature is off until turned on).
 */
export const FailoverSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  providers: Schema.Record(ProviderInstanceId, ProviderFailoverSettings).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
});
export type FailoverSettings = typeof FailoverSettings.Type;

export const ProviderFailoverSettingsPatch = Schema.Struct({
  fallback: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  handoverAtPercent: Schema.optionalKey(Schema.Number),
  returnAfterReset: Schema.optionalKey(Schema.Boolean),
});
export type ProviderFailoverSettingsPatch = typeof ProviderFailoverSettingsPatch.Type;

/** A settings save: fields merge per provider entry, and the server stamps `setAt`. */
export const FailoverSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  providers: Schema.optionalKey(Schema.Record(ProviderInstanceId, ProviderFailoverSettingsPatch)),
});
export type FailoverSettingsPatch = typeof FailoverSettingsPatch.Type;

const ThreadFailoverOverrideMembers = [
  Schema.Struct({ kind: Schema.Literal("inherit") }),
  Schema.Struct({ kind: Schema.Literal("target"), target: ModelSelection }),
  Schema.Struct({ kind: Schema.Literal("none") }),
] as const;

/** A thread's own answer: follow its provider's settings, name a target, or have none. */
export const ThreadFailoverOverride = ForwardCompatibleUnion(ThreadFailoverOverrideMembers, "kind");
export type ThreadFailoverOverride = typeof ThreadFailoverOverride.Type;
export const isKnownThreadFailoverOverride = (
  override: ThreadFailoverOverride,
): override is (typeof ThreadFailoverOverrideMembers)[number]["Type"] =>
  typeof override === "object" &&
  override !== null &&
  ["inherit", "target", "none"].includes((override as { readonly kind?: unknown }).kind as string);

/** The override a reader acts on: an unknown kind from a later version follows the provider. */
export const knownThreadFailoverOverride = (
  override: ThreadFailoverOverride | undefined,
): (typeof ThreadFailoverOverrideMembers)[number]["Type"] =>
  override !== undefined && isKnownThreadFailoverOverride(override)
    ? override
    : { kind: "inherit" };

/** The active switch: the thread runs on the fallback until it returns. */
export const ThreadFailoverActive = Schema.Struct({
  primary: ModelSelection,
  fallback: ModelSelection,
  reason: Schema.String,
  switchedFromRunId: Schema.NullOr(RunId),
  switchedAt: IsoDateTime,
  requestId: CommandId,
  contextHandoffId: Schema.NullOr(ContextHandoffId),
});
export type ThreadFailoverActive = typeof ThreadFailoverActive.Type;

/** A decided switch that has not committed yet; `requestId` keeps its dispatch idempotent. */
export const ThreadFailoverPending = Schema.Union([
  Schema.Struct({
    reason: Schema.Literal("threshold"),
    requestId: CommandId,
    windowId: Schema.String,
    usedPercent: Schema.Number,
    requestedAt: IsoDateTime,
  }),
  Schema.Struct({
    reason: Schema.Literals(["usage_limit", "sign_in_expired"]),
    requestId: CommandId,
    failedRunId: Schema.NullOr(RunId),
    requestedAt: IsoDateTime,
  }),
]);
export type ThreadFailoverPending = typeof ThreadFailoverPending.Type;

/** A failed run no switch may act on again until a newer run or a policy change. */
export const ThreadFailoverDeclined = Schema.Struct({
  failedRunId: RunId,
  why: Schema.Literals(["stopped", "refused", "rolled_back"]),
  at: IsoDateTime,
});
export type ThreadFailoverDeclined = typeof ThreadFailoverDeclined.Type;

/**
 * The thread's failover record. Kept on the thread payload so the event log stays the single
 * source every client reads; absent on threads written before the feature.
 */
export const ThreadFailover = Schema.Struct({
  override: ThreadFailoverOverride.pipe(
    Schema.withDecodingDefault(Effect.succeed({ kind: "inherit" } as const)),
  ),
  overrideSetAt: IsoDateTime.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  active: Schema.NullOr(ThreadFailoverActive).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  pending: Schema.NullOr(ThreadFailoverPending).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  declined: Schema.NullOr(ThreadFailoverDeclined).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  returnRequested: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type ThreadFailover = typeof ThreadFailover.Type;

/** The thread field is forward-compatible: an unknown shape decodes away, never breaking the thread. */
export const ThreadFailoverField = ForwardCompatibleOptional(ThreadFailover);

/** A stable key for a target in Selects and menus. */
export const failoverTargetKey = (target: ModelSelection): string =>
  `${target.instanceId}\u0000${target.model}`;
