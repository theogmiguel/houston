import { describe, expect, it } from "vite-plus/test";

import {
  initialDialogKind,
  parseMcpServerConfig,
  validateMcpServerName,
} from "./agentToolsPaste.logic";

const serversOf = (text: string) => {
  const result = parseMcpServerConfig(text);
  if (!result.ok) throw new Error(result.message);
  return result.servers;
};

describe("validateMcpServerName", () => {
  it("accepts lowercase names with digits, dashes and underscores", () => {
    expect(validateMcpServerName("github")).toBeUndefined();
    expect(validateMcpServerName("sentry-mcp_2")).toBeUndefined();
    expect(validateMcpServerName("a".repeat(48))).toBeUndefined();
  });

  it("names the value and the expected shape", () => {
    expect(validateMcpServerName("")).toBe("A name is required.");
    expect(validateMcpServerName("GitHub")).toContain('Name "GitHub" is invalid');
    expect(validateMcpServerName("2fast")).toContain('Name "2fast" is invalid');
    expect(validateMcpServerName("a".repeat(49))).toContain(
      'Name "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" is 49 characters; expected at most 48.',
    );
    expect(validateMcpServerName("houston")).toContain('Name "houston" is reserved');
    expect(validateMcpServerName("houston-direct")).toContain('Name "houston-direct" is reserved');
  });
});

describe("parseMcpServerConfig", () => {
  it("reads a Claude .mcp.json object with a stdio command", () => {
    const servers = serversOf(
      JSON.stringify({
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_TOKEN: "secret-value" },
          },
        },
      }),
    );
    expect(servers).toEqual([
      {
        name: "github",
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          env: [{ name: "GITHUB_TOKEN", value: "secret-value", sensitive: true }],
        },
      },
    ]);
  });

  it("reads an http entry and stores its headers as secrets", () => {
    const servers = serversOf(
      JSON.stringify({
        mcpServers: {
          linear: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: { Authorization: "Bearer token" },
          },
        },
      }),
    );
    expect(servers[0]?.transport).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer token", sensitive: true }],
    });
  });

  it("reads a bare entry that names itself", () => {
    const servers = serversOf(
      JSON.stringify({ name: "playwright", command: "npx", args: ["@playwright/mcp"] }),
    );
    expect(servers[0]?.name).toBe("playwright");
    expect(servers[0]?.transport.type).toBe("stdio");
  });

  it("reads a Codex TOML table, including env and http_headers", () => {
    const stdio = serversOf(`
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]
env = { CONTEXT7_TOKEN = "token" }
`);
    expect(stdio[0]).toMatchObject({
      name: "context7",
      transport: { type: "stdio", command: "npx", args: ["-y", "@upstash/context7-mcp"] },
    });

    const http = serversOf(`
[mcp_servers.notion]
url = "https://mcp.notion.com/mcp"
http_headers = { Authorization = "Bearer token" }
`);
    expect(http[0]?.transport).toEqual({
      type: "http",
      url: "https://mcp.notion.com/mcp",
      headers: [{ name: "Authorization", value: "Bearer token", sensitive: true }],
    });
  });

  it("reads a switched-off entry", () => {
    const servers = serversOf(
      JSON.stringify({ mcpServers: { postgres: { command: "uvx", disabled: true } } }),
    );
    expect(servers[0]?.enabled).toBe(false);
  });

  it("fails with the offending value and the expected shape", () => {
    const invalidName = parseMcpServerConfig(
      JSON.stringify({ mcpServers: { GitHub: { command: "npx" } } }),
    );
    expect(invalidName.ok).toBe(false);
    if (!invalidName.ok) expect(invalidName.message).toContain('Name "GitHub" is invalid');

    const invalidUrl = parseMcpServerConfig(
      JSON.stringify({ mcpServers: { github: { url: "api.githubcopilot.com/mcp" } } }),
    );
    expect(invalidUrl.ok).toBe(false);
    if (!invalidUrl.ok) {
      expect(invalidUrl.message).toContain(
        'url "api.githubcopilot.com/mcp"; expected an http(s) URL',
      );
    }

    const neither = parseMcpServerConfig(JSON.stringify({ mcpServers: { github: { args: [] } } }));
    expect(neither.ok).toBe(false);
    if (!neither.ok) expect(neither.message).toContain("has neither a command nor a url");

    const both = parseMcpServerConfig(
      JSON.stringify({ mcpServers: { github: { command: "npx", url: "https://x.test" } } }),
    );
    expect(both.ok).toBe(false);
    if (!both.ok) expect(both.message).toContain("has both a command and a url");

    const empty = parseMcpServerConfig("   ");
    expect(empty.ok).toBe(false);

    const garbage = parseMcpServerConfig("not a config");
    expect(garbage.ok).toBe(false);
  });
});

describe("initialDialogKind", () => {
  it("opens a copied or edited server on its own form, and a new one on the paste form", () => {
    expect(initialDialogKind(undefined)).toBe("json");
    expect(
      initialDialogKind({
        enabled: true,
        transport: { type: "stdio", command: "npx", args: [], env: [] },
      }),
    ).toBe("command");
    expect(
      initialDialogKind({
        enabled: true,
        transport: { type: "http", url: "https://mcp.example.test/mcp", headers: [] },
      }),
    ).toBe("url");
  });
});
