// @effect-diagnostics nodeBuiltinImport:off - Effect FileSystem lists names without their
// types, so walking would stat every entry.
// Work in a checkout that `git status` does not report: edits to files flagged
// skip-worktree or assume-unchanged, and repositories inside untracked or ignored folders.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";

type Execute = GitVcsDriver.GitVcsDriver["Service"]["execute"];

/** Flagged files whose content is compared; a sparse checkout flags files that are not on disk. */
const FLAGGED_LIMIT = 2_000;
const HASH_BATCH = 50;
const FOLDERS_AT_ONCE = 32;
/** Folders read while looking for nested repositories; large build outputs have many. */
const FOLDER_LIMIT = 200_000;
const INDEX_OUTPUT_BYTES = 16 * 1024 * 1024;
const TRAILING_SLASHES = /\/+$/;
const INSTALLED_FOLDER = /(^|\/)node_modules$/;

/**
 * Tracked files hidden from `git status` whose content differs from the index. Tools set the
 * flags without editing, so the flag alone never counts.
 */
export const findHiddenEdits = Effect.fn("UnseenWork.findHiddenEdits")(function* (
  execute: Execute,
  cwd: string,
) {
  const git = (args: ReadonlyArray<string>) =>
    execute({
      operation: "UnseenWork.findHiddenEdits",
      cwd,
      args: ["--literal-pathspecs", ...args],
      maxOutputBytes: INDEX_OUTPUT_BYTES,
    });
  const listed = yield* git(["ls-files", "-v", "-z"]);
  // A lowercase tag is assume-unchanged, `S` is skip-worktree.
  const flagged = listed.stdout
    .split("\0")
    .filter(
      (record) => record !== "" && (record[0] === "S" || record[0] !== record[0]!.toUpperCase()),
    )
    .map((record) => record.slice(2));
  const present = yield* Effect.promise(async () => {
    const files: string[] = [];
    for (const file of flagged) {
      const stat = await NodeFSP.lstat(NodePath.join(cwd, file)).catch(() => null);
      if (stat?.isFile()) files.push(file);
      if (files.length > FLAGGED_LIMIT) break;
    }
    return files;
  });
  let complete = !listed.stdoutTruncated && present.length <= FLAGGED_LIMIT;
  const paths: string[] = [];
  for (let start = 0; start < Math.min(present.length, FLAGGED_LIMIT); start += HASH_BATCH) {
    const batch = present.slice(start, start + HASH_BATCH);
    const staged = yield* git(["ls-files", "-s", "-z", "--", ...batch]);
    const indexed = new Map(
      staged.stdout
        .split("\0")
        .filter(Boolean)
        .map((record) => {
          const tab = record.indexOf("\t");
          return [record.slice(tab + 1), record.slice(0, tab).split(" ")[1]] as const;
        }),
    );
    const hashed = (yield* git(["hash-object", "--", ...batch])).stdout.split("\n");
    const differing = batch.filter((file, index) => hashed[index]?.trim() !== indexed.get(file));
    if (differing.length === 0) continue;
    // Converting line endings can differ from a blob that holds these very bytes.
    const raw = (yield* git(["hash-object", "--no-filters", "--", ...differing])).stdout.split(
      "\n",
    );
    paths.push(...differing.filter((file, index) => raw[index]?.trim() !== indexed.get(file)));
  }
  return { paths, complete };
});

export interface NestedRepository {
  /** Relative to the checkout, with forward slashes. */
  readonly path: string;
  /** False for a `.git` file: a linked worktree or submodule whose history lives elsewhere. */
  readonly ownsHistory: boolean;
}

/**
 * Repositories at or below the given untracked and ignored folders. Links are not followed, and
 * `node_modules` is skipped: its content is installed, not written by hand.
 */
const walkForRepositories = async (cwd: string, folders: ReadonlyArray<string>) => {
  const repositories: NestedRepository[] = [];
  const pending = folders
    .map((folder) => folder.replace(TRAILING_SLASHES, ""))
    .filter((folder) => folder !== "" && !INSTALLED_FOLDER.test(folder));
  let read = 0;
  let complete = true;
  const visit = async (folder: string) => {
    const entries = await NodeFSP.readdir(NodePath.join(cwd, folder), {
      withFileTypes: true,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") complete = false;
      return [];
    });
    const git = entries.find((entry) => entry.name === ".git");
    if (git !== undefined) {
      repositories.push({ path: folder, ownsHistory: git.isDirectory() });
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "node_modules") {
        pending.push(`${folder}/${entry.name}`);
      }
    }
  };
  while (pending.length > 0) {
    const batch = pending.splice(-FOLDERS_AT_ONCE);
    read += batch.length;
    if (read > FOLDER_LIMIT) {
      complete = false;
      break;
    }
    await Promise.all(batch.map(visit));
  }
  repositories.sort((left, right) => left.path.localeCompare(right.path));
  return { repositories, complete };
};

export const findNestedRepositories = Effect.fn("UnseenWork.findNestedRepositories")(
  (cwd: string, folders: ReadonlyArray<string>) =>
    Effect.promise(() => walkForRepositories(cwd, folders)),
);
