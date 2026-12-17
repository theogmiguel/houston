import { ProviderInstanceId, type ModelSelection } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  failoverHandoverPercent,
  failoverReturnsAfterReset,
  inheritedThreadFailover,
  resolveFailoverPolicy,
  type FailoverInstance,
} from "./HoustonFailoverPolicy.ts";

const PRIMARY = ProviderInstanceId.make("claude-a");
const FALLBACK = ProviderInstanceId.make("claude-b");
const CODEX = ProviderInstanceId.make("codex");
const OFF = ProviderInstanceId.make("grok-off");
const NO_ADAPTER = ProviderInstanceId.make("plain");

const target = (instanceId: ProviderInstanceId): ModelSelection => ({
  instanceId,
  model: "opus",
});

const instances: ReadonlyArray<FailoverInstance> = [
  { instanceId: PRIMARY, enabled: true, orchestrationCapable: true },
  { instanceId: FALLBACK, enabled: true, orchestrationCapable: true },
  { instanceId: CODEX, enabled: true, orchestrationCapable: true },
  { instanceId: OFF, enabled: false, orchestrationCapable: true },
  { instanceId: NO_ADAPTER, enabled: true, orchestrationCapable: false },
];

const settings = (providers: Record<string, unknown>, enabled = true) =>
  ({
    enabled,
    providers,
  }) as never;

const at = "2026-12-13T12:00:00.000Z";

describe("failover policy resolution", () => {
  it("is disabled when the block is absent or turned off", () => {
    expect(
      resolveFailoverPolicy({
        settings: undefined,
        override: undefined,
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "disabled" });
    expect(
      resolveFailoverPolicy({
        settings: settings({}, false),
        override: { kind: "target", target: target(FALLBACK) },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "disabled" });
  });

  it("inherits the provider instance's fallback", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({ [PRIMARY]: { fallback: target(FALLBACK) } }),
        override: { kind: "inherit" },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "fallback", target: target(FALLBACK), source: "provider" });
  });

  it("has none when neither the thread nor the provider names one", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({}),
        override: { kind: "inherit" },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "none" });
  });

  it("lets a thread target win over the provider's default", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({ [PRIMARY]: { fallback: target(FALLBACK) } }),
        override: { kind: "target", target: target(CODEX) },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "fallback", target: target(CODEX), source: "thread" });
  });

  it("turns the fallback off for one thread", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({ [PRIMARY]: { fallback: target(FALLBACK) } }),
        override: { kind: "none" },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toEqual({ kind: "none" });
  });

  it("refuses a fallback on the primary's own instance, naming it", () => {
    const resolution = resolveFailoverPolicy({
      settings: settings({}),
      override: { kind: "target", target: target(PRIMARY) },
      primaryInstanceId: PRIMARY,
      instances,
    });
    expect(resolution).toMatchObject({ kind: "refused", refusal: { code: "same_instance" } });
    expect(resolution.kind === "refused" && resolution.refusal.message).toContain(String(PRIMARY));
  });

  it("refuses a pair that resolves to one account, naming instances only", () => {
    const accounts = new Map([
      [PRIMARY, "account-1"],
      [FALLBACK, "account-1"],
      [CODEX, "account-2"],
    ]);
    const readAccountId = (instanceId: ProviderInstanceId) => accounts.get(instanceId) ?? null;
    const refused = resolveFailoverPolicy({
      settings: settings({}),
      override: { kind: "target", target: target(FALLBACK) },
      primaryInstanceId: PRIMARY,
      instances,
      readAccountId,
    });
    expect(refused).toMatchObject({ kind: "refused", refusal: { code: "same_account" } });
    expect(refused.kind === "refused" && refused.refusal.message).not.toContain("account-1");
    expect(
      resolveFailoverPolicy({
        settings: settings({}),
        override: { kind: "target", target: target(CODEX) },
        primaryInstanceId: PRIMARY,
        instances,
        readAccountId,
      }),
    ).toMatchObject({ kind: "fallback" });
  });

  it("refuses an unknown instance", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({}),
        override: { kind: "target", target: target(ProviderInstanceId.make("ghost")) },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toMatchObject({ kind: "refused", refusal: { code: "unknown_instance" } });
  });

  it("refuses a turned-off instance", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({}),
        override: { kind: "target", target: target(OFF) },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toMatchObject({ kind: "refused", refusal: { code: "turned_off" } });
  });

  it("refuses an instance with no orchestration adapter", () => {
    expect(
      resolveFailoverPolicy({
        settings: settings({}),
        override: { kind: "target", target: target(NO_ADAPTER) },
        primaryInstanceId: PRIMARY,
        instances,
      }),
    ).toMatchObject({ kind: "refused", refusal: { code: "no_orchestration_adapter" } });
  });
});

describe("child inheritance", () => {
  it("snapshots a fallback as the child's own target", () => {
    expect(
      inheritedThreadFailover({
        parent: { kind: "fallback", target: target(FALLBACK), source: "provider" },
        at,
      }),
    ).toMatchObject({ override: { kind: "target", target: target(FALLBACK) }, overrideSetAt: at });
  });

  it("snapshots none, and leaves a disabled policy without a record", () => {
    expect(inheritedThreadFailover({ parent: { kind: "none" }, at })).toMatchObject({
      override: { kind: "none" },
    });
    expect(inheritedThreadFailover({ parent: { kind: "disabled" }, at })).toBeUndefined();
  });
});

describe("settings reads", () => {
  it("falls back to 90% and return-on for a missing entry", () => {
    expect(failoverHandoverPercent(undefined, PRIMARY)).toBe(90);
    expect(failoverReturnsAfterReset(undefined, PRIMARY)).toBe(true);
    expect(
      failoverHandoverPercent(
        settings({ [PRIMARY]: { handoverAtPercent: 85, returnAfterReset: false } }),
        PRIMARY,
      ),
    ).toBe(85);
    expect(
      failoverReturnsAfterReset(
        settings({ [PRIMARY]: { handoverAtPercent: 85, returnAfterReset: false } }),
        PRIMARY,
      ),
    ).toBe(false);
  });
});
