import { describe, expect, it } from "vite-plus/test";

import { acpUnnamedTextEndsInsideCode, acpUserMcpServers } from "./adapter.ts";
import { acpMcpServersForCapabilities } from "./AcpSessionRuntime.ts";

describe("acpUnnamedTextEndsInsideCode", () => {
  it("detects text ending inside an unclosed inline code span or code fence", () => {
    expect(
      acpUnnamedTextEndsInsideCode("Permissions (config `umask 027` app `0750` & keyring `0"),
    ).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Use ``git status`` and ``npm test")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Look at `foo.")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho 'done.'\n")).toBe(true);
    expect(acpUnnamedTextEndsInsideCode("~~~\nls\n")).toBe(true);
  });

  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

describe("acpUserMcpServers", () => {
  it("adds the user's stdio servers with secrets and resolves their command", () => {
    const servers = acpUserMcpServers(
      [
        {
          name: "docs",
          transport: {
            type: "stdio",
            command: "docs-mcp",
            args: ["--stdio"],
            env: [{ name: "DOCS_TOKEN", value: "secret-docs-token", sensitive: true }],
          },
        },
        {
          name: "linear",
          transport: {
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: [{ name: "Authorization", value: "Bearer lin", sensitive: true }],
          },
        },
      ],
      (_server, command) => `/usr/local/bin/${command}`,
    );

    expect(servers).toEqual([
      {
        name: "docs",
        command: "/usr/local/bin/docs-mcp",
        args: ["--stdio"],
        env: [{ name: "DOCS_TOKEN", value: "secret-docs-token" }],
      },
      {
        type: "http",
        name: "linear",
        url: "https://mcp.linear.app/mcp",
        headers: [{ name: "Authorization", value: "Bearer lin" }],
      },
    ]);
    // The bearer value lives in the config the agent receives, never in a log line.
    expect(JSON.stringify(servers)).toContain("secret-docs-token");
  });

  it("adds none when the session config has no servers", () => {
    expect(acpUserMcpServers([], (_server, command) => command)).toEqual([]);
  });
});

describe("acpMcpServersForCapabilities", () => {
  const stdio = { name: "docs", command: "/usr/bin/docs-mcp", args: [], env: [] };
  const http = { type: "http" as const, name: "linear", url: "https://example/mcp", headers: [] };

  it("keeps HTTP when the agent advertises it", () => {
    expect(acpMcpServersForCapabilities([stdio, http], true)).toEqual({
      servers: [stdio, http],
      dropped: [],
    });
  });

  it("drops HTTP for an agent that does not advertise it", () => {
    expect(acpMcpServersForCapabilities([stdio, http], false)).toEqual({
      servers: [stdio],
      dropped: [http],
    });
  });
});
