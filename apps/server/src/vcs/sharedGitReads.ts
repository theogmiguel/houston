import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { ExecuteGitInput, ExecuteGitResult } from "./GitVcsDriver.ts";

/**
 * What one refresh asked for: reads that began after `requestedAt` saw every change the refresh
 * could mean, so it may reuse them instead of running git again.
 */
export interface SharedGitReadRequest {
  readonly requestedAt: number;
}

/** Set by {@link withSharedGitReads}; null outside a refresh, where every read runs on its own. */
export const SharedGitReadRequest = Context.Reference<SharedGitReadRequest | null>(
  "houston/vcs/SharedGitReadRequest",
  { defaultValue: () => null },
);

interface SharedRead {
  readonly startedAt: number;
  readonly done: Deferred.Deferred<Exit.Exit<ExecuteGitResult, unknown>>;
}

// Process-wide, like the git lanes: refreshes of different threads meet here. Nothing outlives
// the last refresh in flight, and a read is reused only by a refresh that asked before it began,
// so a file or branch that changed after a refresh was requested is always read again.
const reads = new Map<string, SharedRead>();
let clock = 0;
let refreshesInFlight = 0;

/**
 * Runs `effect` as one refresh. Git reads it makes share their results with other refreshes in
 * flight, for the reads that began after each of them asked, and the results are dropped when the
 * last of them ends.
 */
export const withSharedGitReads = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    refreshesInFlight += 1;
    clock += 1;
    return effect.pipe(
      Effect.provideService(SharedGitReadRequest, { requestedAt: clock }),
      Effect.ensuring(
        Effect.sync(() => {
          refreshesInFlight -= 1;
          if (refreshesInFlight === 0) reads.clear();
        }),
      ),
    );
  });

// Commands that only read. A config read is shareable only with an explicit read flag.
const READ_ONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "diff-index",
  "diff",
  "rev-parse",
  "symbolic-ref",
  "for-each-ref",
  "remote",
  "show-ref",
  "merge-base",
  "rev-list",
]);
const CONFIG_READ_FLAGS: ReadonlySet<string> = new Set([
  "--list",
  "-l",
  "--get",
  "--get-all",
  "--get-regexp",
]);
const SYMBOLIC_REF_READ_FLAGS: ReadonlySet<string> = new Set(["-q", "--quiet", "--short"]);

const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir"]);
const WORKTREE_HEAD_PATTERN = /\bHEAD\b|@\{/i;

const referencesWorktreeHead = (args: ReadonlyArray<string>) =>
  args.some((arg) => arg === "@" || WORKTREE_HEAD_PATTERN.test(arg));

/** The subcommand and its arguments, after Git's own leading options. */
function splitGitArgs(args: ReadonlyArray<string>) {
  let index = 0;
  while (index < args.length) {
    const arg = args[index]!;
    if (GIT_OPTIONS_WITH_VALUE.has(arg)) index += 2;
    else if (arg.startsWith("-")) index += 1;
    else break;
  }
  return { subcommand: args[index], rest: args.slice(index + 1), options: args.slice(0, index) };
}

/**
 * Whether a call is a plain read whose result a concurrent refresh may reuse, and the part of its
 * identity beyond its arguments: the directory it runs in, or the repository's common directory
 * for reads that do not depend on the worktree.
 */
export function sharedReadScopeOf(input: ExecuteGitInput):
  | {
      readonly repositoryWide: boolean;
    }
  | undefined {
  if (
    input.stdin !== undefined ||
    input.progress !== undefined ||
    input.writesSharedConfig === true ||
    (input.timeoutMs !== undefined && input.timeoutMs !== null && input.timeoutMs <= 0)
  ) {
    return undefined;
  }
  const { subcommand, rest } = splitGitArgs(input.args);
  if (subcommand === undefined) return undefined;
  if (subcommand === "config") {
    return rest.some((arg) => CONFIG_READ_FLAGS.has(arg))
      ? { repositoryWide: !rest.includes("--worktree") }
      : undefined;
  }
  if (!READ_ONLY_SUBCOMMANDS.has(subcommand)) return undefined;
  if (
    subcommand === "diff" &&
    rest.some((arg) => arg === "--output" || arg.startsWith("--output="))
  ) {
    return undefined;
  }
  // `symbolic-ref NAME VALUE` and `--delete`/`-d` write; only the one-argument read form is safe.
  // Non-HEAD refs under refs/heads or refs/remotes live in the common git directory and are shared
  // across worktrees.
  if (subcommand === "symbolic-ref") {
    const positional: Array<string> = [];
    for (const arg of rest) {
      if (arg.startsWith("-")) {
        if (!SYMBOLIC_REF_READ_FLAGS.has(arg)) return undefined;
      } else {
        positional.push(arg);
      }
    }
    if (positional.length !== 1) return undefined;
    const target = positional[0]!;
    return {
      repositoryWide: target.startsWith("refs/remotes/") || target.startsWith("refs/heads/"),
    };
  }
  // `remote` reads unless given a mutating verb.
  if (subcommand === "remote") {
    const verb = rest.find((arg) => !arg.startsWith("-"));
    if (verb !== undefined && verb !== "get-url") return undefined;
    return { repositoryWide: true };
  }
  if (subcommand === "show-ref") {
    return { repositoryWide: !rest.some((arg) => arg === "HEAD" || arg === "--head") };
  }
  // `for-each-ref` and `merge-base` are repository-wide unless their arguments resolve worktree HEAD.
  if (subcommand === "for-each-ref" || subcommand === "merge-base") {
    return { repositoryWide: !referencesWorktreeHead(rest) };
  }
  return { repositoryWide: false };
}

const normalizeSharedDirectory = (directory: string, platform: NodeJS.Platform) =>
  platform === "win32" ? directory.replaceAll("/", "\\").toLowerCase() : directory;

const sharedKey = (input: ExecuteGitInput, directory: string, platform: NodeJS.Platform) =>
  JSON.stringify([
    normalizeSharedDirectory(directory, platform),
    input.args,
    input.env === undefined
      ? null
      : Object.entries(input.env).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    input.allowNonZeroExit ?? false,
    input.maxOutputBytes ?? null,
  ]);

/**
 * Runs a read, or joins one a refresh in flight began after this refresh asked. A read that failed
 * or was interrupted is run again by whoever wanted it, so a failure is never handed to another
 * refresh.
 */
export const shareGitRead = Effect.fn("sharedGitReads.shareGitRead")(function* <E, R>(
  input: ExecuteGitInput,
  directory: string,
  run: Effect.Effect<ExecuteGitResult, E, R>,
) {
  const request = yield* SharedGitReadRequest;
  if (request === null) return yield* run;
  const hostPlatform = yield* HostProcess.Platform;
  const key = sharedKey(input, directory, hostPlatform);
  const existing = reads.get(key);
  if (existing !== undefined && existing.startedAt > request.requestedAt) {
    const exit = yield* Deferred.await(existing.done);
    if (Exit.isSuccess(exit)) return exit.value;
  }
  clock += 1;
  const own: SharedRead = { startedAt: clock, done: Deferred.makeUnsafe() };
  reads.set(key, own);
  return yield* run.pipe(
    Effect.onExit((exit) =>
      Deferred.succeed(own.done, exit as Exit.Exit<ExecuteGitResult, unknown>),
    ),
  );
});
