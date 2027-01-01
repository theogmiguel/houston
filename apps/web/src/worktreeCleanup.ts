import type { HoustonWorktreeContents } from "@houston-app/contracts";
import { normalizeProjectPathForComparison } from "@houston-app/shared/path";

import type { Translate } from "./i18n/useT";
import type { ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Threads can store one worktree as `/repo/wt` and `/repo/wt/`, and
  // confirming deletion force-removes the checkout for every thread on it.
  const targetKey = normalizeProjectPathForComparison(targetWorktreePath);
  const isShared = threads.some(
    (thread) =>
      thread.id !== threadId &&
      thread.worktreePath !== null &&
      normalizeProjectPathForComparison(thread.worktreePath) === targetKey,
  );

  return isShared ? null : targetWorktreePath;
}

const BACKSLASH = /\\/g;
const TRAILING_SLASHES = /\/+$/;

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(BACKSLASH, "/").replace(TRAILING_SLASHES, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}

/** The lines of the delete question that say what the worktree holds; null when unread. */
export function describeWorktreeContents(
  t: Translate,
  contents: HoustonWorktreeContents | null,
): string[] {
  if (contents === null) {
    return [t("Its content could not be checked. It may hold work that exists nowhere else.")];
  }
  const { commitsOnNoBranch: commits } = contents;
  const lines = [
    [contents.changed, t("{count} changed file"), t("{count} changed files")] as const,
    [
      contents.untracked,
      t("{count} untracked file or folder"),
      t("{count} untracked files or folders"),
    ] as const,
    [
      contents.ignored,
      t("{count} ignored file or folder"),
      t("{count} ignored files or folders"),
    ] as const,
    [
      contents.nestedRepositories,
      t("{count} nested repository"),
      t("{count} nested repositories"),
    ] as const,
  ].flatMap(([{ count, names }, one, many]) => {
    if (count === 0) return [];
    const label = (count === 1 ? one : many).replace("{count}", String(count));
    const listed = count > names.length ? [...names, "…"] : names;
    return [`• ${label}: ${listed.join(", ")}`];
  });
  if (commits > 0) {
    const label =
      commits === 1 ? t("{count} commit on no branch") : t("{count} commits on no branch");
    lines.push(`• ${label.replace("{count}", String(commits))}`);
  }
  if (lines.length > 0) {
    return [
      t("It holds:"),
      ...lines,
      ...(contents.complete ? [] : [t("Not all of it could be checked.")]),
    ];
  }
  return contents.complete
    ? [t("It holds no uncommitted or ignored files, and no commit outside a branch.")]
    : [t("Its content could not be checked. It may hold work that exists nowhere else.")];
}
