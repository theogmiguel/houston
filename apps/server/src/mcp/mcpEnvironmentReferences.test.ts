import type { ResolvedMcpServer } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "./mcpEnvironmentReferences.ts";

const http = (
  name: string,
  url: string,
  headers: Array<[string, string]> = [],
): ResolvedMcpServer => ({
  name: name as ResolvedMcpServer["name"],
  transport: {
    type: "http",
    url,
    headers: headers.map(([header, value]) => ({ name: header, value, sensitive: false })),
  },
});

const stdio = (name: string, env: Array<[string, string]>): ResolvedMcpServer => ({
  name: name as ResolvedMcpServer["name"],
  transport: {
    type: "stdio",
    command: "${BIN:-mcp}",
    args: ["--token", "${env:TOKEN}"],
    env: env.map(([variable, value]) => ({ name: variable, value, sensitive: false })),
  },
});

describe("environment references", () => {
  it("names each variable once", () => {
    expect(
      environmentReferenceNames([
        http("linear", "https://mcp.linear.app/${PATH:-mcp}", [
          ["Authorization", "Bearer ${TOKEN}"],
        ]),
        stdio("tracker", [["TEAM", "${env:TOKEN}"]]),
      ]),
    ).toEqual(["PATH", "TOKEN", "BIN"]);
  });

  it("expands ${VAR}, ${VAR:-default} and ${env:VAR}", () => {
    const { servers, missing } = expandEnvironmentReferences(
      [
        http("linear", "https://mcp.linear.app/${PATH:-mcp}", [
          ["Authorization", "Bearer ${TOKEN}"],
        ]),
        stdio("tracker", [["TEAM", "${env:TEAM:-none}"]]),
      ],
      (name) => ({ TOKEN: "lin-123", BIN: "/bin/mcp" })[name],
    );

    expect(missing).toEqual([]);
    expect(servers).toEqual([
      {
        name: "linear",
        transport: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: "Bearer lin-123", sensitive: false }],
        },
      },
      {
        name: "tracker",
        transport: {
          type: "stdio",
          command: "/bin/mcp",
          args: ["--token", "lin-123"],
          env: [{ name: "TEAM", value: "none", sensitive: false }],
        },
      },
    ]);
  });

  it("leaves out a server whose variable is unset and names it", () => {
    const { servers, missing } = expandEnvironmentReferences(
      [http("linear", "https://mcp.linear.app/${PATH}")],
      () => undefined,
    );
    expect(servers).toEqual([]);
    expect(missing).toEqual(["linear PATH"]);
  });

  it("treats an empty default variable as unset", () => {
    const { servers } = expandEnvironmentReferences(
      [http("linear", "https://mcp.linear.app/${PATH:-fallback}")],
      (name) => (name === "PATH" ? "" : undefined),
    );
    expect(servers[0]?.transport).toEqual({
      type: "http",
      url: "https://mcp.linear.app/fallback",
      headers: [],
    });
  });
});
