import type {
  FailoverSettings,
  ModelSelection,
  ProviderInstanceId,
  ThreadFailover,
  ThreadFailoverOverride,
} from "@houston-app/contracts";
import {
  DEFAULT_FAILOVER_HANDOVER_PERCENT,
  DEFAULT_FAILOVER_RETURN_AFTER_RESET,
  knownThreadFailoverOverride,
} from "@houston-app/contracts";

/** One provider instance as the policy can use it; the caller resolves enablement. */
export interface FailoverInstance {
  readonly instanceId: ProviderInstanceId;
  readonly enabled: boolean;
  /** A V2 orchestration adapter is registered for it. */
  readonly orchestrationCapable: boolean;
}

/**
 * Why a pair cannot fail over. The message names instances only: an agent-facing refusal
 * enters the agent's context, which is sent to the hosted provider.
 */
export type FailoverRefusal =
  | { readonly code: "failover_disabled"; readonly message: string }
  | { readonly code: "same_instance"; readonly message: string }
  | { readonly code: "unknown_instance"; readonly message: string }
  | { readonly code: "turned_off"; readonly message: string }
  | { readonly code: "no_orchestration_adapter"; readonly message: string }
  | { readonly code: "same_account"; readonly message: string };

/** The policy a thread runs under: off, no fallback, one fallback, or a refused pair. */
export type FailoverPolicyResolution =
  | { readonly kind: "disabled" }
  | { readonly kind: "none" }
  | {
      readonly kind: "fallback";
      readonly target: ModelSelection;
      readonly source: "thread" | "provider";
    }
  | { readonly kind: "refused"; readonly refusal: FailoverRefusal };

/**
 * Reads a provider instance's account id for the duplicate guard. A1's identity service
 * fills it in; tests pass a stub, and an unreadable id is null (the pair is checked later).
 */
export type FailoverAccountReader = (instanceId: ProviderInstanceId) => string | null;

/** The provider entry's fallback, or null. Off and absent blocks mean none. */
export function providerFailoverFallback(
  settings: FailoverSettings | undefined,
  instanceId: ProviderInstanceId,
): ModelSelection | null {
  if (settings === undefined || !settings.enabled) return null;
  return settings.providers[instanceId]?.fallback ?? null;
}

export function failoverHandoverPercent(
  settings: FailoverSettings | undefined,
  instanceId: ProviderInstanceId,
): number {
  const stored = settings?.providers[instanceId]?.handoverAtPercent;
  return stored !== undefined && stored >= 1 && stored <= 99
    ? stored
    : DEFAULT_FAILOVER_HANDOVER_PERCENT;
}

export function failoverReturnsAfterReset(
  settings: FailoverSettings | undefined,
  instanceId: ProviderInstanceId,
): boolean {
  return settings?.providers[instanceId]?.returnAfterReset ?? DEFAULT_FAILOVER_RETURN_AFTER_RESET;
}

/** Whether a target can be a fallback for `primaryInstanceId`, or why it cannot. */
export function checkFailoverTarget(input: {
  readonly primaryInstanceId: ProviderInstanceId;
  readonly target: ModelSelection;
  readonly instances: ReadonlyArray<FailoverInstance>;
  readonly readAccountId?: FailoverAccountReader;
}): FailoverRefusal | null {
  const { primaryInstanceId, target, instances } = input;
  if (target.instanceId === primaryInstanceId) {
    return {
      code: "same_instance",
      message: `Fallback instance ${target.instanceId} is the same as the primary instance ${primaryInstanceId}. Choose another instance.`,
    };
  }
  const instance = instances.find((candidate) => candidate.instanceId === target.instanceId);
  if (instance === undefined) {
    return {
      code: "unknown_instance",
      message: `Fallback instance ${target.instanceId} is not registered in this environment.`,
    };
  }
  if (!instance.enabled) {
    return {
      code: "turned_off",
      message: `Fallback instance ${target.instanceId} is turned off. Turn it on or choose another instance.`,
    };
  }
  if (!instance.orchestrationCapable) {
    return {
      code: "no_orchestration_adapter",
      message: `Fallback instance ${target.instanceId} has no orchestration adapter and cannot run a continued thread.`,
    };
  }
  const readAccountId = input.readAccountId;
  if (readAccountId !== undefined) {
    const primaryAccount = readAccountId(primaryInstanceId);
    const targetAccount = readAccountId(target.instanceId);
    if (primaryAccount !== null && targetAccount !== null && primaryAccount === targetAccount) {
      return {
        code: "same_account",
        message: `Fallback instance ${target.instanceId} is signed in to the same account as the primary instance ${primaryInstanceId}. Choose another instance.`,
      };
    }
  }
  return null;
}

/**
 * Pure policy resolution: the thread override (inherit, target, none) over the provider
 * instance's default over none. No I/O; every input is passed in.
 */
export function resolveFailoverPolicy(input: {
  readonly settings: FailoverSettings | undefined;
  readonly override: ThreadFailoverOverride | undefined;
  readonly primaryInstanceId: ProviderInstanceId;
  readonly instances: ReadonlyArray<FailoverInstance>;
  readonly readAccountId?: FailoverAccountReader;
}): FailoverPolicyResolution {
  const settings = input.settings;
  if (settings === undefined || !settings.enabled) return { kind: "disabled" };
  const override = knownThreadFailoverOverride(input.override);
  if (override.kind === "none") return { kind: "none" };
  const target =
    override.kind === "target"
      ? override.target
      : (settings.providers[input.primaryInstanceId]?.fallback ?? null);
  if (target === null) return { kind: "none" };
  const refusal = checkFailoverTarget({
    primaryInstanceId: input.primaryInstanceId,
    target,
    instances: input.instances,
    ...(input.readAccountId === undefined ? {} : { readAccountId: input.readAccountId }),
  });
  return refusal === null
    ? { kind: "fallback", target, source: override.kind === "target" ? "thread" : "provider" }
    : { kind: "refused", refusal };
}

/**
 * The policy record a delegated child starts with: a snapshot of its parent's effective
 * policy at creation. A disabled policy leaves the child without a record.
 */
export type InheritedThreadFailover = Omit<ThreadFailover, "override"> & {
  readonly override:
    | { readonly kind: "inherit" }
    | { readonly kind: "target"; readonly target: ModelSelection }
    | { readonly kind: "none" };
};

export function inheritedThreadFailover(input: {
  readonly parent: FailoverPolicyResolution;
  readonly at: string;
}): InheritedThreadFailover | undefined {
  switch (input.parent.kind) {
    case "disabled":
      return undefined;
    case "fallback":
      return {
        override: { kind: "target", target: input.parent.target },
        overrideSetAt: input.at,
        active: null,
        pending: null,
        declined: null,
        returnRequested: false,
      };
    case "none":
      return {
        override: { kind: "none" },
        overrideSetAt: input.at,
        active: null,
        pending: null,
        declined: null,
        returnRequested: false,
      };
    case "refused":
      return {
        override: { kind: "inherit" },
        overrideSetAt: input.at,
        active: null,
        pending: null,
        declined: null,
        returnRequested: false,
      };
  }
}
