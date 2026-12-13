import type { ProviderInstanceEntry } from "../../providerInstances";
import { describe, expect, it } from "vite-plus/test";

import { failoverTargetOptions } from "./failoverTargets";

const entry = (
  instanceId: string,
  enabled: boolean,
  models: ReadonlyArray<string>,
): ProviderInstanceEntry =>
  ({
    instanceId,
    driverKind: "claudeAgent",
    displayName: instanceId,
    enabled,
    installed: true,
    status: "ready",
    isDefault: false,
    isAvailable: true,
    snapshot: {},
    models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  }) as never;

describe("failoverTargetOptions", () => {
  it("lists every enabled instance and model, and drops a turned-off instance", () => {
    const options = failoverTargetOptions([
      entry("claude-a", true, ["opus", "sonnet"]),
      entry("claude-off", false, ["opus"]),
    ]);
    expect(options.map((option) => option.target)).toEqual([
      { instanceId: "claude-a", model: "opus" },
      { instanceId: "claude-a", model: "sonnet" },
    ]);
  });

  it("leaves out the card's own instance", () => {
    const options = failoverTargetOptions(
      [entry("claude-a", true, ["opus"]), entry("claude-b", true, ["opus"])],
      "claude-a" as never,
    );
    expect(options.map((option) => option.target.instanceId)).toEqual(["claude-b"]);
  });
});
