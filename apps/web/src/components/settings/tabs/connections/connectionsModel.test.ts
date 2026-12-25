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

const stdioArgs = (args: string[]) => {
  const { transport } = copyableMcpServer({
    enabled: true,
    transport: { type: "stdio", command: "npx", args, env: [] },
  });
  return transport.type === "stdio" ? transport.args : [];
};

describe("copyableMcpServer", () => {
  it("copies plain arguments as they are", () => {
    const args = ["-y", "@scope/server@1.2.0", "--port=3000", "--root", "~/code/app", "--verbose"];

    expect(stdioArgs(args)).toEqual(args);
  });

  it.each([
    [["--api-key", "sk-x"]],
    [["--api-key", "sk-x=="]],
    [["--api-key", "-sk-x"]],
    [["--token=sk-x"]],
    [["-e", "GITHUB_PAT=sk-x"]],
    [["--header", "X-Custom: sk-x"]],
    [["Authorization: Bearer sk-x"]],
    [["postgres://me:sk-x@db/app?sslmode=require"]],
    [["--url=https://me:sk-x@example.com/"]],
    [["https://example.com/?q=sk-x#sk-x"]],
    [["postgres://me:sk-x@[bad"]],
    [['{"apiKey":"sk-x"}']],
    [["--pwd", "sk-x"]],
    [["https://example.com/?sk-x"]],
  ])("leaves the credential in %j behind", (args) => {
    expect(stdioArgs(args).join(" ")).not.toContain("sk-x");
  });

  it("copies no environment or header value and keeps what was filled in secret", () => {
    const config = copyableMcpServer({
      enabled: true,
      transport: {
        type: "http",
        url: "https://me:sk-x@example.com/mcp?team=a",
        headers: [
          { name: "X-Team", value: "sk-x", sensitive: false },
          { name: "Authorization", value: "", sensitive: false },
        ],
      },
    });

    expect(config.transport).toMatchObject({
      url: "https://example.com/mcp?team=REMOVED",
      headers: [
        { name: "X-Team", value: "", sensitive: true },
        { name: "Authorization", value: "", sensitive: true },
      ],
    });
  });
});
