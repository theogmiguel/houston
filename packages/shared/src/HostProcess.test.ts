import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import * as HostProcess from "./HostProcess.ts";

it.effect("reads the C library without the report's reverse DNS lookups", () =>
  Effect.gen(function* () {
    const diagnostics = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean };
    const setting = diagnostics.excludeNetwork;
    const excluded: boolean[] = [];
    const getReport = vi.spyOn(diagnostics, "getReport").mockImplementation(() => {
      excluded.push(diagnostics.excludeNetwork);
      return { header: { glibcVersionRuntime: "2.41" } };
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => getReport.mockRestore()));

    assert.strictEqual(yield* HostProcess.LinuxLibc, "gnu");
    assert.deepStrictEqual(excluded, [true]);
    assert.strictEqual(diagnostics.excludeNetwork, setting);
  }).pipe(Effect.scoped),
);
