// The retention pass's rules, one criterion at a time, against an in-memory database.
import type { ServerSettings } from "@houston-app/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Settings from "../serverSettings.ts";
import {
  headCodePoints,
  layer,
  layerTest,
  tailCodePoints,
  ThreadOutputRetention,
  trimCommandOutput,
  trimCommandPayload,
  trimNote,
} from "./threadOutputRetention.ts";

const AT = "2026-01-01T00:00:00.000Z";
const NOW = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");
const NOW_MS = DateTime.toEpochMillis(NOW);
const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
const daysAgo = (days: number) => iso(NOW_MS - days * 86_400_000);

const serviceLayer = (trimOutputAfterDays: number | null) =>
  layerTest.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        Settings.layerTest({ storageCleanup: { trimOutputAfterDays } }),
      ),
    ),
  );

interface ThreadSeed {
  readonly id: string;
  readonly parentId?: string;
  readonly rootId?: string;
  readonly relationship?: "subagent" | "fork" | null;
  readonly sideChat?: boolean;
  readonly settledAt?: string | null;
  readonly settledOverride?: "settled" | "active" | null;
  readonly pinnedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
}

const insertThread = (seed: ThreadSeed) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
        default_provider, provider_instance_id, runtime_mode, interaction_mode, created_at,
        updated_at, archived_at, deleted_at, payload_json)
      VALUES (${seed.id}, 'project', ${seed.id}, 'codex', 'codex', 'full-access', 'default',
        ${AT}, ${AT}, ${seed.archivedAt ?? null}, ${seed.deletedAt ?? null},
        ${JSON.stringify({
          updatedAt: AT,
          lineage: {
            rootThreadId: seed.rootId ?? seed.id,
            parentThreadId: seed.parentId ?? null,
            relationshipToParent: seed.relationship ?? null,
            ...(seed.sideChat ? { sideChat: true } : {}),
          },
          settledOverride: seed.settledOverride ?? null,
          settledAt: seed.settledAt ?? null,
          pinnedAt: seed.pinnedAt ?? null,
          ...(seed.archivedAt === undefined || seed.archivedAt === null
            ? {}
            : { archivedAt: seed.archivedAt }),
        })})
    `,
  );

const commandPayload = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly ordinal?: number;
  readonly status?: string;
  readonly output?: string;
  readonly input?: string;
  readonly exitCode?: number;
  readonly title?: string | null;
}) => ({
  id: input.id,
  threadId: input.threadId,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: input.ordinal ?? 1,
  status: input.status ?? "completed",
  title: input.title ?? "Command",
  startedAt: AT,
  completedAt: AT,
  updatedAt: AT,
  type: "command_execution",
  input: input.input ?? "pnpm test",
  ...(input.output === undefined ? {} : { output: input.output }),
  ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
});

const insertItem = (input: {
  readonly id: string;
  readonly threadId: string;
  readonly type?: "command_execution" | "dynamic_tool" | "user_message";
  readonly status?: string;
  readonly ordinal?: number;
  readonly payload: unknown;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, node_id,
        provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at,
        payload_json)
      VALUES (${input.id}, ${input.threadId}, NULL, NULL, NULL, NULL, NULL, ${input.ordinal ?? 1},
        ${input.type ?? "command_execution"}, ${input.status ?? "completed"}, ${AT},
        ${JSON.stringify(input.payload)})
    `,
  );

const readPayload = (itemId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${itemId}
    `,
  ).pipe(Effect.map((rows) => rows[0]!.payload_json));

const readState = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{
    readonly total_items: number;
    readonly total_bytes_saved: number;
    readonly total_output_bytes: number;
    readonly last_run_at: string | null;
  }>`SELECT total_items, total_bytes_saved, total_output_bytes, last_run_at
    FROM houston_thread_output_retention_state`,
);

const runPass = Effect.flatMap(ThreadOutputRetention, (service) => service.runNow());
const runPassBefore = (beforeBatch: Effect.Effect<void>) =>
  Effect.flatMap(ThreadOutputRetention, (service) => service.runNow(beforeBatch));
// 2048 characters kept at each end of a 20,000-byte ASCII output, plus the note.
const SAVED_20K = 20_000 - 4_096 - Buffer.byteLength(trimNote(20_000, 4_096));

const withClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  TestClock.setTime(NOW_MS).pipe(Effect.andThen(effect));

// Lets forked fibers run until they block (on a clock sleep, a stream or the database).
const flushFibers = Effect.gen(function* () {
  for (let index = 0; index < 20; index += 1) {
    yield* Effect.yieldNow;
  }
});

describe("trimCommandOutput", () => {
  it("trims only output over 8192 bytes", () => {
    assert.isNull(trimCommandOutput("a".repeat(8_192)));
    const trimmed = trimCommandOutput("a".repeat(8_193));
    assert.isNotNull(trimmed);
    assert.strictEqual(trimmed.originalBytes, 8_193);
  });

  it("keeps 2048 characters at each end and counts the bytes actually kept", () => {
    const output = "x".repeat(1024 * 1024);
    const trimmed = trimCommandOutput(output)!;
    assert.strictEqual(trimmed.originalBytes, 1_048_576);
    assert.include(trimmed.output, "[output trimmed: was 1048576 bytes, removed 1044480 bytes]");
    assert.isTrue(trimmed.output.startsWith("x".repeat(2_048)));
    assert.isTrue(trimmed.output.endsWith("x".repeat(2_048)));
  });

  it("cuts at code-point boundaries and keeps an astral character whole", () => {
    const emoji = "\u{1F600}";
    assert.strictEqual(headCodePoints(`a${emoji}b`, 2), `a${emoji}`);
    assert.strictEqual(tailCodePoints(`b${emoji}a`, 2), `${emoji}a`);
    const output = `${"a".repeat(2_047)}${emoji}${"b".repeat(6_000)}${emoji}${"c".repeat(3_000)}`;
    const trimmed = trimCommandOutput(output)!;
    const keptBytes = Buffer.byteLength(
      headCodePoints(output, 2_048) + tailCodePoints(output, 2_048),
      "utf8",
    );
    assert.include(
      trimmed.output,
      `[output trimmed: was ${Buffer.byteLength(output)} bytes, removed ${Buffer.byteLength(output) - keptBytes} bytes]`,
    );
    assert.notInclude(trimmed.output, "\uFFFD");
    // No lone surrogate: every code unit pairs as it did in the source.
    assert.isFalse(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u.test(trimmed.output));
  });

  it("leaves short multi-byte output whole instead of duplicating its middle", () => {
    // Over the byte threshold but at most head + tail code points: the cut would overlap.
    for (const output of ["中".repeat(3_000), "😀".repeat(2_100)]) {
      assert.isAbove(Buffer.byteLength(output), 8_192);
      assert.isNull(trimCommandOutput(output));
    }
    // One code point over head + tail: the cut removes only 4 bytes, less than the note adds,
    // so the saved-bytes refusal is the only thing leaving it whole.
    assert.isNull(trimCommandOutput("😀".repeat(4_097)));
  });

  it("trims an envelope per field and changes nothing when no field is over 4096 characters", () => {
    const envelope = (stdout: string, stderr: string) =>
      JSON.stringify({ stdout, stderr, interrupted: false });
    const both = trimCommandOutput(envelope("o".repeat(6 * 1024), "e".repeat(6 * 1024)))!;
    const parsed = JSON.parse(both.output) as { stdout: string; stderr: string };
    assert.include(parsed.stdout, "[output trimmed:");
    assert.include(parsed.stderr, "[output trimmed:");
    const one = trimCommandOutput(envelope("o".repeat(8 * 1024), "e".repeat(100)))!;
    const oneParsed = JSON.parse(one.output) as { stdout: string; stderr: string };
    assert.include(oneParsed.stdout, "[output trimmed:");
    assert.strictEqual(oneParsed.stderr, "e".repeat(100));
    // Over 8192 serialized bytes, no field over 4096 characters: unchanged.
    const escaped = "\n".repeat(4_000);
    assert.isAbove(Buffer.byteLength(envelope(escaped, escaped)), 8_192);
    assert.isNull(trimCommandOutput(envelope(escaped, escaped)));
  });
});

describe("the retention pass", () => {
  it.effect("trims nothing and rewrites nothing while the setting is off", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
          }),
        });
        const before = yield* readPayload("item");
        assert.deepEqual(yield* runPass, { itemsTrimmed: 0, bytesSaved: 0 });
        assert.strictEqual(yield* readPayload("item"), before);
        assert.deepEqual((yield* readState)[0]?.total_items, 0);
      }).pipe(Effect.provide(serviceLayer(null))),
    ),
  );

  it.effect("trims a settled thread's old command output and keeps the rest of the item", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(31),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
            exitCode: 2,
            title: "Tests",
            input: "pnpm test",
          }),
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
        const stored = JSON.parse(yield* readPayload("item")) as Record<string, unknown>;
        assert.strictEqual(stored.type, "command_execution");
        assert.strictEqual(stored.exitCode, 2);
        assert.strictEqual(stored.title, "Tests");
        assert.strictEqual(stored.input, "pnpm test");
        assert.deepEqual(stored.outputTrimmed, {
          originalBytes: 20_000,
          trimmedAt: iso(NOW_MS),
        });
        assert.include(stored.output as string, "[output trimmed: was 20000 bytes");
        assert.deepEqual((yield* readState)[0], {
          total_items: 1,
          total_bytes_saved: SAVED_20K,
          total_output_bytes: 20_000,
          last_run_at: iso(NOW_MS),
        });
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("leaves a thread at the cutoff, unsettled, archived, deleted or pinned alone", () =>
    withClock(
      Effect.gen(function* () {
        const seeds: ReadonlyArray<ThreadSeed> = [
          { id: "exactly", settledAt: daysAgo(30), settledOverride: "settled" },
          { id: "unsettled", settledAt: daysAgo(60), settledOverride: "active" },
          { id: "no-time", settledOverride: "settled" },
          {
            id: "archived",
            settledAt: daysAgo(60),
            settledOverride: "settled",
            archivedAt: AT,
          },
          {
            id: "deleted",
            settledAt: daysAgo(60),
            settledOverride: "settled",
            deletedAt: AT,
          },
          {
            id: "pinned",
            settledAt: daysAgo(60),
            settledOverride: "settled",
            pinnedAt: AT,
          },
        ];
        for (const seed of seeds) {
          yield* insertThread(seed);
          yield* insertItem({
            id: seed.id,
            threadId: seed.id,
            payload: commandPayload({
              id: seed.id,
              threadId: seed.id,
              output: "x".repeat(20_000),
            }),
          });
        }
        assert.deepEqual(yield* runPass, { itemsTrimmed: 0, bytesSaved: 0 });
        for (const seed of seeds) {
          assert.notInclude(yield* readPayload(seed.id), "outputTrimmed", seed.id);
        }
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("trims settled children through their owner and protects them with it", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "owner",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertThread({
          id: "child",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        yield* insertThread({
          id: "grandchild",
          parentId: "child",
          rootId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(40),
        });
        // A child needs no age of its own: its owner's settlement is what the user controls.
        yield* insertThread({
          id: "recent-child",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(1),
        });
        yield* insertThread({
          id: "active-child",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
          settledOverride: "active",
        });
        yield* insertThread({
          id: "side-chat",
          parentId: "owner",
          sideChat: true,
          settledAt: daysAgo(50),
        });
        // A fork is listed: its subagent is protected by the fork, not by the fork's source.
        yield* insertThread({
          id: "source",
          settledAt: daysAgo(90),
          settledOverride: "settled",
        });
        yield* insertThread({
          id: "fork",
          parentId: "source",
          rootId: "source",
          relationship: "fork",
          settledAt: daysAgo(10),
          settledOverride: "settled",
        });
        yield* insertThread({
          id: "fork-subagent",
          parentId: "fork",
          rootId: "source",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        // An eligible fork keeps its own subagent even when the fork's source is unsettled.
        yield* insertThread({
          id: "unsettled-source",
          settledAt: daysAgo(90),
          settledOverride: "active",
        });
        yield* insertThread({
          id: "eligible-fork",
          parentId: "unsettled-source",
          rootId: "unsettled-source",
          relationship: "fork",
          settledAt: daysAgo(40),
          settledOverride: "settled",
        });
        yield* insertThread({
          id: "eligible-fork-sub",
          parentId: "eligible-fork",
          rootId: "unsettled-source",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        // Pinning or unsettling the owner protects its children.
        yield* insertThread({
          id: "pinned-owner",
          settledAt: daysAgo(60),
          settledOverride: "settled",
          pinnedAt: AT,
        });
        yield* insertThread({
          id: "pinned-owner-child",
          parentId: "pinned-owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        yield* insertThread({
          id: "unsettled-owner",
          settledAt: daysAgo(60),
          settledOverride: "active",
        });
        yield* insertThread({
          id: "unsettled-owner-child",
          parentId: "unsettled-owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        const ids = [
          "owner",
          "child",
          "grandchild",
          "recent-child",
          "active-child",
          "side-chat",
          "source",
          "fork",
          "fork-subagent",
          "unsettled-source",
          "eligible-fork",
          "eligible-fork-sub",
          "pinned-owner",
          "pinned-owner-child",
          "unsettled-owner",
          "unsettled-owner-child",
        ];
        for (const id of ids) {
          yield* insertItem({
            id,
            threadId: id,
            payload: commandPayload({ id, threadId: id, output: "x".repeat(20_000) }),
          });
        }
        yield* runPass;
        for (const id of [
          "owner",
          "child",
          "grandchild",
          "recent-child",
          "side-chat",
          "source",
          "eligible-fork",
          "eligible-fork-sub",
        ]) {
          assert.include(yield* readPayload(id), "outputTrimmed", id);
        }
        for (const id of [
          "active-child",
          "fork",
          "fork-subagent",
          "pinned-owner",
          "pinned-owner-child",
          "unsettled-owner",
          "unsettled-owner-child",
        ]) {
          assert.notInclude(yield* readPayload(id), "outputTrimmed", id);
        }
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("trims a child that settles after its owner was examined", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "owner",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertThread({
          id: "child",
          parentId: "owner",
          relationship: "subagent",
          settledAt: null,
        });
        for (const id of ["owner", "child"]) {
          yield* insertItem({
            id,
            threadId: id,
            payload: commandPayload({ id, threadId: id, output: "x".repeat(20_000) }),
          });
        }
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
        // The owner is recorded; the child settles later, backdated, and must still be read.
        yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.settledAt', ${daysAgo(40)})
            WHERE thread_id = 'child'
          `,
        );
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
        assert.include(yield* readPayload("child"), "outputTrimmed");
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("does not trim through an archived or deleted subagent to its child", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "owner",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        // An archived intermediate subagent stops the walk: its settled child stays whole.
        yield* insertThread({
          id: "archived-mid",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
          archivedAt: AT,
        });
        yield* insertThread({
          id: "archived-mid-child",
          parentId: "archived-mid",
          relationship: "subagent",
          settledAt: daysAgo(40),
        });
        // Same for a deleted intermediate, one level deeper.
        yield* insertThread({
          id: "deleted-mid",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        yield* insertThread({
          id: "deleted-deep",
          parentId: "deleted-mid",
          relationship: "subagent",
          settledAt: daysAgo(45),
          deletedAt: AT,
        });
        yield* insertThread({
          id: "deleted-deep-child",
          parentId: "deleted-deep",
          relationship: "subagent",
          settledAt: daysAgo(40),
        });
        // A child of a live intermediate still trims through it.
        yield* insertThread({
          id: "live-mid",
          parentId: "owner",
          relationship: "subagent",
          settledAt: daysAgo(50),
        });
        yield* insertThread({
          id: "live-mid-child",
          parentId: "live-mid",
          relationship: "subagent",
          settledAt: daysAgo(40),
        });
        for (const id of [
          "owner",
          "archived-mid",
          "archived-mid-child",
          "deleted-mid",
          "deleted-deep",
          "deleted-deep-child",
          "live-mid",
          "live-mid-child",
        ]) {
          yield* insertItem({
            id,
            threadId: id,
            payload: commandPayload({ id, threadId: id, output: "x".repeat(20_000) }),
          });
        }
        yield* runPass;
        for (const id of ["owner", "deleted-mid", "live-mid", "live-mid-child"]) {
          assert.include(yield* readPayload(id), "outputTrimmed", id);
        }
        for (const id of ["archived-mid", "archived-mid-child", "deleted-deep-child"]) {
          assert.notInclude(yield* readPayload(id), "outputTrimmed", id);
        }
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("stops trimming when the setting is turned off during a pass", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
          }),
        });
        const settings = yield* Settings.ServerSettingsService;
        const off = settings
          .updateSettings({ storageCleanup: { trimOutputAfterDays: null } })
          .pipe(Effect.orDie, Effect.asVoid);
        assert.deepEqual(yield* runPassBefore(off), { itemsTrimmed: 0, bytesSaved: 0 });
        assert.notInclude(yield* readPayload("item"), "outputTrimmed");
        assert.deepEqual((yield* readState)[0]?.total_items, 0);
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("stops when the retention window changes mid-pass", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(40),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
          }),
        });
        const settings = yield* Settings.ServerSettingsService;
        const longer = settings
          .updateSettings({ storageCleanup: { trimOutputAfterDays: 60 } })
          .pipe(Effect.orDie, Effect.asVoid);
        // 40 days is past a 30-day cutoff but not a 60-day one: the old cutoff must not finish.
        assert.deepEqual(yield* runPassBefore(longer), { itemsTrimmed: 0, bytesSaved: 0 });
        assert.notInclude(yield* readPayload("item"), "outputTrimmed");
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("leaves a non-terminal command alone", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        for (const status of ["running", "pending", "waiting", "idle"]) {
          yield* insertItem({
            id: status,
            threadId: "root",
            status,
            payload: commandPayload({
              id: status,
              threadId: "root",
              status,
              output: "x".repeat(20_000),
            }),
          });
        }
        yield* runPass;
        for (const status of ["running", "pending", "waiting", "idle"]) {
          assert.notInclude(yield* readPayload(status), "outputTrimmed", status);
        }
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("records a thread whose tools were examined though only commands are trimmed", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "tool",
          threadId: "root",
          type: "dynamic_tool",
          payload: {
            id: "tool",
            threadId: "root",
            type: "dynamic_tool",
            output: "y".repeat(20_000),
          },
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 0, bytesSaved: 0 });
        // Recorded: a second pass reads nothing and still trims nothing.
        assert.deepEqual(yield* runPass, { itemsTrimmed: 0, bytesSaved: 0 });
        assert.strictEqual(
          yield* readPayload("tool"),
          JSON.stringify({
            id: "tool",
            threadId: "root",
            type: "dynamic_tool",
            output: "y".repeat(20_000),
          }),
        );
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("records an examined thread and reads it again only after it settles again", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
          }),
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 0, bytesSaved: 0 });
        // A later settle changes settled_at, so the record no longer matches.
        yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.settledAt', ${daysAgo(45)})
            WHERE thread_id = 'root'
          `,
        );
        yield* insertItem({
          id: "late",
          threadId: "root",
          ordinal: 2,
          payload: commandPayload({
            id: "late",
            threadId: "root",
            ordinal: 2,
            output: "y".repeat(20_000),
          }),
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect("reads a thread again when its examined record is from an older version", () =>
    withClock(
      Effect.gen(function* () {
        yield* insertThread({
          id: "root",
          settledAt: daysAgo(60),
          settledOverride: "settled",
        });
        yield* insertItem({
          id: "item",
          threadId: "root",
          payload: commandPayload({
            id: "item",
            threadId: "root",
            output: "x".repeat(20_000),
          }),
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
        // A later slice bumps the version; the record then no longer covers the thread.
        yield* Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            UPDATE houston_thread_output_retention_scanned SET version = 0 WHERE thread_id = 'root'
          `,
        );
        yield* insertItem({
          id: "late",
          threadId: "root",
          ordinal: 2,
          payload: commandPayload({
            id: "late",
            threadId: "root",
            ordinal: 2,
            output: "y".repeat(20_000),
          }),
        });
        assert.deepEqual(yield* runPass, { itemsTrimmed: 1, bytesSaved: SAVED_20K });
      }).pipe(Effect.provide(serviceLayer(30))),
    ),
  );

  it.effect(
    "the scheduled loop waits a minute after the setting is switched on, even when the six-hourly pass falls inside it",
    () =>
      TestClock.setTime(NOW_MS).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const changes = yield* PubSub.unbounded<ServerSettings>();
            const daysRef = yield* Ref.make<number | null>(null);
            const snapshot = (days: number | null) =>
              ({
                storageCleanup: { trimOutputAfterDays: days },
              }) as unknown as ServerSettings;
            const settingsService = {
              getSettings: Ref.get(daysRef).pipe(Effect.map(snapshot)),
              subscribeChanges: PubSub.subscribe(changes).pipe(
                Effect.map((subscription) => Stream.fromSubscription(subscription)),
              ),
            } as unknown as Settings.ServerSettingsService["Service"];
            const switchDays = (days: number | null) =>
              Ref.set(daysRef, days).pipe(Effect.andThen(PubSub.publish(changes, snapshot(days))));
            yield* Effect.scoped(
              Effect.gen(function* () {
                yield* insertThread({
                  id: "root",
                  settledAt: daysAgo(60),
                  settledOverride: "settled",
                });
                yield* insertItem({
                  id: "item",
                  threadId: "root",
                  payload: commandPayload({
                    id: "item",
                    threadId: "root",
                    output: "x".repeat(20_000),
                  }),
                });
                yield* flushFibers;
                // The first scheduled pass runs one minute in, while the setting is still off.
                yield* TestClock.adjust(Duration.minutes(1));
                assert.notInclude(yield* readPayload("item"), "outputTrimmed");
                // Land 30 seconds before the six-hourly pass: the spaced interval runs from
                // the first pass's completion, then the repeated effect sleeps its minute again.
                yield* TestClock.adjust(Duration.hours(6));
                yield* TestClock.adjust(Duration.seconds(30));
                yield* switchDays(30);
                yield* flushFibers;
                // The change-triggered pass waits its minute: nothing trims yet.
                yield* TestClock.adjust(Duration.seconds(29));
                assert.notInclude(yield* readPayload("item"), "outputTrimmed");
                // The six-hourly pass falls here, 30 seconds after the switch-on: it must
                // skip too, so switching off inside the minute still prevents every trim.
                yield* TestClock.adjust(Duration.seconds(1));
                assert.notInclude(yield* readPayload("item"), "outputTrimmed");
                // One minute after the switch-on the change-triggered pass trims.
                yield* TestClock.adjust(Duration.seconds(31));
                assert.include(yield* readPayload("item"), "outputTrimmed");
              }).pipe(
                Effect.provide(layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
                Effect.provideService(Settings.ServerSettingsService, settingsService),
              ),
            );
          }),
        ),
      ),
  );

  it.effect("keeps the failure state when the failure text is in the removed middle", () =>
    withClock(
      Effect.gen(function* () {
        const output = `${"progress\n".repeat(600)}ENOENT: no such file or directory${"tail\n".repeat(2_000)}`;
        const decision = trimCommandPayload(
          JSON.stringify(commandPayload({ id: "item", threadId: "root", output })),
          iso(NOW_MS),
        );
        assert.strictEqual(decision.kind, "trimmed");
        const stored = JSON.parse(
          (decision as { readonly payloadJson: string }).payloadJson,
        ) as Record<string, unknown>;
        assert.strictEqual(stored.outputIndicatesFailure, true);
        // The kept head no longer carries the failure text.
        assert.notInclude((stored.output as string).slice(0, 2_048), "ENOENT");
        // The verdict is the untrimmed head's, always a boolean: failure text that only the
        // kept tail carries must not flip the command.
        const clean = trimCommandPayload(
          JSON.stringify(
            commandPayload({
              id: "clean",
              threadId: "root",
              output: `${"a".repeat(40_000)}ENOENT: no such file or directory`,
            }),
          ),
          iso(NOW_MS),
        );
        assert.strictEqual(clean.kind, "trimmed");
        assert.strictEqual(
          (
            JSON.parse((clean as { readonly payloadJson: string }).payloadJson) as Record<
              string,
              unknown
            >
          ).outputIndicatesFailure,
          false,
        );
      }),
    ),
  );
});
