import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@houston-app/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  initialSwitcherIndex,
  recordThreadFocus,
  selectSwitcherThreads,
  stepSwitcherIndex,
  SWITCHER_MAX_ENTRIES,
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
