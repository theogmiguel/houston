import type { FileDiffMetadata } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import {
  getFileViewedRange,
  isFileDiffCollapsed,
  isFileDiffFoldedByDefault,
  isLineInFileDiff,
  PULL_REQUEST_LARGE_FILE_LINES,
  setFileDiffFold,
} from "./pullRequestDiff.logic";

function fileWithHunks(
  hunks: ReadonlyArray<{
    deletionStart: number;
    deletionCount: number;
    additionStart: number;
    additionCount: number;
  }>,
): FileDiffMetadata {
  return { name: "src/app.ts", hunks } as unknown as FileDiffMetadata;
}

describe("isLineInFileDiff", () => {
  const file = fileWithHunks([
    { deletionStart: 10, deletionCount: 3, additionStart: 10, additionCount: 5 },
    { deletionStart: 40, deletionCount: 0, additionStart: 42, additionCount: 2 },
  ]);

  it("includes the first line of a hunk and excludes the one past its last", () => {
    expect(isLineInFileDiff(file, "right", 10)).toBe(true);
    expect(isLineInFileDiff(file, "right", 14)).toBe(true);
    expect(isLineInFileDiff(file, "right", 15)).toBe(false);
    expect(isLineInFileDiff(file, "left", 9)).toBe(false);
    expect(isLineInFileDiff(file, "left", 12)).toBe(true);
    expect(isLineInFileDiff(file, "left", 13)).toBe(false);
  });

  it("keeps the two sides apart, since one line number means two lines", () => {
    expect(isLineInFileDiff(file, "right", 43)).toBe(true);
    expect(isLineInFileDiff(file, "left", 40)).toBe(false);
  });
});

describe("isFileDiffCollapsed", () => {
  // regression: #9174 a reader's fold must survive new slices
  it("keeps a file the reader folded closed as the next slice arrives", () => {
    const choices = new Map([["b.ts", true]]);
    expect(isFileDiffCollapsed("b.ts", null, choices, false)).toBe(true);
    expect(isFileDiffCollapsed("c.ts", null, choices, false)).toBe(false);
  });

  it("lets the toolbar override a file's default and the reader override the toolbar", () => {
    expect(isFileDiffCollapsed("a.ts", "expanded", new Map(), true)).toBe(false);
    expect(isFileDiffCollapsed("a.ts", "folded", new Map(), false)).toBe(true);
    expect(isFileDiffCollapsed("a.ts", "folded", new Map([["a.ts", false]]), false)).toBe(false);
  });
});

describe("isFileDiffFoldedByDefault", () => {
  it("opens ordinary files and folds viewed, generated and very large ones", () => {
    expect(isFileDiffFoldedByDefault("src/a.ts", 20, false)).toBe(false);
    expect(isFileDiffFoldedByDefault("src/a.ts", 20, true)).toBe(true);
    expect(isFileDiffFoldedByDefault("pnpm-lock.yaml", 20, false)).toBe(true);
    expect(isFileDiffFoldedByDefault("src/a.ts", PULL_REQUEST_LARGE_FILE_LINES + 1, false)).toBe(
      true,
    );
  });
});

describe("setFileDiffFold", () => {
  it("returns the same map when the choice is unchanged", () => {
    const choices = new Map([["a.ts", true]]);
    expect(setFileDiffFold("a.ts", true, choices)).toBe(choices);
    expect(setFileDiffFold("a.ts", false, choices).get("a.ts")).toBe(false);
  });
});

describe("getFileViewedRange", () => {
  const files = ["c.ts", "a.ts", "b.ts", "d.ts"].map((fileKey) => ({ fileKey }));

  it("includes both endpoints in displayed order in either direction", () => {
    expect(getFileViewedRange(files, "b.ts", "c.ts")).toEqual(files.slice(0, 3));
    expect(getFileViewedRange(files, "c.ts", "b.ts")).toEqual(files.slice(0, 3));
    expect(getFileViewedRange(files, "a.ts", "a.ts")).toEqual([files[1]]);
  });

  it("changes only the clicked file without a current anchor", () => {
    expect(getFileViewedRange(files, "a.ts", null)).toEqual([files[1]]);
    expect(getFileViewedRange(files, "a.ts", "removed.ts")).toEqual([files[1]]);
    expect(getFileViewedRange(files, "removed.ts", "a.ts")).toEqual([]);
  });
});
