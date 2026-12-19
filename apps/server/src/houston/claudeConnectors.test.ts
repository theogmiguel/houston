import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeClaudeConnectorCatalog, planDelegatedConnectors } from "./claudeConnectors.ts";

const known = ["claude.ai Linear", "claude.ai Notion", "claude.ai Slack"];

describe("planDelegatedConnectors", () => {
  it("keeps the named connector and denies the others as MCP server names", () => {
    assert.deepEqual(planDelegatedConnectors(["slack"], known), {
      _tag: "Planned",
      connectors: { keep: ["Slack"], denied: ["claude.ai Linear", "claude.ai Notion"] },
    });
  });

  it("matches a name with the claude.ai prefix and without regard to case", () => {
    assert.deepEqual(planDelegatedConnectors(["claude.ai NOTION", "Slack"], known), {
      _tag: "Planned",
      connectors: { keep: ["Notion", "Slack"], denied: ["claude.ai Linear"] },
    });
  });

  it('"all" needs no list of known connectors', () => {
    assert.deepEqual(planDelegatedConnectors("all", []), {
      _tag: "Planned",
      connectors: "all",
    });
  });

  it("refuses an unknown name, quoting it and listing every valid name", () => {
    const plan = planDelegatedConnectors(["Slack", "Jira"], known);
    assert.equal(plan._tag, "Refused");
    if (plan._tag !== "Refused") return;
    assert.include(plan.message, '"Jira"');
    assert.notInclude(plan.message, 'connector "Slack"');
    assert.include(plan.message, 'Valid connectors: "Linear", "Notion", "Slack".');
  });

  it("refuses a named list it cannot check, and says why", () => {
    const plan = planDelegatedConnectors(["Slack"], []);
    assert.equal(plan._tag, "Refused");
    if (plan._tag !== "Refused") return;
    assert.include(plan.message, '"Slack"');
    assert.include(plan.message, "no Claude session has listed");
  });

  it("refuses an empty list", () => {
    assert.equal(planDelegatedConnectors([], known)._tag, "Refused");
  });
});

describe("ClaudeConnectorCatalog", () => {
  it.effect("keeps only claude.ai connectors, sorted, and ignores a session that listed none", () =>
    Effect.gen(function* () {
      const catalog = yield* makeClaudeConnectorCatalog;
      assert.deepEqual(yield* catalog.servers, []);
      yield* catalog.observe(["github", "claude.ai Slack", "claude.ai Notion", "claude.ai Slack"]);
      assert.deepEqual(yield* catalog.servers, ["claude.ai Notion", "claude.ai Slack"]);
      yield* catalog.observe(["github"]);
      assert.deepEqual(yield* catalog.servers, ["claude.ai Notion", "claude.ai Slack"]);
      yield* catalog.observe(["claude.ai Linear"]);
      assert.deepEqual(yield* catalog.servers, ["claude.ai Linear"]);
    }),
  );

  it.effect("counts the connectors a child was launched without as the account's", () =>
    Effect.gen(function* () {
      const catalog = yield* makeClaudeConnectorCatalog;
      yield* catalog.observe(["claude.ai Slack"], ["claude.ai Notion", "claude.ai Linear"]);
      assert.deepEqual(yield* catalog.servers, [
        "claude.ai Linear",
        "claude.ai Notion",
        "claude.ai Slack",
      ]);
    }),
  );
});
