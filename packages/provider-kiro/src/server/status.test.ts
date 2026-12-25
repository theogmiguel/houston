import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { KiroSettings } from "../settings.ts";
import { buildInitialKiroProviderSnapshot } from "./status.ts";

const decodeSettings = Schema.decodeUnknownSync(KiroSettings);

describe("Kiro snapshot auto-update refusal", () => {
  it.effect("carries the Kiro-specific refusal whether or not Kiro is enabled", () =>
    Effect.gen(function* () {
      const expected =
        "auto-update unsupported: kiro (Kiro updates itself in the background and its `update` command only reports)";
      for (const enabled of [true, false]) {
        const snapshot = yield* buildInitialKiroProviderSnapshot(decodeSettings({ enabled }));
        assert.equal(snapshot.versionAdvisory?.autoUpdateRefusal, expected);
      }
    }),
  );
});
