import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  type AcpReplayTranscript,
  makeAcpReplayCompletenessAssertion,
} from "./AcpAdapterV2.testkit.ts";

const transcript: AcpReplayTranscript = {
  provider: ProviderDriverKind.make("kiro"),
  protocol: "acp.ndjson-jsonrpc",
  version: "1",
  scenario: "teardown-check",
  entries: [
    { type: "expect_outbound", frame: { kind: "request", method: "initialize" } },
    { type: "emit_inbound", frame: { kind: "response", method: "initialize", result: {} } },
    { type: "runtime_exit", status: "success" },
  ],
};

function assertStatus(status: {
  readonly cursor: number;
  readonly total: number;
  readonly failure?: unknown;
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "houston-acp-replay-completeness-",
    });
    const statusPath = path.join(directory, "status.json");
    yield* fileSystem.writeFileString(statusPath, JSON.stringify(status));
    return yield* makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

describe("ACP replay completeness assertion", () => {
  it.effect("accepts a transcript with every frame consumed and no failure", () =>
    assertStatus({ cursor: 3, total: 3 }),
  );

  it.effect("rejects a status that records a replay failure", () =>
    Effect.gen(function* () {
      const error = yield* assertStatus({
        cursor: 3,
        total: 3,
        failure: { detail: "Unexpected outbound ACP frame" },
      }).pipe(Effect.flip);
      assert.equal(error._tag, "AcpTransportError");
      assert.include(error.message, "ACP replay did not consume all frames for teardown-check");
    }),
  );

  it.effect("rejects a status whose cursor did not reach the end of the transcript", () =>
    Effect.gen(function* () {
      const error = yield* assertStatus({ cursor: 2, total: 3 }).pipe(Effect.flip);
      assert.equal(error._tag, "AcpTransportError");
      assert.include(error.message, "ACP replay did not consume all frames for teardown-check");
    }),
  );
});
