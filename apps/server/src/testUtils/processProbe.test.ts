// @effect-diagnostics nodeBuiltinImport:off - the test plays the fixture process over a raw socket.
import * as NodeNet from "node:net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeProcessProbe } from "./processProbe.ts";

it.effect("treats a reset connection from a killed fixture process as its exit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const probe = yield* makeProcessProbe;
      const uncaught: Array<unknown> = [];
      const record = (error: unknown) => {
        uncaught.push(error);
      };
      process.on("uncaughtException", record);
      yield* Effect.addFinalizer(() => Effect.sync(() => process.off("uncaughtException", record)));

      const client = NodeNet.createConnection(probe.port, "127.0.0.1", () => {
        client.write(`${process.pid}\n`);
      });
      client.on("error", () => {});
      expect(yield* probe.started).toBe(process.pid);

      // A process killed on Windows resets its socket instead of closing it.
      client.resetAndDestroy();
      yield* probe.exited;
      // Node emits `error` before `close`, so an unhandled reset has been thrown by now.
      expect(uncaught).toEqual([]);
    }),
  ),
);
