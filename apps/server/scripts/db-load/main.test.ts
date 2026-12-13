// @effect-diagnostics nodeBuiltinImport:off - spawns the documented entry point in a fresh process.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { describe, expect, it } from "@effect/vitest";

// Module evaluation happens before the entry handles a command, so an unknown command proves
// the whole graph loaded with no import-order workaround (it used to die evaluating the graph).
describe("db-load entry point", () => {
  it("starts in a fresh process with no import-order workaround", () => {
    const child = NodeChildProcess.spawnSync(
      process.execPath,
      [NodeURL.fileURLToPath(new URL("./main.ts", import.meta.url)), "__import_cycle_probe__"],
      { encoding: "utf8" },
    );
    const output = `${child.stdout ?? ""}${child.stderr ?? ""}`;
    expect(child.error).toBeUndefined();
    expect(output).not.toContain("Cannot access 'layerCliConfig' before initialization");
    expect(output).toContain('Unknown command "__import_cycle_probe__"');
    expect(child.status).not.toBe(0);
  });
});
