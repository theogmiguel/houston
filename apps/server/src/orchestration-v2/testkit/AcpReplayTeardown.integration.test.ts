import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ProviderReplayTranscript } from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { KiroOrchestratorReplayHarness } from "../Adapters/KiroAdapterV2.testkit.ts";
import { findReplayFixture, runReplayFixture } from "./ProviderReplayFixtures.ts";

function kiroFixture(name: string) {
  const fixture = findReplayFixture(name);
  assert.isDefined(fixture, `${name} fixture is missing`);
  const driver = fixture.providers.find(
    (provider) => provider.driver === ProviderDriverKind.make("kiro"),
  );
  assert.isDefined(driver, `${name} has no Kiro recording`);
  return { fixture, driver };
}

function corruptCloseSessionId(transcript: ProviderReplayTranscript): ProviderReplayTranscript {
  let changed = false;
  const entries = transcript.entries.map((entry) => {
    if (
      entry.type !== "expect_outbound" ||
      typeof entry.frame !== "object" ||
      entry.frame === null
    ) {
      return entry;
    }
    const frame = entry.frame as Record<string, unknown>;
    if (
      frame.method !== "session/close" ||
      typeof frame.params !== "object" ||
      frame.params === null
    ) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      frame: {
        ...frame,
        params: {
          ...(frame.params as Record<string, unknown>),
          sessionId: "sess_00000000-0000-4000-8000-0000000000ff",
        },
      },
    };
  });
  assert.isTrue(changed, `${transcript.scenario} has no outbound session/close to corrupt`);
  return { ...transcript, entries };
}

function duplicateCloseWithOtherSession(
  transcript: ProviderReplayTranscript,
): ProviderReplayTranscript {
  let changed = false;
  const entries = transcript.entries
    .flatMap((entry) => {
      if (
        entry.type !== "expect_outbound" ||
        typeof entry.frame !== "object" ||
        entry.frame === null
      ) {
        return [entry];
      }
      const frame = entry.frame as Record<string, unknown>;
      if (
        frame.method !== "session/close" ||
        typeof frame.params !== "object" ||
        frame.params === null
      ) {
        return [entry];
      }
      changed = true;
      return [
        {
          ...entry,
          frame: {
            ...frame,
            params: {
              ...(frame.params as Record<string, unknown>),
              sessionId: "sess_00000000-0000-4000-8000-0000000000fe",
            },
          },
        },
        entry,
      ];
    })
    .flatMap((entry) => {
      if (
        entry.type !== "emit_inbound" ||
        typeof entry.frame !== "object" ||
        entry.frame === null
      ) {
        return [entry];
      }
      return (entry.frame as Record<string, unknown>).method === "session/close"
        ? [entry, entry]
        : [entry];
    });
  assert.isTrue(changed, `${transcript.scenario} has no outbound session/close to duplicate`);
  return { ...transcript, entries };
}

function runKiroReplay(
  fixtureName: string,
  transformTranscript: (transcript: ProviderReplayTranscript) => ProviderReplayTranscript,
) {
  const { fixture, driver } = kiroFixture(fixtureName);
  return runReplayFixture({
    fixtureName: fixture.name,
    buildInput: fixture.buildInput,
    driver,
    harness: KiroOrchestratorReplayHarness,
    transformTranscript,
  });
}

describe("ACP replay teardown completeness", () => {
  it.effect("fails a single-process replay when its teardown close does not match", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(runKiroReplay("simple", corruptCloseSessionId));
      assert.isTrue(Exit.isFailure(exit), "replay must fail when teardown frames do not match");
      if (!Exit.isFailure(exit)) return;
      assert.include(Cause.pretty(exit.cause), "ACP replay did not consume all frames for simple");
    }),
  );

  it.effect("does not tolerate a second recorded close in a single-process recording", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(runKiroReplay("simple", duplicateCloseWithOtherSession));
      assert.isTrue(Exit.isFailure(exit), "single-process replay must not skip a close");
      if (!Exit.isFailure(exit)) return;
      assert.include(Cause.pretty(exit.cause), "ACP replay did not consume all frames for simple");
    }),
  );

  it.effect(
    "fails a multi-process replay when its live close matches none of the recorded closes",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          runKiroReplay("kiro_fork_from_turn", corruptCloseSessionId),
        );
        assert.isTrue(Exit.isFailure(exit), "replay must fail when no recorded close matches");
        if (!Exit.isFailure(exit)) return;
        assert.include(
          Cause.pretty(exit.cause),
          "ACP replay did not consume all frames for kiro_fork_from_turn",
        );
      }),
  );
});
