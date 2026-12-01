import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { WS_METHODS, WsRpcGroup } from "../rpc.ts";
import {
  HoustonAgentToolsDiscoverNativeInput,
  HoustonAgentToolsDiscoverNativeResult,
  HoustonNativeMcpServer,
  HoustonRuleFile,
} from "./agentTools.ts";

describe("agent tool discovery RPC contracts", () => {
  it("registers each read under the houston namespace", () => {
    expect(WS_METHODS.houstonAgentToolsDiscoverNative).toBe("houston.agentTools.discoverNative");
    expect(WS_METHODS.houstonAgentToolsRules).toBe("houston.agentTools.rules");
    expect(WS_METHODS.houstonAgentToolsPlugins).toBe("houston.agentTools.plugins");
    for (const method of [
      WS_METHODS.houstonAgentToolsDiscoverNative,
      WS_METHODS.houstonAgentToolsRules,
      WS_METHODS.houstonAgentToolsPlugins,
    ]) {
      expect(WsRpcGroup.requests.has(method)).toBe(true);
    }
  });

  it("accepts an omitted cwd and a project path", () => {
    const decode = Schema.decodeUnknownSync(HoustonAgentToolsDiscoverNativeInput);
    expect(decode({})).toEqual({});
    expect(decode({ cwd: "/project" }).cwd).toBe("/project");
  });

  it("keeps environment and header values out of the native server shape", () => {
    const decode = Schema.decodeUnknownSync(HoustonNativeMcpServer);
    expect(
      decode({
        provider: "claudeAgent",
        name: "notion",
        transport: { kind: "stdio", command: "npx", args: ["-y", "notion"] },
        sourcePath: "/home/dev/.claude.json",
        envVarNames: ["NOTION_TOKEN"],
        headerNames: [],
      }),
    ).toEqual({
      provider: "claudeAgent",
      name: "notion",
      transport: { kind: "stdio", command: "npx", args: ["-y", "notion"] },
      sourcePath: "/home/dev/.claude.json",
      envVarNames: ["NOTION_TOKEN"],
      headerNames: [],
    });
    expect(() =>
      decode({
        provider: "claudeAgent",
        name: "notion",
        transport: { kind: "http" },
        sourcePath: "/home/dev/.claude.json",
        envVarNames: [],
        headerNames: [],
      }),
    ).toThrow();
  });

  it("represents a missing rule file with a null size", () => {
    const decode = Schema.decodeUnknownSync(HoustonRuleFile);
    expect(
      decode({ scope: "project", path: "/project/CLAUDE.md", exists: false, sizeBytes: null }),
    ).toEqual({
      scope: "project",
      path: "/project/CLAUDE.md",
      exists: false,
      sizeBytes: null,
    });
  });

  it("decodes a result whose malformed-config notice names its source", () => {
    const decode = Schema.decodeUnknownSync(HoustonAgentToolsDiscoverNativeResult);
    expect(
      decode({
        servers: [],
        errors: [{ source: "/home/dev/.claude.json", message: "expected an object" }],
        limits: [],
      }).errors[0]?.source,
    ).toBe("/home/dev/.claude.json");
  });
});
