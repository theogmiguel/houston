// @effect-diagnostics nodeBuiltinImport:off - Effect FileSystem lists names without their
// types, so walking would stat every entry.
// What deleting a thread's worktree would take with it, for the question asked before.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  type HoustonWorktreeContents,
  HoustonWorktreeContentsError,
  type HoustonWorktreeContentsGroup,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { findHiddenEdits, findNestedRepositories } from "./unseenWork.ts";

type Execute = GitVcsDriver.GitVcsDriver["Service"]["execute"];

const NAME_LIMIT = 4;
const NAME_LENGTH = 80;
const LOOSE_FILE_LIMIT = 5_000;
const STATUS_OUTPUT_BYTES = 512 * 1024;
const INDEX_OUTPUT_BYTES = 16 * 1024 * 1024;
// Dependency folders go last, so the names shown are the ones a person wrote.
// Characters that move or hide text: a file name could otherwise add a line to the question.
const UNPRINTABLE = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu;
const DEPENDENCY_FOLDER = /(^|\/)(node_modules|vendor|target|dist|build|\.venv)\/?$/;

const group = (names: ReadonlyArray<string>): HoustonWorktreeContentsGroup => ({
  count: names.length,
  names: names
    .toSorted((a, b) => Number(DEPENDENCY_FOLDER.test(a)) - Number(DEPENDENCY_FOLDER.test(b)))
    .slice(0, NAME_LIMIT)
    .map((name) => name.replace(UNPRINTABLE, "\uFFFD"))
    .map((name) => (name.length > NAME_LENGTH ? `…${name.slice(1 - NAME_LENGTH)}` : name)),
});

interface Found {
  readonly changed: string[];
  readonly untracked: string[];
  readonly ignored: string[];
  readonly nested: string[];
  commits: number;
  complete: boolean;
}

/**
 * Submodules with a checkout. Their history is kept under this worktree's own Git folder, so it
 * goes with the worktree even when the submodule itself is clean.
 */
const listFilledSubmodules = Effect.fnUntraced(function* (execute: Execute, cwd: string) {
  const listed = yield* execute({
    operation: "WorktreeContents.listFilledSubmodules",
    cwd,
    args: ["ls-files", "-s", "-z"],
    maxOutputBytes: INDEX_OUTPUT_BYTES,
    appendTruncationMarker: false,
  });
  const links = new Set(
    listed.stdout
      .split("\0")
      .filter((record) => record.startsWith("160000 "))
      .map((record) => record.slice(record.indexOf("\t") + 1)),
  );
  const submodules = yield* Effect.promise(async () => {
    const filled: string[] = [];
    for (const link of links) {
      const git = await NodeFSP.lstat(NodePath.join(cwd, link, ".git")).catch(
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      );
      if (git !== false) filled.push(link);
    }
    return filled;
  });
  return { submodules, complete: !listed.stdoutTruncated };
});

/** Adds what one checkout holds. `others` are checkouts inside it, counted on their own. */
const inspectCheckout = Effect.fnUntraced(function* (
  execute: Execute,
  cwd: string,
  others: ReadonlyArray<string>,
  prefix: string,
  found: Found,
) {
  const git = (args: ReadonlyArray<string>, allowNonZeroExit = false) =>
    execute({
      operation: "WorktreeContents.inspect",
      cwd,
      args: ["--no-optional-locks", ...args],
      allowNonZeroExit,
      maxOutputBytes: STATUS_OUTPUT_BYTES,
      appendTruncationMarker: false,
    });
  const status = yield* git([
    "status",
    "--porcelain=v1",
    "-z",
    "--ignored=traditional",
    "--untracked-files=normal",
    "--ignore-submodules=none",
    ...(others.length === 0
      ? []
      : ["--", ".", ...others.map((other) => `:(exclude,top,literal)${other}`)]),
  ]);
  const records = status.stdout.split("\0");
  // A truncated listing ends inside a name.
  if (status.stdoutTruncated) {
    records.pop();
    found.complete = false;
  }
  const folders: string[] = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (record === "") continue;
    const code = record.slice(0, 2);
    const file = record.slice(3);
    if (code === "??" || code === "!!") {
      (code === "??" ? found.untracked : found.ignored).push(prefix + file);
      if (file.endsWith("/")) folders.push(file);
      continue;
    }
    found.changed.push(prefix + file);
    // A rename or copy is followed by the path it came from.
    if (code.includes("R") || code.includes("C")) index++;
  }
  const hidden = yield* findHiddenEdits(execute, cwd);
  if (!hidden.complete) found.complete = false;
  found.changed.push(...hidden.paths.map((file) => prefix + file));
  const nested = yield* findNestedRepositories(cwd, folders);
  if (!nested.complete) found.complete = false;
  const submodules = yield* listFilledSubmodules(execute, cwd);
  if (!submodules.complete) found.complete = false;
  found.nested.push(
    ...[...nested.repositories.map((repository) => repository.path), ...submodules.submodules].map(
      (repository) => prefix + repository,
    ),
  );
  // Fails on a checkout without a commit, where there is none to lose.
  const unreachable = yield* git(
    ["rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes"],
    true,
  );
  found.commits += Number.parseInt(unreachable.stdout, 10) || 0;
});

/** Files in a task folder that sit outside every repository's worktree. */
const listLooseFiles = (root: string, checkouts: ReadonlySet<string>) =>
  Effect.promise(async () => {
    const files: string[] = [];
    const pending = [""];
    let complete = true;
    while (pending.length > 0) {
      const folder = pending.pop()!;
      const entries = await NodeFSP.readdir(NodePath.join(root, folder), { withFileTypes: true });
      for (const entry of entries) {
        const relative = folder === "" ? entry.name : `${folder}/${entry.name}`;
        if (entry.name === ".git" || checkouts.has(relative)) continue;
        if (entry.isDirectory()) pending.push(relative);
        else files.push(relative);
      }
      if (files.length > LOOSE_FILE_LIMIT) {
        complete = false;
        break;
      }
    }
    return { files, complete };
  });

export const inspectWorktreeContents = Effect.fn("WorktreeContents.inspectWorktreeContents")(
  function* (input: {
    readonly execute: Execute;
    readonly path: string;
    /** The repository worktrees of a task folder; empty for a single worktree. */
    readonly repositories: ReadonlyArray<string>;
  }) {
    const root = NodePath.resolve(input.path);
    const found: Found = {
      changed: [],
      untracked: [],
      ignored: [],
      nested: [],
      commits: 0,
      complete: true,
    };
    const relativeOf = (folder: string, parent: string) =>
      NodePath.relative(parent, folder).split(NodePath.sep).join("/");
    const checkouts = input.repositories.length === 0 ? [root] : input.repositories;
    for (const checkout of checkouts) {
      const resolved = NodePath.resolve(checkout);
      const others = checkouts
        .map((other) => relativeOf(NodePath.resolve(other), resolved))
        .filter((other) => other !== "" && !other.startsWith(".."));
      const name = relativeOf(resolved, root);
      yield* inspectCheckout(input.execute, resolved, others, name === "" ? "" : `${name}/`, found);
    }
    // A task folder whose root is not itself a repository holds files Git never lists.
    const names = new Set(
      checkouts.map((checkout) => relativeOf(NodePath.resolve(checkout), root)),
    );
    if (!names.has("")) {
      const loose = yield* listLooseFiles(root, names);
      if (!loose.complete) found.complete = false;
      found.untracked.push(...loose.files);
    }
    return {
      changed: group([...new Set(found.changed)]),
      untracked: group(found.untracked),
      ignored: group(found.ignored),
      nestedRepositories: group(found.nested),
      commitsOnNoBranch: found.commits,
      complete: found.complete,
    } satisfies HoustonWorktreeContents;
  },
);

export const contentsError = (message: string, cause?: unknown) =>
  new HoustonWorktreeContentsError(cause === undefined ? { message } : { message, cause });
