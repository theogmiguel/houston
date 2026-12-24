import { classifyChangedFile } from "@houston-app/shared/changedFileKind";
import type { FileDiffMetadata } from "@pierre/diffs";
import type { PullRequestDiffSide } from "@houston-app/contracts";

/** Only rendered hunks can anchor comments; list others off-diff. */
export function isLineInFileDiff(
  file: FileDiffMetadata,
  side: PullRequestDiffSide,
  line: number,
): boolean {
  return file.hunks.some((hunk) =>
    side === "left"
      ? line >= hunk.deletionStart && line < hunk.deletionStart + hunk.deletionCount
      : line >= hunk.additionStart && line < hunk.additionStart + hunk.additionCount,
  );
}

export type DiffFoldOverride = "expanded" | "folded" | null;

// Past this many changed lines a file is a scroll rather than a read, so it starts folded.
export const PULL_REQUEST_LARGE_FILE_LINES = 500;

/** Whether a file starts folded: read already, written by a tool, or very large. */
export function isFileDiffFoldedByDefault(path: string, changedLines: number, viewed: boolean) {
  return (
    viewed ||
    changedLines > PULL_REQUEST_LARGE_FILE_LINES ||
    classifyChangedFile(path) === "generated"
  );
}

/** The reader's own choice, else what the toolbar last asked for, else the file's default. */
export function isFileDiffCollapsed(
  fileKey: string,
  foldOverride: DiffFoldOverride,
  choices: ReadonlyMap<string, boolean>,
  foldedByDefault: boolean,
): boolean {
  return (
    choices.get(fileKey) ?? (foldOverride === null ? foldedByDefault : foldOverride === "folded")
  );
}

export function setFileDiffFold(
  fileKey: string,
  collapsed: boolean,
  choices: ReadonlyMap<string, boolean>,
): ReadonlyMap<string, boolean> {
  return choices.get(fileKey) === collapsed ? choices : new Map(choices).set(fileKey, collapsed);
}

export function getFileViewedRange<T extends { readonly fileKey: string }>(
  files: ReadonlyArray<T>,
  fileKey: string,
  anchorFileKey: string | null,
): ReadonlyArray<T> {
  const index = files.findIndex((file) => file.fileKey === fileKey);
  if (index === -1) return [];
  const anchorIndex = files.findIndex((file) => file.fileKey === anchorFileKey);
  if (anchorIndex === -1) return files.slice(index, index + 1);
  return files.slice(Math.min(index, anchorIndex), Math.max(index, anchorIndex) + 1);
}
