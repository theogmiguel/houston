import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@houston-app/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { createMemoryStorage } from "../lib/storage";
import {
  createThreadFocusHistoryStore,
  initialSwitcherIndex,
  recordThreadFocus,
  selectSwitcherThreads,
  stepSwitcherIndex,
  SWITCHER_MAX_ENTRIES,
  THREAD_FOCUS_HISTORY_STORAGE_KEY,
  useThreadFocusHistoryStore,
} from "./recentThreads";

const ref = (id: string): ScopedThreadRef =>
  scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(id));
const ids = (refs: ReadonlyArray<ScopedThreadRef>) => refs.map((candidate) => candidate.threadId);
const recent = () => ids(useThreadFocusHistoryStore.getState().recent);

describe("thread focus history", () => {
  beforeEach(() => useThreadFocusHistoryStore.setState({ recent: [] }));

  it("keeps the newest focus first and moves a refocused thread to the front", () => {
    for (const id of ["a", "b", "c", "a"]) recordThreadFocus(ref(id));

    expect(recent()).toEqual(["a", "c", "b"]);
  });

  it("keeps a thread of another environment apart from one with the same id", () => {
    recordThreadFocus(ref("a"));
    recordThreadFocus(scopeThreadRef(EnvironmentId.make("remote"), ThreadId.make("a")));

    expect(useThreadFocusHistoryStore.getState().recent).toHaveLength(2);
  });

  it("does not notify when the focused thread is already the newest", () => {
    recordThreadFocus(ref("a"));
    const before = useThreadFocusHistoryStore.getState().recent;
    recordThreadFocus(ref("a"));

    expect(useThreadFocusHistoryStore.getState().recent).toBe(before);
  });
});

describe("switcher selection", () => {
  it("skips threads that cannot be opened and stops at the row limit", () => {
    const history = Array.from({ length: 20 }, (_, index) => ref(`t${index}`));

    const entries = selectSwitcherThreads(history, (candidate) => candidate.threadId !== "t1");

    expect(entries).toHaveLength(SWITCHER_MAX_ENTRIES);
    expect(ids(entries).slice(0, 3)).toEqual(["t0", "t2", "t3"]);
  });

  it("starts below the current thread, and on the newest when none is current", () => {
    const entries = [ref("c"), ref("b"), ref("a")];

    expect(initialSwitcherIndex(entries, ref("c"))).toBe(1);
    expect(initialSwitcherIndex(entries, null)).toBe(0);
    expect(initialSwitcherIndex(entries, ref("x"))).toBe(0);
    expect(initialSwitcherIndex([ref("c")], ref("c"))).toBe(0);
    expect(initialSwitcherIndex([], null)).toBe(0);
  });

  it("starts a backward open on the oldest thread, never on the current one", () => {
    const entries = [ref("c"), ref("b"), ref("a")];
    expect(initialSwitcherIndex(entries, ref("c"), -1)).toBe(2);
    expect(initialSwitcherIndex(entries, null, -1)).toBe(2);
    expect(initialSwitcherIndex([ref("c"), ref("b")], ref("c"), -1)).toBe(1);
    expect(initialSwitcherIndex([ref("c")], ref("c"), -1)).toBe(0);
    expect(initialSwitcherIndex([], null, -1)).toBe(0);
  });

  it("wraps at both ends", () => {
    expect(stepSwitcherIndex(2, 3, 1)).toBe(0);
    expect(stepSwitcherIndex(0, 3, -1)).toBe(2);
    expect(stepSwitcherIndex(0, 0, 1)).toBe(0);
  });
});

describe("persisted focus history", () => {
  const stored = (recent: unknown) => JSON.stringify({ state: { recent }, version: 1 });

  it("restores the history a previous session saved, newest first", () => {
    const storage = createMemoryStorage();
    storage.setItem(THREAD_FOCUS_HISTORY_STORAGE_KEY, stored([ref("c"), ref("b"), ref("a")]));

    const store = createThreadFocusHistoryStore(storage);

    expect(ids(store.getState().recent)).toEqual(["c", "b", "a"]);
  });

  it("writes each focus change so the next session can restore it", () => {
    const storage = createMemoryStorage();
    const first = createThreadFocusHistoryStore(storage);
    first.setState({ recent: [ref("b"), ref("a")] });

    const second = createThreadFocusHistoryStore(storage);

    expect(ids(second.getState().recent)).toEqual(["b", "a"]);
  });

  it("drops malformed and duplicate entries and caps what it restores", () => {
    const storage = createMemoryStorage();
    const many = Array.from({ length: 200 }, (_, index) => ref(`t${index}`));
    storage.setItem(
      THREAD_FOCUS_HISTORY_STORAGE_KEY,
      stored([{ environmentId: 1 }, "x", ref("a"), ref("a"), ...many]),
    );

    const recent = createThreadFocusHistoryStore(storage).getState().recent;

    expect(recent.length).toBeLessThanOrEqual(64);
    expect(ids(recent).slice(0, 2)).toEqual(["a", "t0"]);
    expect(new Set(ids(recent)).size).toBe(recent.length);
  });

  it("starts empty from unreadable storage", () => {
    const storage = createMemoryStorage();
    storage.setItem(THREAD_FOCUS_HISTORY_STORAGE_KEY, "{not json");

    expect(createThreadFocusHistoryStore(storage).getState().recent).toEqual([]);
  });

  it("restored threads that can no longer be opened stay out of the switcher list", () => {
    const storage = createMemoryStorage();
    storage.setItem(THREAD_FOCUS_HISTORY_STORAGE_KEY, stored([ref("gone"), ref("b"), ref("a")]));
    const { recent } = createThreadFocusHistoryStore(storage).getState();

    const entries = selectSwitcherThreads(recent, (candidate) => candidate.threadId !== "gone");

    expect(ids(entries)).toEqual(["b", "a"]);
  });
});
