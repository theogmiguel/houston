import { assert, it } from "@effect/vitest";
import type { ServerProvider } from "@houston-app/contracts";

import { providerProblem } from "./WorkflowAgentThreads.ts";

const provider = (overrides: Partial<ServerProvider>) =>
  ({
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    installed: true,
    models: [],
    ...overrides,
  }) as unknown as ServerProvider;

it("an agent step on a provider that cannot run it is refused with the provider and what it lacks", () => {
  assert.isUndefined(providerProblem("claudeAgent", "m", [provider({})]));

  const missing = providerProblem("codex", "gpt-x", [provider({})]);
  assert.include(missing ?? "", "Provider codex is not configured");
  assert.include(missing ?? "", "configured: claudeAgent");
  assert.include(missing ?? "", "gpt-x");

  const disabled = providerProblem("claudeAgent", "m", [provider({ enabled: false })]);
  assert.include(disabled ?? "", "claudeAgent");
  assert.include(disabled ?? "", "disabled in Settings");

  const notInstalled = providerProblem("claudeAgent", "m", [provider({ installed: false })]);
  assert.include(notInstalled ?? "", "is not installed");

  const unavailable = providerProblem("claudeAgent", "m", [
    provider({ availability: "unavailable", unavailableReason: "no network" }),
  ]);
  assert.include(unavailable ?? "", "is unavailable: no network");
});
