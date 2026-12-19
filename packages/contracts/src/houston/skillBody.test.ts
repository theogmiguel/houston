import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  HOUSTON_SKILL_BODY_MAX_BYTES,
  HoustonSkillBody,
  HoustonSkillBodyError,
  HoustonSkillBodyInput,
} from "./skillBody.ts";

describe("skill body wire types", () => {
  it("accepts a skill name with an instance and an optional folder", () => {
    const decoded = Schema.decodeUnknownSync(HoustonSkillBodyInput)({
      instanceId: "claudeAgent",
      name: "tdd",
    });
    expect(decoded.cwd).toBeUndefined();
    expect(
      Schema.decodeUnknownSync(HoustonSkillBodyInput)({
        instanceId: "claudeAgent",
        cwd: "/work",
        name: "Notion:create-page",
      }).cwd,
    ).toBe("/work");
  });

  it("does not accept a blank name", () => {
    expect(() =>
      Schema.decodeUnknownSync(HoustonSkillBodyInput)({ instanceId: "claudeAgent", name: "  " }),
    ).toThrow();
  });

  it("drops a path the client adds, so the server only reads what its own scan listed", () => {
    const decoded = Schema.decodeUnknownSync(HoustonSkillBodyInput)({
      instanceId: "claudeAgent",
      name: "tdd",
      path: "/etc/passwd",
    });
    expect(decoded).not.toHaveProperty("path");
  });

  it("carries the limit beside what it cut", () => {
    const decoded = Schema.decodeUnknownSync(HoustonSkillBody)({
      name: "tdd",
      body: "text",
      totalBytes: HOUSTON_SKILL_BODY_MAX_BYTES * 2,
      limitBytes: HOUSTON_SKILL_BODY_MAX_BYTES,
      truncated: true,
    });
    expect(decoded.limitBytes).toBe(65_536);
    expect(decoded.truncated).toBe(true);
  });

  it("keeps the refusal's kind and message", () => {
    const error = new HoustonSkillBodyError({ kind: "unknown-skill", message: "no such skill" });
    expect(error.kind).toBe("unknown-skill");
    expect(error.message).toBe("no such skill");
  });
});
