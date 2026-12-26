// @effect-diagnostics nodeBuiltinImport:off - Effect FileSystem lists names without their
// types and follows links on stat.
// The files a task folder holds beside its repositories' worktrees, which exist nowhere else.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import { removeEmptyDirectory } from "../../vcs/removeEmptyDirectory.ts";

const NAME_LIMIT = 5;

/**
 * The first few files and links anywhere below `root`, relative to it, leaving out the `skip`
 * folders. A longer list ends in "…". A folder that cannot be read fails, so nobody takes it
 * for empty.
 */
const readTaskFolderFiles = async (root: string, skip: ReadonlyArray<string>) => {
  const skipped = new Set(skip.map((folder) => NodePath.resolve(folder)));
  const files: string[] = [];
  const pending = [NodePath.resolve(root)];
  while (pending.length > 0 && files.length <= NAME_LIMIT) {
    const folder = pending.shift()!;
    const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    for (const entry of entries) {
      const target = NodePath.join(folder, entry.name);
      if (skipped.has(target)) continue;
      if (entry.isDirectory()) pending.push(target);
      else files.push(NodePath.relative(root, target).split(NodePath.sep).join("/"));
    }
  }
  return files.length > NAME_LIMIT ? [...files.slice(0, NAME_LIMIT), "…"] : files;
};

export const listTaskFolderFiles = Effect.fn("TaskFolderFiles.list")(
  (root: string, skip: ReadonlyArray<string> = []) =>
    Effect.tryPromise(() => readTaskFolderFiles(root, skip)),
);

/** Removes the empty folders below and including `root`; anything else in them stays. */
// Untraced: one span per folder of a tree would bury the sweep that calls it.
export const removeEmptyFolders: (root: string) => Effect.Effect<void, Cause.UnknownError> =
  Effect.fnUntraced(function* (root) {
    const entries = yield* Effect.tryPromise(() => NodeFSP.readdir(root, { withFileTypes: true }));
    for (const entry of entries) {
      if (entry.isDirectory()) yield* removeEmptyFolders(NodePath.join(root, entry.name));
    }
    yield* removeEmptyDirectory(root);
  });
