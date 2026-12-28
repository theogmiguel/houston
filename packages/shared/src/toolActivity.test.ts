import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  commandDescription,
  dynamicToolSurface,
  fileChangeOperation,
  mergeToolActivityData,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("keeps a command description only when it says something", () => {
    expect(commandDescription({ description: "Run the tests" })).toEqual({
      description: "Run the tests",
    });
    for (const input of [{ description: "  " }, { description: 7 }, {}, null, "ls"]) {
      expect(commandDescription(input)).toEqual({});
    }
  });

  it.each([
    [{ operation: "create" }, "create"],
    [{ operation: "edit", changes: [{ operation: "add", path: "a.ts" }] }, "create"],
    [{ changes: [{ operation: "update", path: "a.ts" }] }, "edit"],
    [{ changes: [{ operation: "update", path: "b.ts", oldPath: "a.ts" }] }, "move"],
    [{ changes: [{ operation: "deleted", path: "a.ts" }] }, "delete"],
    [
      {
        changes: [
          { operation: "add", path: "a.ts" },
          { operation: "add", path: "b.ts" },
        ],
      },
      undefined,
    ],
    [{}, undefined],
  ])("reads what one file change did from %j", (fields, operation) => {
    expect(fileChangeOperation({ type: "file_change", fileName: "a.ts", ...fields } as never)).toBe(
      operation,
    );
  });

  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("classifies Claude search tools ahead of their broad file-read request kind", () => {
    for (const toolName of ["Glob", "Grep", "LS"]) {
      expect(classifyToolActivity({ requestKind: "file-read", data: { toolName } })).toBe("search");
    }
    expect(classifyToolActivity({ requestKind: "file-read", data: { toolName: "Read" } })).toBe(
      "read",
    );
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("recognizes computer-use REPL calls before result metadata exists", () => {
    expect(dynamicToolSurface("cua_repl.js", {})).toBe("computer");
    for (const name of ["node_repl.js", "js"]) {
      expect(dynamicToolSurface(name, { code: "await sky.get_app_state(app);" })).toBe("computer");
      expect(dynamicToolSurface(name, { code: "const sky = await import('@oai/sky');" })).toBe(
        "computer",
      );
      expect(dynamicToolSurface(name, { code: "await fs.readFile(path);" })).toBeUndefined();
    }
    expect(dynamicToolSurface("github.js", { code: "await sky.click(app);" })).toBeUndefined();
  });
});
