import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentCell,
  agentRows,
  copyableMcpServer,
  mcpCell,
  type AgentRow,
  type MachineSnapshot,
} from "./connectionsModel";

const codex = ProviderDriverKind.make("codex");
const codexId = ProviderInstanceId.make("codex");

function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: codexId,
    driver: codex,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function machine(overrides: Partial<MachineSnapshot> = {}): MachineSnapshot {
  return {
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [provider()],
    mcpStatus: null,
    mcpStatusError: null,
    sourceControl: null,
    sourceControlError: null,
    trackers: null,
    inference: null,
    ...overrides,
  };
}

const codexRow = () => agentRows([machine()]).find((row) => row.instanceId === codexId)!;
const cellText = (overrides: Partial<ServerProvider>) =>
  agentCell(machine({ providers: [provider(overrides)] }), codexRow()).text;

describe("agentCell", () => {
  it.each([
    ["Ready", {}],
    ["Off", { status: "disabled" }],
    ["Unsupported", { availability: "unavailable" }],
    ["Error", { status: "error" }],
    ["Needs attention", { status: "warning" }],
    ["Sign in", { status: "error", auth: { status: "unauthenticated" } }],
    ["Install", { installed: false, status: "error" }],
  ] as const)("says %s only when the server does", (text, overrides) => {
    expect(cellText(overrides)).toBe(text);
  });

  it("says Checking before the server reports the provider", () => {
    expect(agentCell(machine({ providers: [] }), codexRow()).text).toBe("Checking");
  });

  it("offers to add an instance another machine has", () => {
    const row: AgentRow = { ...codexRow(), instanceId: ProviderInstanceId.make("codex_work") };
    expect(agentCell(machine(), row)).toMatchObject({ text: "Add", action: "add" });
  });
});

describe("agentRows", () => {
  it("nests a further account under its provider, default first", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("codex_work")]: { driver: codex, displayName: "Work" },
      },
    };
    const rows = agentRows([machine({ settings })]).filter((row) => row.driver === codex);
    expect(rows.map((row) => [row.name, row.nested])).toEqual([
      ["Codex", false],
      ["Work", true],
    ]);
  });
});

describe("mcpCell", () => {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      docs: { enabled: true, transport: { type: "http", url: "https://docs", headers: [] } },
    },
  };

  it("offers a copy to a machine without the server", () => {
    expect(mcpCell(machine(), "docs")).toMatchObject({ text: "Copy here", action: "copy" });
  });

  it("is not Ready until a probe says it connected", () => {
    expect(mcpCell(machine({ settings }), "docs").text).toBe("Checking");
    expect(mcpCell(machine({ settings, mcpStatusError: "denied" }), "docs").text).toBe("Unknown");
  });
});

describe("copyableMcpServer", () => {
  it("leaves every credential behind", () => {
    const stdio = copyableMcpServer({
      enabled: true,
      transport: {
        type: "stdio",
        command: "npx",
        args: [
          "server",
          "--api-key",
          "sk-1",
          "--token=sk-2",
          "--port=3000",
          "--header",
          "X-Custom: sk-7",
          "Authorization: Bearer sk-8",
          "--url=https://me:sk-9@example.com/",
          "--api-key",
          "-sk-10",
        ],
        env: [
          { name: "GITHUB_TOKEN", value: "sk-3", sensitive: false },
          { name: "DATABASE_URL", value: "postgres://me:sk-11@db/app", sensitive: false },
        ],
      },
    });
    const http = copyableMcpServer({
      enabled: true,
      transport: {
        type: "http",
        url: "https://me:sk-4@example.com/mcp?apiKey=sk-5&team=a",
        headers: [{ name: "Authorization", value: "sk-6", sensitive: false }],
      },
    });

    expect(JSON.stringify([stdio, http])).not.toContain("sk-");
    expect(stdio.transport).toMatchObject({
      args: [
        "server",
        "--api-key",
        "",
        "--token=",
        "--port=3000",
        "--header",
        "X-Custom:",
        "Authorization:",
        "--url=https://example.com/",
        "--api-key",
        "",
      ],
    });
    expect(http.transport).toMatchObject({ url: "https://example.com/mcp?apiKey=&team=a" });
  });
});
