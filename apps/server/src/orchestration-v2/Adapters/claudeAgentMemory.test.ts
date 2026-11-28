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
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
        subagentType: "proof-memory",
      }),
      "memory",
    );
  });

  it("reads a user definition that sets memory", () => {
    const root = tempDir();
    const homeDir = NodePath.join(root, "home");
    writeAgent(
      NodePath.join(homeDir, ".claude", "agents"),
      "remember.md",
      definition("remember", "user"),
    );
    assert.strictEqual(
      readClaudeAgentDefinition({
        cwd: NodePath.join(root, "project"),
        homeDir,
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
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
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
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
        subagentType: "reader",
      }),
      "no-memory",
    );
  });

  it("shows Claude's built-in types to have no memory of their own", () => {
    const root = tempDir();
    for (const subagentType of ["general-purpose", "Explore", "Plan", "fork"]) {
      assert.strictEqual(
        readClaudeAgentDefinition({
          cwd: NodePath.join(root, "project"),
          homeDir: NodePath.join(root, "home"),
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
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
        subagentType: "some-plugin-agent",
      }),
      "cannot-read",
    );
    writeAgent(NodePath.join(cwd, ".claude", "agents"), "broken.md", "You are a broken agent.");
    assert.strictEqual(
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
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
      readClaudeAgentDefinition({
        cwd,
        homeDir: NodePath.join(root, "home"),
        subagentType: "general-purpose",
      }),
      "memory",
    );
  });
});
