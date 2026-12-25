// The events of one provider update are stored in one transaction. Each recorded session replays
// twice, as its adapter queues it and with every event on its own, and must store the same rows.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { ProviderReplayTranscript } from "@houston-app/contracts";
import type { ProviderAdapterV2Event } from "@houston-app/provider-core/server/ProviderAdapter";
import { materializeReplayTranscriptWorkspace } from "@houston-app/provider-testing/replayTranscript";
import { AcpRegistryOrchestratorReplayHarness } from "../orchestration-v2/Adapters/AcpRegistryAdapterV2.testkit.ts";
import { ClaudeOrchestratorReplayHarness } from "../orchestration-v2/Adapters/ClaudeAdapterV2.testkit.ts";
import { CodexOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import { CursorOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CursorAdapterV2.testkit.ts";
import {
  materializeMuseReplayWorkspace,
  MuseOrchestratorReplayHarness,
} from "../orchestration-v2/Adapters/MuseAdapterV2.testkit.ts";
import { OpenCode2OrchestratorReplayHarness } from "../orchestration-v2/Adapters/OpenCode2AdapterV2.testkit.ts";
import { OpenCodeOrchestratorReplayHarness } from "../orchestration-v2/Adapters/OpenCodeAdapterV2.testkit.ts";
import { PiOrchestratorReplayHarness } from "../orchestration-v2/Adapters/PiAdapterV2.testkit.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  findReplayFixture,
  runReplayFixture,
  type ReplayFixtureRun,
} from "../orchestration-v2/testkit/ProviderReplayFixtures.ts";
import type { OrchestratorV2ProviderReplayHarness } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

type Row = Readonly<Record<string, unknown>>;
type MapEvent = (event: ProviderAdapterV2Event) => ProviderAdapterV2Event;

interface Recording {
  readonly tables: Map<string, ReadonlyArray<Row>>;
  grouped: number;
}

/** Reads every orchestration table once the replay's services closed. */
const recordingDatabase = (recording: Recording) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const names = yield* sql<{ readonly name: string }>`
            SELECT name FROM sqlite_master
            WHERE type = 'table'
              AND (name = 'orchestration_events' OR name LIKE 'orchestration_v2_%')
            ORDER BY name
          `;
          for (const { name } of names) {
            recording.tables.set(name, yield* sql<Row>`SELECT * FROM ${sql(name)}`);
          }
        }).pipe(Effect.orDie),
      );
    }),
  ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

/**
 * Waits until the session hands over no event for 300 scheduler turns, far above the few that
 * storing one takes.
 */
const eventsLanded = (handedOver: () => number) =>
  Effect.gen(function* () {
    for (let quiet = 0, seen = handedOver(); quiet < 300; quiet++) {
      yield* Effect.yieldNow;
      if (handedOver() === seen) continue;
      seen = handedOver();
      quiet = 0;
    }
  });

const withEvents = <Transcript extends ProviderReplayTranscript, Error>(
  harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
  map: MapEvent,
): OrchestratorV2ProviderReplayHarness<Transcript, Error> => ({
  ...harness,
  makeProviderAdapterRegistryLayer: (transcript, options) =>
    Layer.effect(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      Effect.map(Effect.service(ProviderAdapterRegistry.ProviderAdapterRegistryV2), (registry) => ({
        ...registry,
        get: (instanceId) =>
          registry.get(instanceId).pipe(
            Effect.map((adapter) => ({
              ...adapter,
              openSession: (input) =>
                adapter.openSession(input).pipe(
                  Effect.map((runtime) => {
                    let handedOver = 0;
                    const landed = eventsLanded(() => handedOver);
                    return {
                      ...runtime,
                      events: runtime.events.pipe(
                        Stream.map((event) => {
                          handedOver++;
                          return map(event);
                        }),
                      ),
                      // A stop and the session's events are stored by two workers that race. Both
                      // replays must store them in one order, so each waits for the other here.
                      interruptTurn: (stop) =>
                        landed.pipe(
                          Effect.andThen(runtime.interruptTurn(stop)),
                          Effect.tap(() => landed),
                        ),
                    };
                  }),
                ),
            })),
          ),
      })),
    ).pipe(Layer.provide(harness.makeProviderAdapterRegistryLayer(transcript, options))),
});

const CASES = [
  { fixture: "tool_call_read_only", driver: "claudeAgent", harness: "claude" },
  { fixture: "tool_call_read_only_on_request", driver: "codex", harness: "codex" },
  { fixture: "tool_call_read_only", driver: "acpRegistry", harness: "acpRegistry" },
  { fixture: "tool_call_read_only", driver: "cursor", harness: "cursor" },
  { fixture: "simple", driver: "opencode", harness: "opencode" },
  { fixture: "opencode2_tool_call", driver: "opencode", harness: "opencode2" },
  { fixture: "simple", driver: "pi", harness: "pi" },
  { fixture: "simple", driver: "muse", harness: "muse" },
  { fixture: "turn_interrupt_mid_tool", driver: "claudeAgent", harness: "claude" },
  { fixture: "turn_interrupt_mid_tool", driver: "codex", harness: "codex" },
] as const;

const replay = (testCase: (typeof CASES)[number], keepUpdates: boolean) => {
  const recording: Recording = { tables: new Map(), grouped: 0 };
  const map: MapEvent = (event) => {
    if (!("moreInUpdate" in event)) return event;
    recording.grouped++;
    if (keepUpdates) return event;
    const { moreInUpdate: _, ...alone } = event;
    return alone;
  };
  const fixture = findReplayFixture(testCase.fixture)!;
  const run = <Transcript extends ProviderReplayTranscript, Error, WorkspaceError = never>(
    harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
    materializeWorkspace?: ReplayFixtureRun<
      Transcript,
      Error,
      WorkspaceError
    >["materializeWorkspace"],
  ) =>
    runReplayFixture({
      fixtureName: fixture.name,
      buildInput: fixture.buildInput,
      driver: fixture.providers.find(({ driver }) => driver === testCase.driver)!,
      databaseLayer: recordingDatabase(recording),
      harness: withEvents(harness, map),
      ...(materializeWorkspace === undefined ? {} : { materializeWorkspace }),
    }).pipe(Effect.asVoid);
  const replays = {
    claude: () => run(ClaudeOrchestratorReplayHarness),
    codex: () =>
      run(CodexOrchestratorReplayHarness, (transcript, workspace) =>
        Effect.succeed(materializeReplayTranscriptWorkspace(transcript, workspace)),
      ),
    acpRegistry: () => run(AcpRegistryOrchestratorReplayHarness),
    cursor: () => run(CursorOrchestratorReplayHarness),
    opencode: () => run(OpenCodeOrchestratorReplayHarness),
    opencode2: () => run(OpenCode2OrchestratorReplayHarness),
    pi: () => run(PiOrchestratorReplayHarness),
    muse: () => run(MuseOrchestratorReplayHarness, materializeMuseReplayWorkspace),
  };
  return Effect.as(replays[testCase.harness](), recording);
};

/** Drops what two replays of one session never share: random event ids, the folder and the clock. */
const comparable = (rows: ReadonlyArray<Row>) =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([column, value]) => [
        column,
        typeof value === "string"
          ? value
              .replace(/event:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<event>")
              .replace(/houston-orchestrator-v2-[\w.-]+/g, "<workspace>")
              .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>")
          : value,
      ]),
    ),
  );

describe("one write per provider update", () => {
  it.effect.each(CASES)("$fixture/$harness stores the rows separate writes store", (testCase) =>
    Effect.gen(function* () {
      const separate = yield* replay(testCase, false);
      const together = yield* replay(testCase, true);
      assert.isAbove(together.grouped, 0);
      assert.isAbove(together.tables.get("orchestration_events")?.length ?? 0, 20);
      assert.deepStrictEqual([...together.tables.keys()], [...separate.tables.keys()]);
      for (const [name, rows] of together.tables) {
        assert.deepStrictEqual(comparable(rows), comparable(separate.tables.get(name)!), name);
      }
    }),
  );
});
