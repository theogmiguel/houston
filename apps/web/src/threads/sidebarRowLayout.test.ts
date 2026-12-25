import { describe, expect, it } from "vite-plus/test";

import {
  insertSidebarRowSpacer,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  resolveSidebarRowLines,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  SIDEBAR_ROW_ITEMS,
  storedSidebarRowLayout,
  withoutSidebarRowItem,
  type SidebarRowLayout,
} from "./sidebarRowLayout.ts";

const ids = (tokens: ReadonlyArray<{ id: string }> | null) => tokens?.map((token) => token.id);
const LINES = ["top", "middle", "bottom", "hidden"] as const;
const VISIBLE_LINES = ["top", "middle", "bottom"] as const;

describe("thread row lines", () => {
  const layout = resolveSidebarRowLayout({
    top: ["projectName", "spacer"],
    middle: ["title"],
    bottom: ["branch", "spacer", "agents"],
  });
  const resolve = (hasBranch: boolean, keepLines: ReadonlyArray<"middle" | "bottom"> = []) =>
    resolveSidebarRowLines({
      lines: layout,
      titleLine: "middle",
      keepLines,
      hasContent: (token) => token.id === "title" || (token.id === "branch" && hasBranch),
    });

  it("folds a line with only agents and spacers, and moves its agents to the title's line", () => {
    const lines = resolve(false);
    expect(lines.bottom).toBeNull();
    expect(ids(lines.middle)).toEqual(["title", "agents"]);
    expect(ids(resolve(true).bottom)?.slice(0, 3)).toEqual(["branch", "spacer", "agents"]);
  });

  it("keeps a kept line with items, a spacer included, but never one with nothing on it", () => {
    expect(resolve(false, ["bottom"]).bottom).not.toBeNull();
    const empty = resolveSidebarRowLines({
      lines: { ...layout, bottom: [] },
      titleLine: "middle",
      keepLines: ["bottom"],
      hasContent: () => true,
    });
    expect(empty.bottom).toBeNull();
    const spacerOnly = {
      ...layout,
      bottom: [{ id: "spacer" as const, form: null, key: "spacer-9" }],
    };
    const hasContent = () => false;
    expect(
      resolveSidebarRowLines({
        lines: spacerOnly,
        titleLine: "middle",
        keepLines: ["bottom"],
        hasContent,
      }).bottom,
    ).not.toBeNull();
    expect(
      resolveSidebarRowLines({ lines: spacerOnly, titleLine: "middle", keepLines: [], hasContent })
        .bottom,
    ).toBeNull();
  });
});

describe("stored thread row layouts", () => {
  it.each([
    {
      name: "unknown ids, junk, and bad forms",
      stored: { top: ["", ":", "bogus", "branch:bogus"] },
    },
    { name: "duplicates", stored: { top: ["title", "time"], bottom: ["title", "time", "time"] } },
    { name: "a hidden title", stored: { hidden: ["title", "spacer"], keep: ["top", "hidden"] } },
  ])("tolerates $name and fills in what it never mentions", ({ stored }) => {
    const layout = resolveSidebarRowLayout(stored);
    const placed = LINES.flatMap((line) => layout[line]).filter((token) => token.id !== "spacer");
    expect(placed.map((token) => token.id).toSorted()).toEqual(
      SIDEBAR_ROW_ITEMS.map((item) => item.id)
        .filter((id) => id !== "spacer")
        .toSorted(),
    );
    expect(layout.hidden.map((token) => token.id)).not.toContain("title");
    expect(layout.keepLines).toEqual([]);
    expect(resolveSidebarRowLayout(storedSidebarRowLayout(layout))).toEqual(layout);
  });
});

// Mulberry32: seeded, so a failure reproduces from its iteration.
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("layout edits", () => {
  const defaults = undefined;
  it("keep every item once, the title visible, and survive a save after any edit sequence", () => {
    const next = random(42);
    const pick = <T>(values: ReadonlyArray<T>) => values[Math.floor(next() * values.length)]!;
    for (let run = 0; run < 60; run++) {
      let layout: SidebarRowLayout = resolveSidebarRowLayout({}, defaults);
      for (let step = 0; step < 20; step++) {
        const keys = LINES.flatMap((line) => layout[line].map((token) => token.key));
        const index = pick([0, 1, 3, Number.POSITIVE_INFINITY]);
        layout = pick([
          () => moveSidebarRowToken(layout, pick(keys), pick(LINES), index),
          () => setSidebarRowTokenForm(layout, pick(keys), pick(["wide", "compact"] as const)),
          () => {
            // Both settings screens toggle both lines together.
            const kept = next() < 0.5;
            return setSidebarRowLineKept(
              setSidebarRowLineKept(layout, "middle", kept),
              "bottom",
              kept,
            );
          },
          () => insertSidebarRowSpacer(layout, pick(VISIBLE_LINES), index).layout,
          () => withoutSidebarRowItem(layout, pick(SIDEBAR_ROW_ITEMS).id),
        ])();
        const tokens = LINES.flatMap((line) => layout[line]);
        const keysAfter = tokens.map((token) => token.key);
        expect(new Set(keysAfter).size, `run ${run} step ${step}`).toBe(keysAfter.length);
        expect(tokens.filter((token) => token.id !== "spacer")).toHaveLength(
          SIDEBAR_ROW_ITEMS.length - 1,
        );
        expect(ids(layout.hidden)).not.toContain("title");
        expect(ids(layout.hidden)).not.toContain("spacer");
        const saved = storedSidebarRowLayout(layout, defaults);
        const reloaded = resolveSidebarRowLayout(saved, defaults);
        expect(storedSidebarRowLayout(reloaded, defaults), `run ${run} step ${step}`).toEqual(
          saved,
        );
      }
    }
  });
});

describe("item forms", () => {
  it("saves a changed form, and keeps an unchanged layout saved as empty", () => {
    const layout = resolveSidebarRowLayout({});
    expect(storedSidebarRowLayout(layout)).toEqual({});
    const stored = storedSidebarRowLayout(setSidebarRowTokenForm(layout, "environment", "compact"));
    expect(stored.hidden).toContain("environment:compact");
    expect(resolveSidebarRowLayout(stored).hidden.find((t) => t.id === "environment")?.form).toBe(
      "compact",
    );
  });

  it("reads a stored project name without a form as always shown", () => {
    const layout = resolveSidebarRowLayout({ top: ["projectName"], middle: ["title"] });
    expect(layout.top[0]).toMatchObject({ id: "projectName", form: "always" });
  });
});

describe("the default layout", () => {
  const written = (tokens: ReadonlyArray<{ id: string; form: string | null }>) =>
    tokens.map((t) => (t.form ? `${t.id}:${t.form}` : t.id));

  it("leads with a wrapping title over one line of facts, with no line kept empty", () => {
    const layout = resolveSidebarRowLayout({});
    expect(written(layout.top)).toEqual(["title:wrap"]);
    expect(layout.middle).toEqual([]);
    expect(written(layout.bottom)).toEqual([
      "projectName:mixed",
      "pullRequest",
      "branch:wide",
      "spacer",
      "subagents",
      "time",
    ]);
    expect(ids(layout.hidden)).toEqual(["environment", "tags", "terminals", "issues", "agents"]);
    expect(layout.keepLines).toEqual([]);
  });

  it("leaves a saved layout where it was, items it never mentions included", () => {
    const layout = resolveSidebarRowLayout({
      top: ["time"],
      middle: ["title"],
      bottom: ["branch"],
    });
    expect(ids(layout.top)).toEqual(["time", "projectName"]);
    expect(ids(layout.bottom)).toEqual([
      "branch",
      "tags",
      "terminals",
      "environment",
      "subagents",
      "pullRequest",
      "agents",
    ]);
    expect(ids(layout.hidden)).toEqual(["issues"]);
  });

  it("hides the items an older setting turned off only while no layout is stored", () => {
    const hidden = ["branch", "pullRequest", "subagents"] as const;
    const unstored = resolveSidebarRowLayout({}, undefined, hidden);
    expect(ids(unstored.hidden)).toEqual(expect.arrayContaining([...hidden]));
    expect(ids(unstored.bottom)).toEqual(["projectName", "spacer", "time"]);
    const stored = resolveSidebarRowLayout(
      { top: ["time"], middle: ["title"], bottom: ["branch"], hidden: [] },
      undefined,
      hidden,
    );
    expect(ids(stored.bottom)).toContain("branch");
  });

  it("collapses empty lines once a layout is stored without keep", () => {
    const layout = resolveSidebarRowLayout({ top: ["time"], middle: ["title"], bottom: [] });
    expect(layout.keepLines).toEqual([]);
    expect(
      setSidebarRowLineKept(setSidebarRowLineKept(layout, "middle", true), "bottom", true)
        .keepLines,
    ).toEqual(["middle", "bottom"]);
  });
});
