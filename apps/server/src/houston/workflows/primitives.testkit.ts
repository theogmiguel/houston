// Fakes and a harness for tests of workflow primitives: a real engine on a temporary database,
// with Houston, the trackers and the agents replaced, and a test clock that stands still until
// the test moves it.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type AgentUsage,
  WorkflowAgentError,
  WorkflowAgents,
} from "../../workflows/WorkflowAgents.ts";
import * as WorkflowEngine from "../../workflows/WorkflowEngine.ts";
import { WorkflowForge } from "../../workflows/WorkflowForge.ts";
import type { WorkflowDefinition } from "../../workflows/workflow.ts";
import type * as Workflows from "../../workflows/Workflows.ts";
import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";
import { type FileState, resolveWatchable } from "./fileWatch.ts";
import * as HookTokens from "./hookTokens.ts";
import {
  type HoustonPullRequestAddress,
  type MergeQueuePosition,
  type ThreadState,
  type ThreadUntil,
  WorkflowHouston,
  WorkflowHoustonError,
} from "./houstonServices.ts";
import { createWorkflowTables } from "./migration.ts";

/** Houston's threads, project folders and merge queue, as a test sets them up and reads them. */
export const fakeHouston = Effect.gen(function* () {
  const threads = new Map<
    string,
    { holds: Set<ThreadUntil>; since: Partial<Record<ThreadUntil, string>> }
  >();
  const threadChanges = yield* PubSub.unbounded<string>();
  const queueChanges = yield* PubSub.unbounded<string>();
  const queue = new Map<string, MergeQueuePosition>();
  const roots: Array<string> = [];
  // Folders of worktrees Houston made for the registered projects.
  const worktrees: Array<string> = [];
  const sent: Array<{ threadId: string; key: string; text: string; mode: string }> = [];
  const interrupted: Array<{ threadId: string; key: string; reason: string }> = [];
  // What the turn a send started cost, by the run id the send returned; a turn not listed reports none.
  const turnUsages = new Map<string, AgentUsage>();
  const counts = { reads: 0, subscriptions: 0, fileSubscriptions: 0, queueSubscriptions: 0 };
  // Opened by the first read, file subscription and queue subscription, for a test to await.
  const first = {
    read: yield* Latch.make(false),
    fileSubscription: yield* Latch.make(false),
    queueSubscription: yield* Latch.make(false),
  };
  const files = new Map<string, FileState>();
  const fileChanges = yield* PubSub.unbounded<string>();
  const nowIso = () => DateTime.formatIso(DateTime.makeUnsafe(0));
  const stateOf = (threadId: string): ThreadState => {
    const thread = threads.get(threadId);
    return thread === undefined
      ? { threadId, holds: ["deleted"], since: { deleted: nowIso() } }
      : { threadId, holds: [...thread.holds], since: { ...thread.since } };
  };
  const read = (threadId: string) =>
    Effect.suspend(() => {
      counts.reads++;
      first.read.openUnsafe();
      return Effect.succeed(stateOf(threadId));
    });
  const keyOf = (pr: HoustonPullRequestAddress) => `${pr.project}/${pr.repository}#${pr.number}`;
  const enqueued: Array<HoustonPullRequestAddress> = [];
  const queueRefusal: { reason?: string } = {};
  // While a reason is set the source fails with it when subscribed to, as a store that cannot be read does.
  const failures: { thread?: string; file?: string; queue?: string } = {};
  const positionOf = (pr: HoustonPullRequestAddress) => queue.get(keyOf(pr)) ?? "removed";
  const service = WorkflowHouston.of({
    threads: {
      read,
      states: (threadId) =>
        Stream.unwrap(
          Effect.gen(function* () {
            if (failures.thread !== undefined) {
              return Stream.fail(new WorkflowHoustonError({ reason: failures.thread }));
            }
            // Subscribed before the first look, as the real source does, so no change is missed.
            const events = yield* PubSub.subscribe(threadChanges);
            counts.subscriptions++;
            return Stream.concat(
              Stream.fromEffect(read(threadId)),
              Stream.fromSubscription(events).pipe(
                Stream.filter((changed) => changed === threadId),
                Stream.mapEffect(() => read(threadId)),
              ),
            );
          }),
        ),
      send: (input) =>
        Effect.sync(() => {
          if (!sent.some((one) => one.key === input.key)) sent.push(input);
          return { runId: `run-${sent.length}` };
        }),
      turnUsage: (input) =>
        Effect.sync(
          () => turnUsages.get(input.runId) ?? { status: "unavailable" as const, totalTokens: 0 },
        ),
      interrupt: (input) =>
        Effect.sync(() => {
          interrupted.push(input);
          return "stopped" as const;
        }),
    },
    projectRoots: Effect.sync(() => [...roots]),
    files: {
      resolve: (path) =>
        resolveWatchable(roots, path, (target) =>
          Effect.succeed(
            // Below a folder by either separator, so the fake holds on Windows as well.
            worktrees.some(
              (folder) =>
                target === folder ||
                (target.startsWith(folder) && ["/", "\\"].includes(target[folder.length] ?? "")),
            ),
          ),
        ),
      stat: (path) => Effect.sync(() => files.get(path) ?? { exists: false, modifiedMs: null }),
      states: (path) =>
        Stream.unwrap(
          Effect.gen(function* () {
            if (failures.file !== undefined) {
              return Stream.fail(new WorkflowHoustonError({ reason: failures.file }));
            }
            const events = yield* PubSub.subscribe(fileChanges);
            counts.fileSubscriptions++;
            first.fileSubscription.openUnsafe();
            const read = Effect.sync(() => files.get(path) ?? { exists: false, modifiedMs: null });
            return Stream.concat(
              Stream.fromEffect(read),
              Stream.fromSubscription(events).pipe(
                Stream.filter((changed) => changed === path),
                Stream.mapEffect(() => read),
              ),
            );
          }),
        ),
    },
    mergeQueue: {
      enqueue: (pr) =>
        Effect.suspend(() => {
          if (queueRefusal.reason !== undefined) {
            return Effect.fail(new WorkflowHoustonError({ reason: queueRefusal.reason }));
          }
          enqueued.push(pr);
          if (!queue.has(keyOf(pr))) queue.set(keyOf(pr), "queued");
          return Effect.void;
        }),
      positions: (pr) =>
        Stream.unwrap(
          Effect.map(PubSub.subscribe(queueChanges), (events) => {
            if (failures.queue !== undefined) {
              return Stream.fail(new WorkflowHoustonError({ reason: failures.queue }));
            }
            counts.queueSubscriptions++;
            first.queueSubscription.openUnsafe();
            return Stream.concat(
              Stream.sync(() => positionOf(pr)),
              Stream.fromSubscription(events).pipe(
                Stream.filter((changed) => changed === keyOf(pr)),
                Stream.map(() => positionOf(pr)),
              ),
            );
          }),
        ),
    },
  });
  return {
    service,
    sent,
    turnUsages,
    interrupted,
    counts,
    roots,
    /** Worktrees Houston made for registered projects: a file inside one may be watched. */
    worktrees,
    /** Puts a thread in a state, as the orchestration events would report it. */
    set: (
      threadId: string,
      holds: ReadonlyArray<ThreadUntil>,
      at: string = nowIso(),
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        threads.set(threadId, {
          holds: new Set(holds),
          since: Object.fromEntries(holds.map((one) => [one, at])),
        });
        yield* PubSub.publish(threadChanges, threadId);
      }),
    /** Sets what a file is, as the file system watcher would report it. */
    setFile: (path: string, state: FileState): Effect.Effect<void> =>
      Effect.gen(function* () {
        files.set(path, state);
        yield* PubSub.publish(fileChanges, path);
      }),
    /** Removes a thread, which is then deleted as far as anyone can tell. */
    remove: (threadId: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        threads.delete(threadId);
        yield* PubSub.publish(threadChanges, threadId);
      }),
    /** Each resolves once the first read, file subscription or queue subscription has happened. */
    first: {
      read: first.read.await,
      fileSubscription: first.fileSubscription.await,
      queueSubscription: first.queueSubscription.await,
    },
    /** The pull requests workflows put in the queue, in order. */
    enqueued,
    /** While `reason` is set the queue refuses every pull request with it. */
    queueRefusal,
    /** While one is set, subscribing to that source fails with it: its store cannot be read. */
    failures,
    /** Moves a pull request in the queue, as the queue's events would report it. */
    setQueue: (pr: HoustonPullRequestAddress, position: MergeQueuePosition): Effect.Effect<void> =>
      Effect.gen(function* () {
        queue.set(keyOf(pr), position);
        yield* PubSub.publish(queueChanges, keyOf(pr));
      }),
  };
});
export type FakeHouston = Effect.Success<typeof fakeHouston>;

/** Agents that are never used: a test that waits on state starts none, and this proves it. */
export const countingAgents = () => {
  const calls = { start: 0, result: 0, interrupt: 0 };
  const refuse = (what: "start" | "result") =>
    Effect.suspend(() => {
      calls[what]++;
      return Effect.fail(new WorkflowAgentError({ reason: "no agents in this test" }));
    });
  return {
    calls,
    service: WorkflowAgents.of({
      start: Effect.fn("countingAgents.start")(() => refuse("start")),
      result: Effect.fn("countingAgents.result")(() => refuse("result")),
      interrupt: Effect.fn("countingAgents.interrupt")(function* () {
        calls.interrupt++;
        return "ended" as const;
      }),
    }),
  };
};

/**
 * A real engine on a database file of its own. `boot` runs `use` on a server built from
 * `definitions`; calling it again with the same harness is that server after a restart.
 */
export const primitivesHarness = Effect.fnUntraced(function* (input: {
  readonly definitions: ReadonlyArray<WorkflowDefinition>;
  readonly houston?: FakeHouston | undefined;
  readonly agents?: WorkflowAgents["Service"] | undefined;
  readonly forge?: WorkflowForge["Service"] | undefined;
  /** More services the engine may find: a primitive's own source. */
  readonly extra?: Layer.Layer<never> | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-workflows-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(createWorkflowTables, database);
  const memory = HoustonSecrets.makeMemory();
  const secretStore = HoustonSecrets.layerMemory(memory);
  const agents = countingAgents();
  const { unavailable } = yield* Effect.promise(() => import("../../workflows/WorkflowForge.ts"));
  const engineOf = (registered: ReadonlyArray<WorkflowDefinition>) =>
    WorkflowEngine.layer(registered).pipe(
      Layer.provide(Layer.succeed(WorkflowAgents, input.agents ?? agents.service)),
      Layer.provide(Layer.succeed(WorkflowForge, input.forge ?? unavailable)),
      Layer.provide(
        input.houston === undefined
          ? Layer.empty
          : Layer.succeed(WorkflowHouston, input.houston.service),
      ),
      Layer.provide(input.extra ?? Layer.empty),
      Layer.provide(HookTokens.layer.pipe(Layer.provide(secretStore))),
      Layer.provide(database),
      Layer.provide(NodeCrypto.layer),
    );
  // The engine's sleeps run on this clock, which runs while `clock` is open; a test closes it to hold
  // time still while it looks.
  const clock = yield* Latch.make(true);
  const boot = <A, E>(
    use: Effect.Effect<A, E, Workflows.Workflows>,
    registered: ReadonlyArray<WorkflowDefinition> = input.definitions,
  ) =>
    Effect.raceFirst(
      Effect.scoped(Effect.provide(use, engineOf(registered))),
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  return { boot, agents, clock, database, memory };
});
