import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@houston-app/client-runtime/state/threads";
import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@houston-app/contracts";
import { makeThreadProjectionFixture } from "../test-fixtures";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createRunningThreadKeepAliveAtom, createVisibleThreadStateAtom } from "./threads";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

type Status = "running" | "starting" | "preparing" | "queued" | "waiting" | "idle";
function shell(id: string, status: Status | null) {
  return { id: ThreadId.make(id), status: status ?? "idle" } satisfies Pick<
    OrchestrationV2ThreadShell,
    "id" | "status"
  >;
}
function detail(id: string, status: Status, overrides: Partial<EnvironmentThreadState> = {}) {
  const projection = makeThreadProjectionFixture();
  const threadId = ThreadId.make(id);
  const thread = {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs:
      status === "idle"
        ? []
        : [
            {
              id: RunId.make(`run-${id}`),
              threadId,
              ordinal: 1,
              providerInstanceId: projection.thread.providerInstanceId,
              modelSelection: projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make(`message-${id}`),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: projection.updatedAt,
              startedAt: null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
  };
  return AsyncResult.success<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(thread),
    ...overrides,
  });
}

function makeHarness() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const environmentIds = Atom.make<ReadonlyArray<EnvironmentId>>([LOCAL, REMOTE]).pipe(
    Atom.keepAlive,
  );
  const threads = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<ReturnType<typeof shell>>>([]).pipe(Atom.keepAlive),
  );
  const keys = new Set<string>();
  const states = Atom.family((_key: string) =>
    Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
      AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
    ),
  );
  const stateAtom = (environmentId: EnvironmentId, threadId: string) => {
    const key = `${environmentId}:${threadId}`;
    keys.add(key);
    return states(key);
  };
  const keepAlive = createRunningThreadKeepAliveAtom({
    environmentIdsAtom: environmentIds,
    threadsAtom: threads,
    stateAtom,
  });
  registry.mount(keepAlive);
  return {
    registry,
    environmentIds,
    threads,
    stateAtom,
    keepAlive,
    openStreams: () => {
      flush();
      return [...keys].filter((key) => registry.getNodes().has(states(key))).toSorted();
    },
  };
}

describe("createRunningThreadKeepAliveAtom", () => {
  it("keeps running threads open across shell updates and thread view visits", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running"), shell("b", "idle"), shell("c", null)]);
    h.registry.set(h.threads(REMOTE), [shell("d", "starting")]);
    expect(h.openStreams()).toEqual(["local:a", "remote:d"]);

    const live = detail("a", "running");
    h.registry.set(h.stateAtom(LOCAL, "a"), live);
    h.registry.mount(h.stateAtom(LOCAL, "a"))();

    const kept = h.registry.get(h.keepAlive);
    h.registry.set(h.threads(LOCAL), [shell("a", "running"), shell("b", "idle")]);
    expect(h.registry.get(h.keepAlive)).toBe(kept);
    expect(h.openStreams()).toEqual(["local:a", "remote:d"]);
    expect(h.registry.get(h.stateAtom(LOCAL, "a"))).toBe(live);
  });

  it("holds a stopped thread until its own stream is live and shows the stop", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [
      shell("a", "running"),
      shell("b", "running"),
      shell("c", "running"),
    ]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.registry.set(
      h.stateAtom(LOCAL, "c"),
      detail("c", "running", { status: "cached", error: Option.some("Could not sync.") }),
    );

    h.registry.set(h.threads(LOCAL), [shell("a", "idle"), shell("b", "idle"), shell("c", "idle")]);
    expect(h.openStreams()).toEqual(["local:a", "local:b"]);

    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "idle"));
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle", { status: "synchronizing" }));
    expect(h.openStreams()).toEqual(["local:b"]);
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle"));
    expect(h.openStreams()).toEqual([]);
  });

  it("follows environments that connect and go away", () => {
    const h = makeHarness();
    h.registry.set(h.environmentIds, [LOCAL]);
    h.registry.set(h.threads(REMOTE), [shell("d", "running")]);
    expect(h.openStreams()).toEqual([]);

    h.registry.set(h.environmentIds, [LOCAL, REMOTE]);
    expect(h.openStreams()).toEqual(["remote:d"]);

    h.registry.set(h.stateAtom(REMOTE, "d"), detail("d", "running"));
    h.registry.set(h.threads(REMOTE), [shell("d", "idle")]);
    expect(h.openStreams()).toEqual(["remote:d"]);
    h.registry.set(h.environmentIds, [LOCAL]);
    expect(h.openStreams()).toEqual([]);
  });
});

describe("createVisibleThreadStateAtom", () => {
  const threadState = (sequence: number) =>
    AsyncResult.success<EnvironmentThreadState>({ ...EMPTY_ENVIRONMENT_THREAD_STATE, sequence });

  function makeHarness(initialVisible: boolean) {
    const visibleAtom = Atom.writable(
      () => initialVisible,
      (ctx, value: boolean) => ctx.setSelf(value),
    );
    const upstream = Atom.make(threadState(0));
    const visible = createVisibleThreadStateAtom({
      visibleAtom,
      stateAtom: () => upstream,
    });
    const atom = visible(LOCAL, ThreadId.make("a"));
    const registry = AtomRegistry.make();
    return { registry, visibleAtom, upstream, atom };
  }

  it("holds the last value while hidden and takes the latest on show", () => {
    const h = makeHarness(true);
    const seen: Array<AsyncResult.AsyncResult<EnvironmentThreadState>> = [];
    const unmount = h.registry.mount(h.atom);
    const unsubscribe = h.registry.subscribe(h.atom, (value) => seen.push(value));

    const first = h.registry.get(h.atom);
    const second = threadState(1);
    h.registry.set(h.upstream, second);
    expect(h.registry.get(h.atom)).toBe(second);
    expect(seen).toEqual([second]);
    expect(first).not.toBe(second);

    // Hidden: upstream keeps moving (client-runtime state stays current), readers do not.
    h.registry.set(h.visibleAtom, false);
    let latest = second;
    for (let sequence = 2; sequence <= 31; sequence++) {
      latest = threadState(sequence);
      h.registry.set(h.upstream, latest);
    }
    expect(h.registry.get(h.atom)).toBe(second);
    expect(seen).toEqual([second]);

    // Shown: one step to the latest state.
    h.registry.set(h.visibleAtom, true);
    expect(h.registry.get(h.atom)).toBe(latest);
    expect(seen).toEqual([second, latest]);

    unsubscribe();
    unmount();
    h.registry.dispose();
  });

  it("keeps the upstream thread stream mounted while hidden", () => {
    const tasks: Array<() => void> = [];
    const registry = AtomRegistry.make({
      scheduleTask: (task) => {
        tasks.push(task);
        return () => {};
      },
    });
    const settle = () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
    };
    const visibleAtom = Atom.writable(
      () => true,
      (ctx, value: boolean) => ctx.setSelf(value),
    );
    const source = Atom.make(threadState(0));
    let liveSubscriptions = 0;
    let builds = 0;
    const upstream = Atom.make((get) => {
      builds += 1;
      liveSubscriptions += 1;
      get.addFinalizer(() => {
        liveSubscriptions -= 1;
      });
      return get(source);
    }).pipe(Atom.setIdleTTL(0));
    const visible = createVisibleThreadStateAtom({
      visibleAtom,
      stateAtom: () => upstream,
    });
    const atom = visible(LOCAL, ThreadId.make("a"));
    const seen: Array<AsyncResult.AsyncResult<EnvironmentThreadState>> = [];
    const unmount = registry.mount(atom);
    const unsubscribe = registry.subscribe(atom, (value) => seen.push(value));

    const first = threadState(1);
    registry.set(source, first);
    expect(registry.get(atom)).toBe(first);
    settle();
    expect(liveSubscriptions).toBe(1);
    const buildsWhenShown = builds;

    // Hidden: the published value holds, but the upstream stream must stay
    // subscribed and keep applying source updates.
    registry.set(visibleAtom, false);
    settle();
    expect(liveSubscriptions).toBe(1);
    let latest = first;
    for (let sequence = 2; sequence <= 5; sequence++) {
      latest = threadState(sequence);
      registry.set(source, latest);
    }
    settle();
    expect(liveSubscriptions).toBe(1);
    expect(builds).toBeGreaterThan(buildsWhenShown);
    expect(registry.get(atom)).toBe(first);
    expect(seen).toEqual([first]);

    // Shown: one synchronous step to the latest value, no upstream rebuild.
    const buildsWhileHidden = builds;
    registry.set(visibleAtom, true);
    expect(registry.get(atom)).toBe(latest);
    expect(seen).toEqual([first, latest]);
    settle();
    expect(liveSubscriptions).toBe(1);
    expect(builds).toBe(buildsWhileHidden);

    unsubscribe();
    unmount();
    registry.dispose();
  });

  it("returns the current upstream on a first read while hidden, then holds it", () => {
    const h = makeHarness(false);
    const seen: Array<AsyncResult.AsyncResult<EnvironmentThreadState>> = [];
    const seventh = threadState(7);
    const eighth = threadState(8);
    h.registry.set(h.upstream, seventh);

    // A first read while hidden has nothing to hold, so it takes the current value...
    expect(h.registry.get(h.atom)).toBe(seventh);
    const unmount = h.registry.mount(h.atom);
    const unsubscribe = h.registry.subscribe(h.atom, (value) => seen.push(value));
    h.registry.set(h.upstream, eighth);
    // ...and holds that value while upstream moves on.
    expect(h.registry.get(h.atom)).toBe(seventh);
    expect(seen).toHaveLength(0);

    h.registry.set(h.visibleAtom, true);
    expect(h.registry.get(h.atom)).toBe(eighth);
    expect(seen).toEqual([eighth]);

    unsubscribe();
    unmount();
    h.registry.dispose();
  });
});
