// The server's one list of what waits on the user across threads. The list is derived on demand
// (attentionDerive.ts); the service adds what the user decided about an item (houston_attention_state),
// caps the snapshot, and publishes a new snapshot when a change could alter it.
import {
  HOUSTON_ATTENTION_DISMISSABLE_KINDS,
  HOUSTON_ATTENTION_LIMITS,
  HoustonAttentionError,
  type HoustonAttentionErrorKind,
  type HoustonAttentionItem,
  type HoustonAttentionSnapshot,
} from "@houston-app/contracts/houston/attention";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { deriveAttention } from "./attentionDerive.ts";

/**
 * A burst of run and request events lands as one snapshot. A person reads the list on a screen, so
 * a quarter of a second behind the thread is not noticed, and a streaming turn recomputes at most
 * four times a second.
 */
const REFRESH_DEBOUNCE = Duration.millis(250);

/**
 * The longest a live subscription waits before checking whether a snooze ended. A snooze is woken
 * at its own end when that comes sooner; the cap only bounds how late a snooze written while the
 * subscription slept is noticed, at one indexed read a minute.
 */
const SNOOZE_CHECK_MAX = Duration.minutes(1);

// The events that can add, remove, move or reword an item: a thread appearing, leaving the list,
// being settled or renamed, a run's status changing, a request opening or closing, and a question
// card being written after its request.
const RELEVANT_EVENTS: ReadonlySet<string> = new Set([
  "thread.created",
  "thread.metadata-updated",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "run.created",
  "run.updated",
  "runtime-request.updated",
  "turn-item.updated",
]);

const DAY_MS = 24 * 60 * 60 * 1000;

export class HoustonAttention extends Context.Service<
  HoustonAttention,
  {
    /** The list now, oldest first and at most the snapshot limit, with snoozed and dismissed items left out. */
    readonly snapshot: Effect.Effect<HoustonAttentionSnapshot, HoustonAttentionError>;
    /** The current snapshot, then a new one each time it changes. */
    readonly subscribe: Stream.Stream<HoustonAttentionSnapshot, HoustonAttentionError>;
    /** Hides an item until `until`; refused for an item that is not on the list or a time out of range. */
    readonly snooze: (input: {
      readonly key: string;
      readonly until: string;
    }) => Effect.Effect<void, HoustonAttentionError>;
    /** Hides a failure for good; every other kind is refused with what to do instead. */
    readonly dismiss: (input: {
      readonly key: string;
    }) => Effect.Effect<void, HoustonAttentionError>;
  }
>()("@houston-app/cli/houston/attention/HoustonAttention") {}

const refuse = (kind: HoustonAttentionErrorKind, operation: string, message: string) =>
  new HoustonAttentionError({ kind, operation, message });

interface StateRow {
  readonly item_key: string;
  readonly kind: string;
  readonly subject_id: string;
  readonly state: "snoozed" | "dismissed";
  readonly snoozed_until: string | null;
}

const subjectOf = (item: HoustonAttentionItem) =>
  item.kind === "failure" ? item.runId : item.requestId;

const snapshotOf = (items: ReadonlyArray<HoustonAttentionItem>): HoustonAttentionSnapshot => {
  const limit = HOUSTON_ATTENTION_LIMITS.items;
  return {
    items: items.slice(0, limit),
    total: items.length,
    limit,
    truncated: items.length > limit,
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* Orchestrator.OrchestratorV2;
  const changed = yield* PubSub.unbounded<void>();

  const derive = deriveAttention.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

  const failed = (operation: string) => (cause: unknown) =>
    Effect.logWarning("attention list read failed", { operation, cause }).pipe(
      Effect.andThen(
        Effect.fail(
          refuse("unavailable", operation, "The attention list could not be read; try again."),
        ),
      ),
    );

  // The rows, among those whose item is not listed now, whose subject still exists: a request
  // still pending, or a failed run that is still its thread's latest executed run. Their item is
  // only hidden by the list's filters (an archived or settled thread) and can come back.
  const subjectsAlive = Effect.fn("attention.subjectsAlive")(function* (
    rows: ReadonlyArray<StateRow>,
  ) {
    const requests = rows.filter((row) => row.kind !== "failure").map((row) => row.subject_id);
    const runs = rows.filter((row) => row.kind === "failure").map((row) => row.subject_id);
    const alive = new Set<string>();
    if (requests.length > 0) {
      const pending = yield* sql<{ readonly id: string }>`
        SELECT runtime_request_id AS id FROM orchestration_v2_projection_runtime_requests
        WHERE runtime_request_id IN ${sql.in(requests)} AND status = 'pending'
      `;
      for (const row of pending) alive.add(row.id);
    }
    if (runs.length > 0) {
      const failed = yield* sql<{ readonly id: string }>`
        SELECT run.run_id AS id FROM orchestration_v2_projection_runs run
        JOIN houston_thread_shell shell ON shell.thread_id = run.thread_id AND shell.deleted = 0
        WHERE run.run_id IN ${sql.in(runs)} AND run.status = 'failed'
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs later
            WHERE later.thread_id = run.thread_id AND later.ordinal > run.ordinal
              AND later.status <> 'queued'
          )
      `;
      for (const row of failed) alive.add(row.id);
    }
    return alive;
  });

  // Every item that exists, with the user's decisions applied; rows whose request was answered or
  // whose run was superseded, and snoozes that have ended, are deleted here, so the table never
  // outgrows what can still come back to the list.
  const readAll = Effect.fn("attention.readAll")(function* () {
    const derived = yield* derive;
    const nowMs = yield* Clock.currentTimeMillis;
    const stored = yield* sql<StateRow>`
      SELECT item_key, kind, subject_id, state, snoozed_until FROM houston_attention_state
    `;
    const exists = new Set(derived.map((item) => item.key));
    const unlisted = stored.filter((row) => !exists.has(row.item_key));
    const alive = unlisted.length > 0 ? yield* subjectsAlive(unlisted) : new Set<string>();
    const hidden = new Set<string>();
    const stale: Array<string> = [];
    for (const row of stored) {
      const snoozeEnded = row.state === "snoozed" && !(Date.parse(row.snoozed_until ?? "") > nowMs);
      const gone = !exists.has(row.item_key) && !alive.has(row.subject_id);
      if (gone || snoozeEnded) stale.push(row.item_key);
      else hidden.add(row.item_key);
    }
    if (stale.length > 0) {
      yield* sql`DELETE FROM houston_attention_state WHERE item_key IN ${sql.in(stale)}`;
    }
    return { all: derived, visible: derived.filter((item) => !hidden.has(item.key)) };
  });

  const snapshot: HoustonAttention["Service"]["snapshot"] = readAll().pipe(
    Effect.map(({ visible }) => snapshotOf(visible)),
    Effect.catch(failed("snapshot")),
  );

  const itemFor = Effect.fn("attention.itemFor")(function* (operation: string, key: string) {
    const { all } = yield* readAll().pipe(Effect.catch(failed(operation)));
    const item = all.find((candidate) => candidate.key === key);
    if (item === undefined) {
      return yield* refuse(
        "not_found",
        operation,
        `No item "${key}" waits on you; it was answered, dismissed or removed. Read the list again.`,
      );
    }
    return item;
  });

  const write = (operation: string, effect: Effect.Effect<unknown, SqlError.SqlError>) =>
    effect.pipe(
      Effect.andThen(PubSub.publish(changed, undefined)),
      Effect.catch(failed(operation)),
      Effect.asVoid,
    );

  const snooze: HoustonAttention["Service"]["snooze"] = Effect.fn("attention.snooze")(function* ({
    key,
    until,
  }) {
    const untilMs = Date.parse(until);
    const nowMs = yield* Clock.currentTimeMillis;
    const maxMs = nowMs + HOUSTON_ATTENTION_LIMITS.snoozeDays * DAY_MS;
    if (!Number.isFinite(untilMs) || untilMs <= nowMs || untilMs > maxMs) {
      return yield* refuse(
        "invalid_snooze",
        "snooze",
        `A snooze must end between now and ${HOUSTON_ATTENTION_LIMITS.snoozeDays} days from now (${iso(maxMs)}); got "${until}".`,
      );
    }
    const item = yield* itemFor("snooze", key);
    const untilIso = iso(untilMs);
    const now = iso(nowMs);
    yield* write(
      "snooze",
      sql`
          INSERT INTO houston_attention_state
            (item_key, kind, subject_id, state, snoozed_until, updated_at)
          VALUES (${item.key}, ${item.kind}, ${subjectOf(item)}, 'snoozed', ${untilIso}, ${now})
          ON CONFLICT (item_key) DO UPDATE SET state = 'snoozed', snoozed_until = excluded.snoozed_until,
            updated_at = excluded.updated_at
        `,
    );
  });

  const dismiss: HoustonAttention["Service"]["dismiss"] = Effect.fn("attention.dismiss")(
    function* ({ key }) {
      const item = yield* itemFor("dismiss", key);
      if (!HOUSTON_ATTENTION_DISMISSABLE_KINDS.includes(item.kind)) {
        return yield* refuse(
          "not_dismissable",
          "dismiss",
          `A ${item.kind} cannot be dismissed (item "${key}"); answer it, skip it or snooze it. Only ${HOUSTON_ATTENTION_DISMISSABLE_KINDS.join(" and ")} items can be dismissed.`,
        );
      }
      const now = iso(yield* Clock.currentTimeMillis);
      yield* write(
        "dismiss",
        sql`
          INSERT INTO houston_attention_state
            (item_key, kind, subject_id, state, snoozed_until, updated_at)
          VALUES (${item.key}, ${item.kind}, ${subjectOf(item)}, 'dismissed', NULL, ${now})
          ON CONFLICT (item_key) DO UPDATE SET state = 'dismissed', snoozed_until = NULL,
            updated_at = excluded.updated_at
        `,
      );
    },
  );

  const subscribe: HoustonAttention["Service"]["subscribe"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribing before the first read keeps a change made while that read runs.
      const local = Stream.fromSubscription(yield* PubSub.subscribe(changed));
      const remote = engine.streamDomainEvents.pipe(
        Stream.filter((event) => RELEVANT_EVENTS.has(event.type)),
        Stream.map(() => undefined),
        // A broken event stream must not end the list; local changes still refresh it.
        Stream.catchCause((cause) =>
          Stream.fromEffect(Effect.logWarning("attention event stream failed", { cause })).pipe(
            Stream.drain,
          ),
        ),
      );
      // A snooze ends without any event, so the subscription wakes at the earliest end itself.
      const snoozeEnds = Stream.fromEffectRepeat(
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          // An ended snooze is swept by the next read, so only snoozes still running are waited on.
          const [next] = yield* sql<{ readonly until: string | null }>`
            SELECT MIN(snoozed_until) AS until FROM houston_attention_state
            WHERE state = 'snoozed' AND snoozed_until > ${iso(nowMs)}
          `.pipe(Effect.orElseSucceed(() => [{ until: null }]));
          const untilMs = Date.parse(next?.until ?? "");
          const capMs = Duration.toMillis(SNOOZE_CHECK_MAX);
          const waitMs = Number.isFinite(untilMs)
            ? Math.min(Math.max(untilMs - nowMs, 0), capMs)
            : capMs;
          yield* Effect.sleep(Duration.millis(waitMs + 1));
          return Number.isFinite(untilMs) && untilMs - nowMs <= capMs;
        }),
      ).pipe(
        Stream.filter((ended) => ended),
        Stream.map(() => undefined),
      );
      return Stream.merge(
        Stream.fromEffect(snapshot),
        Stream.merge(Stream.merge(local, remote), snoozeEnds).pipe(
          Stream.debounce(REFRESH_DEBOUNCE),
          // A refresh that fails keeps the last snapshot; only the first read ends the stream.
          Stream.mapEffect(() =>
            snapshot.pipe(
              Effect.asSome,
              Effect.orElseSucceed(() => Option.none()),
            ),
          ),
          Stream.filter(Option.isSome),
          Stream.map((next) => next.value),
        ),
      ).pipe(Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)));
    }),
  );

  return HoustonAttention.of({ snapshot, subscribe, snooze, dismiss });
});

export const layer = Layer.effect(HoustonAttention, make);
