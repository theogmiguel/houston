// @effect-diagnostics nodeBuiltinImport:off - writes agent definitions in a temporary directory.
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { readClaudeAgentDefinition } from "./claudeAgentMemory.ts";

const tempDirs: Array<string> = [];

const tempDir = (): string => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-agent-memory-"));
  tempDirs.push(dir);
  return dir;
};

const writeAgent = (directory: string, file: string, text: string): void => {
  NodeFS.mkdirSync(directory, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(directory, file), text);
};

const definition = (name: string, memory?: string): string =>
  [
    "---",
    `name: ${name}`,
    "description: A sample agent.",
    ...(memory === undefined ? [] : [`memory: ${memory}`]),
    "---",
    "You are a sample agent.",
    "",
  ].join("\n");

const inlineAgents = (agents: Record<string, { readonly memory?: string }>): string =>
  `--agents '${JSON.stringify(
    Object.fromEntries(
      Object.entries(agents).map(([name, value]) => [
        name,
        {
          description: "A sample agent.",
          prompt: "You are a sample agent.",
          ...value,
        },
      ]),
    ),
  )}'`;

const read = (input: {
  readonly cwd: string;
  readonly configDir: string;
  readonly subagentType: string;
  readonly managedSettingsDir?: string;
  readonly additionalDirs?: ReadonlyArray<string>;
  readonly launchArgs?: string;
}) => readClaudeAgentDefinition(input);

describe("an agent definition's own memory", () => {
  it("reads a project definition that sets memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "proof-memory.md",
      definition("proof-memory", "project"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "proof-memory",
      }),
      "memory",
    );
  });

  it("reads a user definition from the instance's config directory", () => {
    const root = tempDir();
    const configDir = NodePath.join(root, "config");
    writeAgent(NodePath.join(configDir, "agents"), "remember.md", definition("remember", "user"));
    assert.strictEqual(
      read({
        cwd: NodePath.join(root, "project"),
        configDir,
        subagentType: "remember",
      }),
      "memory",
    );
  });

  it("matches the definition's own name, not only its file name", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "some-file.md",
      definition("proof-memory", "local"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "proof-memory",
      }),
      "memory",
    );
  });

  it("shows a definition without the key to have no memory of its own", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "reader.md", definition("reader"));
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "reader",
      }),
      "no-memory",
    );
  });

  it("shows Claude's built-in types to have no memory of their own", () => {
    const root = tempDir();
    for (const subagentType of ["general-purpose", "Explore", "Plan", "fork"]) {
      assert.strictEqual(
        read({
          cwd: NodePath.join(root, "project"),
          configDir: NodePath.join(root, "config"),
          subagentType,
        }),
        "no-memory",
        subagentType,
      );
    }
  });

  it("cannot read a type it does not find, or a definition without frontmatter", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "some-plugin-agent",
      }),
      "cannot-read",
    );
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "broken.md", "You are a broken agent.");
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "broken",
      }),
      "cannot-read",
    );
  });

  it("lets a project definition shadow a built-in type's name", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "general-purpose.md",
      definition("general-purpose", "project"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "general-purpose",
      }),
      "memory",
    );
  });

  it("reads definitions in user and project subfolders", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(
      NodePath.join(cwd, ".claude", "agents", "review"),
      "reader.md",
      definition("reader", "project"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "reader",
      }),
      "memory",
    );
  });

  it("reads the project directories nearest to the working directory first", () => {
    const root = tempDir();
    const repository = NodePath.join(root, "repository");
    NodeFS.mkdirSync(NodePath.join(repository, ".git"), { recursive: true });
    const cwd = NodePath.join(repository, "packages", "app");
    writeAgent(
      NodePath.join(repository, ".claude", "agents"),
      "reader.md",
      definition("reader", "project"),
    );
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "reader.md", definition("reader"));
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        subagentType: "reader",
      }),
      "no-memory",
    );
  });

  it("ignores an agent file in the host home when the instance config directory is given", () => {
    const root = tempDir();
    const hostHome = NodePath.join(root, "host-home");
    writeAgent(
      NodePath.join(hostHome, ".claude", "agents"),
      "reviewer.md",
      definition("reviewer", "user"),
    );
    const configDir = NodePath.join(root, "config");
    writeAgent(NodePath.join(configDir, "agents"), "reviewer.md", definition("reviewer"));
    const previousHome = process.env["HOME"];
    const previousProfile = process.env["USERPROFILE"];
    process.env["HOME"] = hostHome;
    process.env["USERPROFILE"] = hostHome;
    try {
      assert.strictEqual(
        read({
          cwd: NodePath.join(root, "project"),
          configDir,
          subagentType: "reviewer",
        }),
        "no-memory",
      );
    } finally {
      if (previousHome === undefined) delete process.env["HOME"];
      else process.env["HOME"] = previousHome;
      if (previousProfile === undefined) delete process.env["USERPROFILE"];
      else process.env["USERPROFILE"] = previousProfile;
    }
  });
});

describe("Claude's agent definition precedence", () => {
  it("does not let a clean project definition hide a managed definition with memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    const managedSettingsDir = NodePath.join(root, "managed");
    writeAgent(
      NodePath.join(managedSettingsDir, ".claude", "agents"),
      "reviewer.md",
      definition("reviewer", "user"),
    );
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "reviewer.md", definition("reviewer"));
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        managedSettingsDir,
        subagentType: "reviewer",
      }),
      "memory",
    );
  });

  it("lets a clean managed definition beat a project definition with memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    const managedSettingsDir = NodePath.join(root, "managed");
    writeAgent(
      NodePath.join(managedSettingsDir, ".claude", "agents"),
      "reviewer.md",
      definition("reviewer"),
    );
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "reviewer.md",
      definition("reviewer", "project"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        managedSettingsDir,
        subagentType: "reviewer",
      }),
      "no-memory",
    );
  });

  it("lets a clean project definition shadow a user definition with memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    const configDir = NodePath.join(root, "config");
    writeAgent(NodePath.join(configDir, "agents"), "reader.md", definition("reader", "user"));
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "reader.md", definition("reader"));
    assert.strictEqual(read({ cwd, configDir, subagentType: "reader" }), "no-memory");
  });

  it("refuses a project definition with memory over a clean user definition", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    const configDir = NodePath.join(root, "config");
    writeAgent(NodePath.join(configDir, "agents"), "reader.md", definition("reader"));
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "reader.md",
      definition("reader", "project"),
    );
    assert.strictEqual(read({ cwd, configDir, subagentType: "reader" }), "memory");
  });

  it("does not let a clean project definition hide an --agents definition with memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "reader.md", definition("reader"));
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        launchArgs: inlineAgents({ reader: { memory: "user" } }),
        subagentType: "reader",
      }),
      "memory",
    );
  });

  it("lets a clean --agents definition beat a project definition with memory", () => {
    const root = tempDir();
    const cwd = NodePath.join(root, "project");
    writeAgent(
      NodePath.join(cwd, ".claude", "agents"),
      "reader.md",
      definition("reader", "project"),
    );
    assert.strictEqual(
      read({
        cwd,
        configDir: NodePath.join(root, "config"),
        launchArgs: inlineAgents({ reader: {} }),
        subagentType: "reader",
      }),
      "no-memory",
    );
  });

  it("keeps a managed definition with memory ahead of a clean user definition", () => {
    const root = tempDir();
    const configDir = NodePath.join(root, "config");
    const managedSettingsDir = NodePath.join(root, "managed");
    writeAgent(
      NodePath.join(managedSettingsDir, ".claude", "agents"),
      "reader.md",
      definition("reader", "user"),
    );
    writeAgent(NodePath.join(configDir, "agents"), "reader.md", definition("reader"));
    assert.strictEqual(
      read({
        cwd: NodePath.join(root, "project"),
        configDir,
        managedSettingsDir,
        subagentType: "reader",
      }),
      "memory",
    );
  });

  it("lets a clean managed definition beat an --agents definition with memory", () => {
    const root = tempDir();
    const managedSettingsDir = NodePath.join(root, "managed");
    writeAgent(
      NodePath.join(managedSettingsDir, ".claude", "agents"),
      "reader.md",
      definition("reader"),
    );
    assert.strictEqual(
      read({
        cwd: NodePath.join(root, "project"),
        configDir: NodePath.join(root, "config"),
        managedSettingsDir,
        launchArgs: inlineAgents({ reader: { memory: "user" } }),
        subagentType: "reader",
      }),
      "no-memory",
    );
  });
});
