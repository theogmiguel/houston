import { describe, expect, it } from "vite-plus/test";

import { sessionRules } from "./adapter.ts";

const READ_ONLY = { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false };
const NO_USER_TOOLS = { mcpServers: [], staleMcpServers: [], disabledSkills: [] };

const lastFor = (rules: ReturnType<typeof sessionRules>, action: string) =>
  rules.findLast((rule) => rule.action === action || rule.action === "*");

// OpenCode matches an action against each rule's wildcard; the last match wins.
const effectFor = (rules: ReturnType<typeof sessionRules>, action: string, resource = "*") =>
  rules.findLast((rule) => {
    const pattern = (value: string) =>
      new RegExp(`^${value.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`);
    return pattern(rule.action).test(action) && pattern(rule.resource).test(resource);
  })?.effect;

describe("OpenCode 2 session rules", () => {
  it("a read-only sandbox denies every action but reads", () => {
    for (const runtimeMode of ["full-access", "approval-required"] as const) {
      const rules = sessionRules(
        { runtimeMode, interactionMode: "default", sandboxPolicy: READ_ONLY },
        [],
        [{ action: "webfetch", resource: "*", effect: "allow" as const }],
        "houston-thread",
        NO_USER_TOOLS,
      );
      expect(rules[0], runtimeMode).toEqual({ action: "*", resource: "*", effect: "deny" });
      for (const action of ["read", "glob", "grep"]) {
        expect(effectFor(rules, action, "src/index.ts"), `${runtimeMode} ${action}`).toBe("allow");
      }
      for (const action of [
        "shell",
        "edit",
        "subagent",
        "webfetch",
        "websearch",
        "github_create_pull_request",
        "filesystem_write_file",
        "houston-thread_list_threads",
      ]) {
        expect(effectFor(rules, action), `${runtimeMode} ${action}`).toBe("deny");
      }
      expect(effectFor(rules, "read", "config/.env"), runtimeMode).toBe("deny");
      expect(
        rules.some((rule) => rule.effect === "ask"),
        runtimeMode,
      ).toBe(false);
    }
  });

  it("a read-only sandbox still lets a run hand back the result it was asked for", () => {
    const rules = sessionRules(
      { runtimeMode: "full-access", interactionMode: "default", sandboxPolicy: READ_ONLY },
      [],
      [],
      "houston-thread",
      NO_USER_TOOLS,
    );
    expect(effectFor(rules, "houston-thread_houston_submit_output")).toBe("allow");
    expect(effectFor(rules, "houston-thread_houston_thread_launch")).toBe("deny");
    // Without a Houston server for the thread there is no tool to allow.
    const without = sessionRules(
      { runtimeMode: "full-access", interactionMode: "default", sandboxPolicy: READ_ONLY },
      [],
      [],
      null,
      NO_USER_TOOLS,
    );
    expect(effectFor(without, "houston-thread_houston_submit_output")).toBe("deny");
  });

  it("a read-only sandbox denies shell and edit", () => {
    const grants = [{ action: "shell", resource: "git *", effect: "allow" as const }];
    const paths = [{ action: "edit", resource: "/plans/*", effect: "allow" as const }];
    for (const runtimeMode of ["full-access", "approval-required", "auto-accept-edits"] as const) {
      for (const interactionMode of ["default", "plan"] as const) {
        const rules = sessionRules(
          { runtimeMode, interactionMode, sandboxPolicy: READ_ONLY },
          paths,
          grants,
          "houston-thread",
          NO_USER_TOOLS,
        );
        const label = `${runtimeMode}/${interactionMode}`;
        expect(lastFor(rules, "shell")?.effect, label).toBe("deny");
        expect(lastFor(rules, "edit")?.effect, label).toBe("deny");
        expect(lastFor(rules, "subagent")?.effect, label).toBe("deny");
        expect(
          rules.some((rule) => rule.effect === "ask"),
          label,
        ).toBe(false);
        // Saved grants and plan paths cannot reopen a write.
        expect(
          rules.some((rule) => rule.effect === "allow" && rule.resource !== "*"),
          label,
        ).toBe(false);
      }
    }

    // Without a sandbox, upstream's rules stay as they were.
    const plain = sessionRules(
      { runtimeMode: "approval-required", interactionMode: "default" },
      [],
      [],
      null,
      NO_USER_TOOLS,
    );
    expect(plain).toEqual([
      { action: "shell", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
      { action: "external_directory", resource: "*", effect: "ask" },
    ]);
    expect(
      sessionRules(
        { runtimeMode: "full-access", interactionMode: "default" },
        [],
        [],
        null,
        NO_USER_TOOLS,
      ),
    ).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
  });

  it("hides switched-off skills and allows only this thread's user servers", () => {
    const rules = sessionRules(
      { runtimeMode: "full-access", interactionMode: "default" },
      [],
      [],
      "houston-thread",
      {
        mcpServers: ["hu-1-docs"],
        staleMcpServers: ["hu-1-old"],
        disabledSkills: ["grill-me"],
      },
    );
    // A skill switch follows every allow, even full access.
    expect(effectFor(rules, "skill", "grill-me")).toBe("deny");
    expect(effectFor(rules, "hu-1-docs_search", "*")).toBe("allow");
    expect(effectFor(rules, "hu-1-old_search", "*")).toBe("deny");
    expect(effectFor(rules, "hu-other_search", "*")).toBe("deny");
  });
});
