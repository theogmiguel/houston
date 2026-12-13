import { assert, it } from "@effect/vitest";
import type { ServerProvider } from "@houston-app/contracts";

import { providerProblem } from "./WorkflowAgentThreads.ts";
import { runtimeModeProblem } from "./WorkflowAgents.ts";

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

it("a step gets the project's mode, and may ask for more only up to the setting", () => {
  const ask = (
    requested: Parameters<typeof runtimeModeProblem>[0]["requested"],
    ceiling: Parameters<typeof runtimeModeProblem>[0]["ceiling"],
    options: {
      readonly projectDefault: Parameters<typeof runtimeModeProblem>[0]["projectDefault"];
    } = {
      projectDefault: "auto-accept-edits",
    },
  ) => runtimeModeProblem({ requested, ...options, ceiling, where: "project p1" });
  assert.isUndefined(ask(undefined, null));
  assert.isUndefined(ask("approval-required", null));
  assert.isUndefined(ask("auto-accept-edits", null));
  const refused = ask("full-access", null) ?? "";
  assert.include(refused, '"full-access"');
  assert.include(refused, 'at most "auto-accept-edits"');
  assert.include(refused, "workflowMaxRuntimeMode");
  assert.isUndefined(ask("auto", "auto"));
  assert.include(ask("full-access", "auto") ?? "", 'at most "auto"');
  // A setting below the project's default does not take the default away.
  assert.isUndefined(ask("auto-accept-edits", "approval-required"));
  // Elsewhere the project's default is unknown: only the setting allows more than the lowest.
  assert.include(ask("auto", null, { projectDefault: undefined }) ?? "", "not known here");
  assert.isUndefined(ask("auto", "full-access", { projectDefault: undefined }));
});
