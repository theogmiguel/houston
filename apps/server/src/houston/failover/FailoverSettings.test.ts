import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ServerSettings,
} from "@houston-app/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { stampFailoverSetAt, validateFailoverSettingsPatch } from "./FailoverSettings.ts";

const CLAUDE_A = ProviderInstanceId.make("claude-a");
const CLAUDE_B = ProviderInstanceId.make("claude-b");
const fallback = { instanceId: CLAUDE_B, model: "opus" };

const settingsWithBlock = (): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  failover: {
    enabled: true,
    providers: {
      [CLAUDE_A]: {
        fallback,
        handoverAtPercent: 90,
        returnAfterReset: true,
        setAt: "2026-12-01T00:00:00.000Z",
      },
    },
  },
});

describe("failover settings validation", () => {
  it.effect("accepts a fallback on another instance", () =>
    validateFailoverSettingsPatch("settings.json", {
      failover: { providers: { [CLAUDE_A]: { fallback } } },
    }),
  );

  const sameInstanceRefusal = () =>
    validateFailoverSettingsPatch("settings.json", {
      failover: {
        providers: { [CLAUDE_A]: { fallback: { instanceId: CLAUDE_A, model: "opus" } } },
      },
    }).pipe(Effect.result);

  it.effect("refuses a fallback on the primary's own instance, naming both", () =>
    Effect.gen(function* () {
      const result = yield* sameInstanceRefusal();
      assert.isTrue(result._tag === "Failure");
      if (result._tag !== "Failure") return;
      assert.equal(result.failure.operation, "validate-failover");
      assert.include(result.failure.message, String(CLAUDE_A));
      assert.include(result.failure.message, "same as the primary instance");
    }),
  );

  it.effect("carries no account email or uuid in the refusal", () =>
    Effect.gen(function* () {
      const result = yield* sameInstanceRefusal();
      assert.isTrue(result._tag === "Failure");
      if (result._tag !== "Failure") return;
      assert.notMatch(result.failure.message, /@|uuid|account/i);
    }),
  );
});

describe("failover setAt stamping", () => {
  it("stamps only the entries the save touched", () => {
    const base = settingsWithBlock();
    const settings: ServerSettings = {
      ...base,
      failover: {
        ...base.failover!,
        providers: {
          ...base.failover!.providers,
          [CLAUDE_B]: {
            fallback: null,
            handoverAtPercent: 80,
            returnAfterReset: false,
            setAt: "2026-12-01T00:00:00.000Z",
          },
        },
      },
    };
    const next = stampFailoverSetAt(
      settings,
      { failover: { providers: { [CLAUDE_B]: { handoverAtPercent: 85 } } } },
      "2026-12-13T12:00:00.000Z",
    );
    assert.equal(next.failover?.providers[CLAUDE_A]?.setAt, "2026-12-01T00:00:00.000Z");
    assert.equal(next.failover?.providers[CLAUDE_B]?.setAt, "2026-12-13T12:00:00.000Z");
    // The saved values themselves are untouched here; the patch is applied before stamping.
    assert.equal(next.failover?.providers[CLAUDE_B]?.handoverAtPercent, 80);
  });

  it("does nothing for a save that names no provider entry", () => {
    const settings = settingsWithBlock();
    assert.strictEqual(
      stampFailoverSetAt(settings, { failover: { enabled: false } }, "now"),
      settings,
    );
  });
});
