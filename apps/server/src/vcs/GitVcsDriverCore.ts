import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  GitCommandError,
  type GitCommandFailureReason,
  HOUSTON_PROJECT_FILE_NAME,
  type ReviewBranchCommitsInput,
  type ReviewDiffFileContentsInput,
  type ReviewDiffPreviewInput,
  type ReviewDiffFileStat,
  type ReviewDiffPreviewSource,
  type VcsRef,
  type VcsWorkingTreeFileStatus,
} from "@houston-app/contracts";
import { dedupeRemoteBranchesWithLocalMatches } from "@houston-app/shared/git";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { compactTraceAttributes } from "@houston-app/shared/observability";
import { decodeJsonResult } from "@houston-app/shared/schemaJson";
import { resolveSpawnCommand, runsGitWithoutConsole } from "@houston-app/shared/shell";
import { parseHoustonProjectFile } from "@houston-app/shared/houstonProjectFile";
import { resolveProjectFileBackedSetting } from "@houston-app/shared/projectSettings";
import { gitCommandDuration, gitCommandsTotal, withMetrics } from "../observability/Metrics.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { removeEmptyDirectory } from "./removeEmptyDirectory.ts";
import { confinedGitEnv } from "../houston/confinedGit.ts";
import { redactSecrets } from "../houston/mergeQueue/redact.ts";
import { gitSpawnEnv, gitConfigEnv } from "./VcsProcess.ts";
import { carryOverWorktreeInclude } from "./worktreeInclude.ts";
import { removeLinkedWorktree } from "./worktreeRemoval.ts";
import { resolveWorktreesDirectory } from "../worktreesDirectory.ts";
import {
  parseRemoteNames,
  parseRemoteNamesInGitOrder,
  parseRemoteRefWithRemoteNames,
} from "../git/remoteRefs.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
/** Houston's record of the branch, named as on the host, that a branch was cut from. */
const branchBaseConfigKey = (branch: string) => `branch.${branch}.houston-merge-base`;
/**
 * Where Houston kept that record before it had a key of its own, for every host alike: the GitHub
 * CLI's key, which branches cut before then still carry instead.
 */
const legacyBranchBaseConfigKey = (branch: string) => `branch.${branch}.gh-merge-base`;
const gitProcesses = Semaphore.makeUnsafe(8);
const backgroundGitProcesses = Semaphore.makeUnsafe(2);
const WORKTREE_REMOVE_TIMEOUT_MS = Duration.toMillis(Duration.minutes(5));
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000;
const OUTPUT_TRUNCATED_MARKER = "\n\n[truncated]";
const PREPARED_COMMIT_PATCH_MAX_OUTPUT_BYTES = 49_000;
const RANGE_COMMIT_SUMMARY_MAX_OUTPUT_BYTES = 19_000;
const RANGE_DIFF_SUMMARY_MAX_OUTPUT_BYTES = 19_000;
const RANGE_DIFF_PATCH_MAX_OUTPUT_BYTES = 59_000;
const REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES = 120_000;
const REVIEW_METADATA_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
// Temporary-index git add scales poorly (50k files took ~30 s); report incomplete totals above this cap.
const REVIEW_UNTRACKED_MAX_FILES = 5_000;
const REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES = 1024 * 1024;
const REVIEW_BRANCH_COMMIT_LIMIT = 100;
const REVIEW_BRANCH_SUBJECT_LIMIT = 300;
const REVIEW_BRANCH_COMMIT_MAX_OUTPUT_BYTES = 128 * 1024;
// Client patch parsers require a/ and b/ prefixes; override user diff prefix settings.
export const PATCH_RENDER_PREFIX_ARGS = ["--src-prefix=a/", "--dst-prefix=b/"] as const;
// Client patch parsers drop blank context lines that diff.suppressBlankEmpty prints without a space,
// and misread diff.submodule logs.
const REVIEW_DIFF_ARGS = [
  "-c",
  "diff.suppressBlankEmpty=false",
  "diff",
  "--find-renames",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
  ...PATCH_RENDER_PREFIX_ARGS,
];
const STATUS_UPSTREAM_REFRESH_INTERVAL = Duration.seconds(15);
const STATUS_UPSTREAM_REFRESH_TIMEOUT = Duration.seconds(5);
const STATUS_UPSTREAM_FETCH_TIMEOUT = Duration.minutes(5);

const STATUS_UPSTREAM_REFRESH_FAILURE_BASE_COOLDOWN = Duration.seconds(30);
const STATUS_UPSTREAM_REFRESH_FAILURE_MAX_COOLDOWN = Duration.minutes(15);
const STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY = 2_048;
const REPOSITORY_PATHS_CACHE_CAPACITY = 2_048;
const REPOSITORY_PATHS_CACHE_TTL = Duration.minutes(10);
const REPOSITORY_PATHS_REFRESH_COALESCE_TTL = Duration.seconds(5);
const NON_REPOSITORY_PATHS_CACHE_TTL = Duration.seconds(1);
const LIST_REFS_SNAPSHOT_CACHE_CAPACITY = 64;
const LIST_REFS_SNAPSHOT_CACHE_TTL = Duration.minutes(2);
const LIST_REFS_REFRESH_COALESCE_TTL = Duration.seconds(5);
const LIST_REFS_REFRESH_FAILURE_COOLDOWN = Duration.seconds(30);
const STATUS_DEFAULT_BRANCH_CACHE_TTL = Duration.minutes(5);
const STATUS_ORIGIN_EXISTS_CACHE_TTL = Duration.minutes(5);
// The stamp already ends an entry when config or refs change; the TTL bounds memory and covers
// event-write races the stamp cannot see.
const BASE_BRANCH_CACHE_TTL = Duration.minutes(5);
const BASE_BRANCH_CACHE_CAPACITY = 2_048;
const STATUS_UPSTREAM_REFRESH_ENV = Object.freeze({
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv);
const DEFAULT_BASE_BRANCH_CANDIDATES = ["main", "master"] as const;
// Long-lived names a branch can be cut from when it recorded no base and tracks no upstream.
const LONG_LIVED_BASE_BRANCH_NAMES = new Set([
  "main",
  "master",
  "develop",
  "dev",
  "trunk",
  "next",
  "beta",
  "alpha",
  "staging",
  "production",
  "prod",
]);
const VERSION_BRANCH_NAME = /^v\d+(?:\.\d+)*$/;
const RELEASE_BRANCH_PREFIX = /^(?:release|releases|hotfix|support)\//;

const isLongLivedBaseBranchName = (name: string, defaultBranch: string | null): boolean =>
  name === defaultBranch ||
  LONG_LIVED_BASE_BRANCH_NAMES.has(name) ||
  VERSION_BRANCH_NAME.test(name) ||
  RELEASE_BRANCH_PREFIX.test(name);
const GIT_LIST_BRANCHES_DEFAULT_LIMIT = 100;
const NON_REPOSITORY_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitStatusDetails>({
  isRepo: false,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});
const NON_REPOSITORY_REMOTE_STATUS_DETAILS = Object.freeze<GitVcsDriver.GitRemoteStatusDetails>({
  isRepo: false,
  defaultBranch: null,
  isDefaultBranch: false,
  branch: null,
  upstreamRef: null,
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});

type TraceTailState = {
  processedChars: number;
  remainder: string;
};

class StatusRemoteRefreshCacheKey extends Data.Class<{
  gitCommonDir: string;
  remoteName: string;
}> {}

function statusUpstreamRefreshFailureCooldown(consecutiveFailures: number): Duration.Duration {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const cooldownMs =
    Duration.toMillis(STATUS_UPSTREAM_REFRESH_FAILURE_BASE_COOLDOWN) * Math.pow(2, exponent);
  return Duration.min(Duration.millis(cooldownMs), STATUS_UPSTREAM_REFRESH_FAILURE_MAX_COOLDOWN);
}

class GitRefsSnapshotCacheKey extends Data.Class<{
  gitCommonDir: string;
  epoch: number;
}> {}

class GitRefsRefreshCacheKey extends Data.Class<{
  gitCommonDir: string;
  generation: number;
}> {}

class BaseBranchCacheKey extends Data.Class<{
  cwd: string;
  refName: string;
  inputsStamp: string;
  allowUpstream: boolean;
  allowRemoteOfCurrent: boolean;
  knownOriginDefaultBranch: string | null;
  knownChangeRequestBase: string | null;
}> {}

interface GitRepositoryPaths {
  readonly gitCommonDir: string;
  readonly worktreeRoot: string | null;
  readonly isAtRepositoryRoot: boolean | undefined;
  readonly currentBranch: string | null;
  readonly indexPath?: string;
}

// One `config --list -z` listing, shared by every value one refresh reads.
export interface GitConfigSnapshot {
  readonly raw: string;
  readonly hash: string;
  readonly values: ReadonlyMap<string, string>;
  readonly remoteNames: ReadonlyArray<string>;
}

interface GitRefsSnapshot {
  readonly localBranches: ReadonlyArray<VcsRef>;
  readonly remoteBranches: ReadonlyArray<VcsRef>;
  readonly hasPrimaryRemote: boolean;
}

interface ExecuteGitOptions {
  stdin?: string | undefined;
  timeoutMs?: number | null | undefined;
  forceKillAfterMs?: number | undefined;
  allowNonZeroExit?: boolean | undefined;
  fallbackErrorDetail?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  maxOutputBytes?: number | undefined;
  appendTruncationMarker?: boolean | undefined;
  progress?: GitVcsDriver.ExecuteGitProgress | undefined;
  writesSharedConfig?: boolean | undefined;
}

const BINARY_NUMSTAT_LINE = /^\+(\d+)\s+-(\d+)$/;

function parseBranchAb(value: string): { ahead: number; behind: number } {
  const match = value.match(BINARY_NUMSTAT_LINE);
  if (!match) return { ahead: 0, behind: 0 };
  return {
    ahead: Number(match[1] ?? "0"),
    behind: Number(match[2] ?? "0"),
  };
}

const NUMSTAT_LINE = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/;

function parseReviewNumstat(stdout: string): ReviewDiffFileStat[] {
  const fields = stdout.split("\0");
  const files: ReviewDiffFileStat[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    const match = NUMSTAT_LINE.exec(field);
    if (!match) continue;
    const previousPath = match[3] === "" ? fields[++index]! : null;
    const path = previousPath !== null ? fields[++index]! : match[3]!;
    files.push({
      path,
      previousPath,
      additions: match[1] === "-" ? 0 : Number(match[1]),
      deletions: match[2] === "-" ? 0 : Number(match[2]),
    });
  }
  return files;
}

// Space-separated fields precede the path in each porcelain v2 record type. The path itself
// may contain spaces, so it is everything after them.
const PORCELAIN_V2_FIELDS_BEFORE_PATH: Record<string, number> = {
  "1": 8,
  "2": 9,
  u: 10,
  "?": 1,
  "!": 1,
};

function parsePorcelainFileStatus(record: string): VcsWorkingTreeFileStatus | null {
  const type = record[0];
  if (type === "?") return "untracked";
  if (type === "!") return null;
  if (type === "u") return "conflicted";
  if (type === "2") return "renamed";
  if (type !== "1") return null;
  // The XY field follows "1 "; index status X first, then worktree status Y.
  const indexStatus = record[2] ?? ".";
  const worktreeStatus = record[3] ?? ".";
  if (indexStatus === "A" || worktreeStatus === "A") return "added";
  if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
  if (indexStatus === "R" || worktreeStatus === "R") return "renamed";
  return "modified";
}

function parsePorcelainPath(record: string): string | null {
  const fieldsBeforePath = PORCELAIN_V2_FIELDS_BEFORE_PATH[record[0] ?? ""];
  if (fieldsBeforePath === undefined) return null;
  const filePath = record.split(" ").slice(fieldsBeforePath).join(" ");
  return filePath.length > 0 ? filePath : null;
}

function filterBranchesForListQuery(
  refs: ReadonlyArray<VcsRef>,
  query?: string,
): ReadonlyArray<VcsRef> {
  if (!query) {
    return refs;
  }

  const normalizedQuery = query.toLowerCase();
  return refs.filter((refName) => refName.name.toLowerCase().includes(normalizedQuery));
}

function paginateBranches(input: {
  refs: ReadonlyArray<VcsRef>;
  cursor?: number | undefined;
  limit?: number | undefined;
}): {
  refs: ReadonlyArray<VcsRef>;
  nextCursor: number | null;
  totalCount: number;
} {
  const cursor = input.cursor ?? 0;
  const limit = input.limit ?? GIT_LIST_BRANCHES_DEFAULT_LIMIT;
  const totalCount = input.refs.length;
  const refs = input.refs.slice(cursor, cursor + limit);
  const nextCursor = cursor + refs.length < totalCount ? cursor + refs.length : null;

  return {
    refs,
    nextCursor,
    totalCount,
  };
}

function parseWorktreeBranchPaths(stdout: string): ReadonlyMap<string, string> {
  const worktreePaths = new Map<string, string>();
  let currentPath: string | null = null;
  let currentBranch: string | null = null;
  let currentPrunable = false;

  const flush = () => {
    if (currentPath !== null && currentBranch !== null && !currentPrunable) {
      worktreePaths.set(currentBranch, currentPath);
    }
    currentPath = null;
    currentBranch = null;
    currentPrunable = false;
  };

  for (const field of stdout.split("\0")) {
    if (field === "") {
      flush();
    } else if (field.startsWith("worktree ")) {
      currentPath = field.slice("worktree ".length);
    } else if (field.startsWith("branch refs/heads/")) {
      currentBranch = field.slice("branch refs/heads/".length);
    } else if (field === "prunable" || field.startsWith("prunable ")) {
      currentPrunable = true;
    }
  }
  flush();

  return worktreePaths;
}

function splitNullSeparatedPaths(input: string, truncated: boolean): string[] {
  const parts = input.split("\0");
  if (parts.length === 0) return [];

  if (truncated && parts[parts.length - 1]?.length) {
    parts.pop();
  }

  return parts.filter((value) => value.length > 0);
}

export function splitNullSeparatedGitStdoutPaths(
  result: Pick<GitVcsDriver.ExecuteGitResult, "stdout" | "stdoutTruncated">,
): string[] {
  return splitNullSeparatedPaths(result.stdout, result.stdoutTruncated);
}

// Checkout/worktree add parse leading dashes as options; pre-2.44 Git cannot guard with --end-of-options.
// A lone - still means previous checkout.
const refuseOptionLikeRefName = (operation: string, cwd: string, refName: string | undefined) =>
  refName !== undefined && refName !== "-" && refName.startsWith("-")
    ? Effect.fail(
        new GitCommandError({
          operation,
          command: "git",
          cwd,
          detail: "Ref names cannot start with '-'.",
        }),
      )
    : Effect.void;

const UNSAFE_BRANCH_CHARACTERS = /[^A-Za-z0-9._-]+/g;
const EDGE_HYPHENS = /^-+|-+$/g;

function sanitizeRemoteName(value: string): string {
  const sanitized = value.trim().replace(UNSAFE_BRANCH_CHARACTERS, "-").replace(EDGE_HYPHENS, "");
  return sanitized.length > 0 ? sanitized : "fork";
}

const REMOTE_VERBOSE_LINE = /^(\S+)\s+(\S+)\s+\((fetch|push)\)(?:\s+\[[^\]]+\])?$/;

function parseRemoteFetchUrls(stdout: string): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    // Partial clones append the promisor filter, e.g. `(fetch) [blob:none]`.
    const match = REMOTE_VERBOSE_LINE.exec(trimmed);
    if (!match) continue;
    const [, remoteName = "", remoteUrl = "", direction = ""] = match;
    if (direction !== "fetch" || remoteName.length === 0 || remoteUrl.length === 0) {
      continue;
    }
    remotes.set(remoteName, remoteUrl);
  }
  return remotes;
}

function parseUpstreamRefWithRemoteNames(
  upstreamRef: string,
  remoteNames: ReadonlyArray<string>,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const parsed = parseRemoteRefWithRemoteNames(upstreamRef, remoteNames);
  if (!parsed) {
    return null;
  }

  return {
    upstreamRef,
    remoteName: parsed.remoteName,
    branchName: parsed.branchName,
  };
}

function parseUpstreamRefByFirstSeparator(
  upstreamRef: string,
): { upstreamRef: string; remoteName: string; branchName: string } | null {
  const separatorIndex = upstreamRef.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === upstreamRef.length - 1) {
    return null;
  }

  const remoteName = upstreamRef.slice(0, separatorIndex).trim();
  const branchName = upstreamRef.slice(separatorIndex + 1).trim();
  if (remoteName.length === 0 || branchName.length === 0) {
    return null;
  }

  return {
    upstreamRef,
    remoteName,
    branchName,
  };
}

function parseTrackingBranchByUpstreamRef(stdout: string, upstreamRef: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      continue;
    }
    const [branchNameRaw, upstreamBranchRaw = ""] = trimmedLine.split("\t");
    const branchName = branchNameRaw?.trim() ?? "";
    const candidateUpstreamRef = upstreamBranchRaw.trim();
    if (branchName.length === 0 || candidateUpstreamRef.length === 0) {
      continue;
    }
    if (candidateUpstreamRef === upstreamRef) {
      return branchName;
    }
  }

  return null;
}

function deriveLocalBranchNameFromRemoteRef(branchName: string): string | null {
  const separatorIndex = branchName.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === branchName.length - 1) {
    return null;
  }
  const localBranch = branchName.slice(separatorIndex + 1).trim();
  return localBranch.length > 0 ? localBranch : null;
}

function gitCommandContext(
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
) {
  return {
    operation: input.operation,
    command: "git",
    cwd: input.cwd,
    argumentCount: input.args.length,
  } as const;
}

// Stderr can echo credentials from argv/URLs; classify fixed patterns without exposing matched text.
const GIT_FAILURE_REASON_PATTERNS: ReadonlyArray<readonly [RegExp, GitCommandFailureReason]> = [
  [/would clobber existing tag/i, "tag_would_be_clobbered"],
  [/is already (?:used by worktree at|checked out at)/i, "branch_checked_out_in_worktree"],
  [/a branch named .+ already exists/i, "branch_already_exists"],
  // The same prefix also reports permission errors, which retrying cannot fix.
  [/could not lock config file .+: File exists/i, "config_locked"],
  [
    /(?:authentication failed|could not read Username|could not read Password|permission denied \([a-z-]+(?:,[a-z-]+)*\)|permission denied, please try again)/i,
    "authentication_failed",
  ],
  [/host key verification failed/i, "host_key_unverified"],
  [
    /(?:could not read from remote repository|does not appear to be a git repository|repository .+ not found)/i,
    "remote_unreachable",
  ],
  // Unquoted already-exists errors also describe ref/tag collisions; require quoted paths.
  [/fatal: '[^']+' already exists|destination path .+ already exists/i, "path_already_exists"],
  // Ambiguous revision/path and pathspec failures can name files, so omit them.
  // Anchor to a diagnostic line to avoid matching quoted paths in other errors.
  [
    /^fatal: (?:invalid reference: |not a valid object name|needed a single revision|bad revision |'.+' is not a commit and a branch '.+' cannot be created from it)/im,
    "ref_not_found",
  ],
  // `[remote rejected]` is only printed for a push. The remote's explanation
  // follows in parentheses; it is server text, so it is never quoted.
  [/^[ \t]*![ \t]+\[remote rejected\]/im, "push_rejected_by_remote"],
  // A fetch into a diverged local branch prints the same `[rejected]` line, but
  // only a push goes on to report "failed to push some refs".
  [
    /^[ \t]*![ \t]+\[rejected\][^\n]*\((?:non-fast-forward|fetch first)\)[\s\S]*^error: failed to push some refs/im,
    "push_rejected_non_fast_forward",
  ],
];

// Reasons the user can act on get a sentence in place of the generic detail.
const GIT_FAILURE_REASON_DETAILS: Partial<Record<GitCommandFailureReason, string>> = {
  push_rejected_by_remote:
    "The remote rejected the push. Push this branch from a terminal to see the server's message.",
  push_rejected_non_fast_forward:
    "The remote has commits this branch doesn't have. Pull or rebase, then push again.",
  config_locked:
    "Another Git process kept the repository's config locked. Wait for it to finish, then retry.",
};

function gitFailureDetail(reason: GitCommandFailureReason | null): string {
  return (
    (reason === null ? undefined : GIT_FAILURE_REASON_DETAILS[reason]) ??
    "Git command exited with a non-zero status."
  );
}

// Existing non-commit objects share the missing-ref fatal diagnostic; Git
// distinguishes them with a separate error line.
const GIT_NOT_A_COMMIT_PATTERN = /^error: .+(?:, not a commit|expected commit type)/im;

// Trust only Git's diagnostic prefixes: local hooks can write indistinguishable text.
// Exclude `remote:` too, since it prefixes remote hook output as well as server diagnostics.
const GIT_DIAGNOSTIC_LINE_PATTERN = /^(?:fatal|error):|^!\s|^\s+!\s/;
// SSH credential refusals are unprefixed; Git's later generic error would otherwise misclassify them as unreachable.
const SSH_TRANSPORT_REFUSAL_PATTERN =
  /Permission denied \((?:publickey|password|keyboard-interactive)|Permission denied, please try again|Host key verification failed/i;

const LINE_BREAK = /\r?\n/;
// Both lines: Git also warns about a config it may never open and carries on.
const UNREADABLE_CONFIG_WARNING =
  /^warning: unable to access '[^'\r\n]*\.git\/config': Permission denied\r?$/m;
const UNREADABLE_CONFIG_FATAL =
  /^fatal: unknown error occurred while reading the configuration files\r?$/m;
const UNREADABLE_CONFIG_RETRIES = 4;
const REMOTE_OUTPUT_PREFIX = /^remote:/;

function isUnreadableConfig(stderr: string): boolean {
  return UNREADABLE_CONFIG_WARNING.test(stderr) && UNREADABLE_CONFIG_FATAL.test(stderr);
}

function classifyGitFailure(stderr: string): GitCommandFailureReason | null {
  const diagnostics = stderr
    .split(LINE_BREAK)
    .filter(
      (line) =>
        GIT_DIAGNOSTIC_LINE_PATTERN.test(line) ||
        (!REMOTE_OUTPUT_PREFIX.test(line) && SSH_TRANSPORT_REFUSAL_PATTERN.test(line)),
    )
    .join("\n");
  if (diagnostics.length === 0) return null;
  if (isNonRepositoryGitStderr(diagnostics)) return "not_a_repository";
  for (const [pattern, reason] of GIT_FAILURE_REASON_PATTERNS) {
    if (!pattern.test(diagnostics)) continue;
    if (reason === "ref_not_found" && GIT_NOT_A_COMMIT_PATTERN.test(diagnostics)) continue;
    return reason;
  }
  return null;
}

// `--short` and `--abbrev-ref` print `heads/<name>` when a tag shares the branch's name, so
// branch reads take the full ref and strip the prefix themselves.
function branchNameFromHeadRef(value: string): string | null {
  const ref = value.trim();
  return ref.startsWith("refs/heads/") && ref.length > "refs/heads/".length
    ? ref.slice("refs/heads/".length)
    : null;
}

function parseDefaultBranchFromRemoteHeadRef(value: string, remoteName: string): string | null {
  const trimmed = value.trim();
  const prefix = `refs/remotes/${remoteName}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const refName = trimmed.slice(prefix.length).trim();
  return refName.length > 0 ? refName : null;
}

function isMissingGitCwdError(error: GitCommandError): boolean {
  if (!(error.cause instanceof PlatformError.PlatformError)) {
    return false;
  }

  const reason = error.cause.reason;
  if (reason._tag === "NotFound") {
    return reason.pathOrDescriptor === error.cwd;
  }

  return (
    reason._tag === "BadResource" &&
    reason.pathOrDescriptor === error.cwd &&
    typeof reason.cause === "object" &&
    reason.cause !== null &&
    "code" in reason.cause &&
    reason.cause.code === "ENOTDIR"
  );
}

// Git 2.56 reports a .git file whose gitdir is gone as an invalid gitfile.
function isNonRepositoryGitStderr(stderr: string): boolean {
  const normalized = stderr.toLowerCase();
  return (
    normalized.includes("not a git repository") ||
    normalized.includes("gitfile does not point to a valid repository")
  );
}
// Unknown spellings count as hidden so their untracked files are still found by a full scan.
const UNTRACKED_FILES_SHOWN_CONFIG_VALUES = new Set(["normal", "all", "true", "yes", "on", "1"]);
export function untrackedFilesHiddenByConfig(value: string | null): boolean {
  return value !== null && !UNTRACKED_FILES_SHOWN_CONFIG_VALUES.has(value.toLowerCase());
}
function isUnbornHeadStderr(stderr: string): boolean {
  const normalized = stderr.toLowerCase();
  return (
    normalized.includes("bad revision 'head'") ||
    (normalized.includes("unknown revision") && normalized.includes("path not in the working tree"))
  );
}

// Git reports missing worktree registrations and registered-but-deleted paths differently.
function isMissingWorktreeStderr(stderr: string): boolean {
  const normalized = stderr.toLowerCase();
  return (
    normalized.includes("is not a working tree") ||
    normalized.includes("cannot remove working tree")
  );
}

const FETCH_AUTHENTICATION_FAILURE =
  /^(?:fatal: (?:Authentication failed|could not read (?:Username|Password))\b|\S+: Permission denied \(publickey)/i;
const FETCH_NETWORK_FAILURE =
  /^(?:(?:fatal: |ssh: )?Could not resolve host(?:name)?\b|fatal: unable to access .+: (?:Could not resolve host|Failed to connect)\b|ssh: connect to host \S+ port \d+: (?:Connection timed out|Connection refused|Network is unreachable)\b)/i;
const FETCH_REPOSITORY_NOT_FOUND =
  /^(?:remote: Repository not found\.?$|fatal: repository .+ not found$|fatal: .+ does not appear to be a git repository$)/i;

// Fetch stderr can carry credentials; persist only fixed diagnoses or generic failures.
function fetchFailureDetail(stderr: string): string | undefined {
  const lines = stderr.split(LINE_BREAK).map((line) => line.trim());
  if (lines.some((line) => FETCH_AUTHENTICATION_FAILURE.test(line))) {
    return "Git could not authenticate with the remote. Check Git credentials or SSH access on the server, then retry.";
  }
  if (lines.some((line) => FETCH_NETWORK_FAILURE.test(line))) {
    return "Git could not reach the remote. Check the server's network connection and remote host, then retry.";
  }
  if (lines.some((line) => FETCH_REPOSITORY_NOT_FOUND.test(line))) {
    return "Git could not access the remote repository. Check the remote URL and repository permissions on the server.";
  }
  if (isRefLockFailure(stderr)) {
    return "Git could not update a local reference. Another Git operation or a stale lock may be blocking the fetch; check the repository on the server, then retry.";
  }
  return undefined;
}

const REF_LOCK_FAILURE =
  /^(?:(?:error|fatal): cannot lock ref\b|fatal: Unable to create ['"].+\.lock['"]:|error: fetching ref \S+ failed: (?:incorrect old value provided|reference already exists)$)/i;

// Git 2.53+ reports ref races as fetching-ref failures; older versions say cannot lock ref.
function isRefLockFailure(stderr: string): boolean {
  return stderr.split(LINE_BREAK).some((line) => REF_LOCK_FAILURE.test(line.trim()));
}

interface Trace2Monitor {
  readonly env: NodeJS.ProcessEnv;
  readonly flush: Effect.Effect<void, never>;
}

const nowUnixNano = DateTime.now.pipe(
  Effect.map((now) => BigInt(DateTime.toEpochMillis(now)) * 1_000_000n),
);

const addCurrentSpanEvent =
  /* This helper annotates the existing operation span. */
  Effect.fnUntraced(
    function* (name: string, attributes: Record<string, unknown>) {
      const span = yield* Effect.currentSpan;
      const timestamp = yield* nowUnixNano;
      yield* Effect.sync(() => {
        span.event(name, timestamp, compactTraceAttributes(attributes));
      });
    },
    Effect.catchTags({
      NoSuchElementError: () => Effect.void,
    }),
  );

// Nested Git processes share the trace file but reuse child IDs in their own sessions.
function trace2ChildKey(record: Record<string, unknown>): string | null {
  const childId = record.child_id;
  if (typeof childId === "number" || typeof childId === "string") {
    return typeof record.sid === "string" ? `${record.sid}\n${childId}` : String(childId);
  }
  const hookName = record.hook_name;
  return typeof hookName === "string" && hookName.trim().length > 0 ? hookName.trim() : null;
}

const Trace2Record = Schema.Record(Schema.String, Schema.Unknown);
const decodeTrace2Record = decodeJsonResult(Trace2Record);

const TRAILING_CARRIAGE_RETURN = /\r$/;

const createTrace2Monitor = Effect.fnUntraced(function* (
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
  progress: GitVcsDriver.ExecuteGitProgress | undefined,
): Effect.fn.Return<
  Trace2Monitor,
  PlatformError.PlatformError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  if (!progress?.onHookStarted && !progress?.onHookFinished) {
    return {
      env: {},
      flush: Effect.void,
    };
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const traceFilePath = yield* fs.makeTempFileScoped({
    prefix: `houston-git-trace2-${process.pid}-`,
    suffix: ".json",
  });
  const hookStartByChildKey = new Map<string, { hookName: string; startedAtMs: number }>();
  const traceTailState = yield* Ref.make<TraceTailState>({
    processedChars: 0,
    remainder: "",
  });

  const handleTraceLine = Effect.fn("handleTraceLine")(function* (line: string) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      return;
    }

    const traceRecord = decodeTrace2Record(trimmedLine);
    if (Result.isFailure(traceRecord)) {
      yield* Effect.logDebug(
        `GitVcsDriver.trace2: failed to parse trace line for ${input.operation} in ${input.cwd} (${input.args.length} arguments)`,
        traceRecord.failure,
      );
      return;
    }

    const event = traceRecord.success.event;
    const childKey = trace2ChildKey(traceRecord.success);
    if (childKey === null) {
      return;
    }
    const started = hookStartByChildKey.get(childKey);
    const hookNameFromEvent =
      typeof traceRecord.success.hook_name === "string" ? traceRecord.success.hook_name.trim() : "";
    const hookName = hookNameFromEvent.length > 0 ? hookNameFromEvent : (started?.hookName ?? "");
    if (hookName.length === 0) {
      return;
    }

    if (event === "child_start") {
      if (traceRecord.success.child_class !== "hook") {
        return;
      }
      const now = yield* DateTime.now;
      hookStartByChildKey.set(childKey, { hookName, startedAtMs: DateTime.toEpochMillis(now) });
      yield* addCurrentSpanEvent("git.hook.started", {
        hookName,
      });
      if (progress.onHookStarted) {
        yield* progress.onHookStarted(hookName);
      }
      return;
    }

    if (event === "child_exit" && started) {
      hookStartByChildKey.delete(childKey);
      const code = traceRecord.success.code;
      const exitCode = typeof code === "number" && Number.isInteger(code) ? code : null;
      const now = yield* DateTime.now;
      const durationMs = Math.max(0, DateTime.toEpochMillis(now) - started.startedAtMs);
      yield* addCurrentSpanEvent("git.hook.finished", {
        hookName: started.hookName,
        exitCode,
        durationMs,
      });
      if (progress.onHookFinished) {
        yield* progress.onHookFinished({
          hookName: started.hookName,
          exitCode,
          durationMs,
        });
      }
    }
  });

  const deltaMutex = yield* Semaphore.make(1);
  const readTraceDelta = deltaMutex.withPermit(
    fs.readFileString(traceFilePath).pipe(
      Effect.flatMap((contents) =>
        Effect.uninterruptible(
          Ref.modify(traceTailState, ({ processedChars, remainder }) => {
            if (contents.length <= processedChars) {
              return [[], { processedChars, remainder }];
            }

            const appended = contents.slice(processedChars);
            const combined = remainder + appended;
            const lines = combined.split("\n");
            const nextRemainder = lines.pop() ?? "";

            return [
              lines.map((line) => line.replace(TRAILING_CARRIAGE_RETURN, "")),
              {
                processedChars: contents.length,
                remainder: nextRemainder,
              },
            ];
          }).pipe(
            Effect.flatMap((lines) => Effect.forEach(lines, handleTraceLine, { discard: true })),
          ),
        ),
      ),
      Effect.ignore({ log: true }),
    ),
  );
  const traceFileName = path.basename(traceFilePath);
  yield* Stream.runForEach(fs.watch(traceFilePath), (event) => {
    const eventPath = event.path;
    const isTargetTraceEvent =
      eventPath === traceFilePath ||
      eventPath === traceFileName ||
      path.basename(eventPath) === traceFileName;
    if (!isTargetTraceEvent) return Effect.void;
    return readTraceDelta;
  }).pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

  const finalizeTrace2Monitor = Effect.fn("finalizeTrace2Monitor")(function* () {
    yield* readTraceDelta;
    const finalLine = yield* Ref.modify(traceTailState, ({ processedChars, remainder }) => [
      remainder.trim(),
      {
        processedChars,
        remainder: "",
      },
    ]);
    if (finalLine.length > 0) {
      yield* handleTraceLine(finalLine);
    }
  });

  yield* Effect.addFinalizer(finalizeTrace2Monitor);

  return {
    env: {
      GIT_TRACE2_EVENT: traceFilePath,
    },
    flush: readTraceDelta,
  };
});

const GIT_CHECKOUT_PROGRESS_LINE = /Updating files:\s+(\d+)%\s+\((\d+)\/(\d+)\)/;

export function parseGitCheckoutProgressLine(
  line: string,
): { percent: number; completed: number; total: number } | null {
  const match = GIT_CHECKOUT_PROGRESS_LINE.exec(line);
  if (!match) return null;
  const percent = Number(match[1]);
  const completed = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(percent) || !Number.isFinite(completed) || !Number.isFinite(total)) {
    return null;
  }
  return { percent: Math.max(0, Math.min(100, percent)), completed, total };
}

const OUTPUT_LINE_SEPARATOR = /\r\n|\r|\n/;

const collectOutput = Effect.fnUntraced(function* (
  input: Pick<GitVcsDriver.ExecuteGitInput, "operation" | "cwd" | "args">,
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  maxOutputBytes: number,
  appendTruncationMarker: boolean,
  onLine: ((line: string) => Effect.Effect<void, never>) | undefined,
  keepLineCallbacksAfterTruncation = false,
): Effect.fn.Return<{ readonly text: string; readonly truncated: boolean }, GitCommandError> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const lineDecoder = keepLineCallbacksAfterTruncation && onLine ? new TextDecoder() : null;
  let bytes = 0;
  let text = "";
  let lineBuffer = "";
  let truncated = false;
  // Bound newline-free output; oversized lines are not useful to callbacks.
  const maxPendingLineBytes = 64 * 1024;

  // Git redraws progress with bare CR; treat it as a line break.
  const emitCompleteLines = Effect.fnUntraced(function* (flush: boolean) {
    let separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    while (separator) {
      const line = lineBuffer.slice(0, separator.index);
      lineBuffer = lineBuffer.slice(separator.index + separator[0].length);
      if (line.length > 0 && onLine) {
        yield* onLine(line);
      }
      separator = OUTPUT_LINE_SEPARATOR.exec(lineBuffer);
    }

    if (flush) {
      const trailing = lineBuffer;
      lineBuffer = "";
      if (trailing.length > 0 && onLine) {
        yield* onLine(trailing);
      }
    }
  });

  const processChunk = Effect.fnUntraced(function* (chunk: Uint8Array) {
    if (appendTruncationMarker && truncated) {
      if (lineDecoder) {
        lineBuffer += lineDecoder.decode(chunk, { stream: true });
        yield* emitCompleteLines(false);
        if (lineBuffer.length > maxPendingLineBytes) lineBuffer = "";
      }
      return;
    }
    const nextBytes = bytes + chunk.byteLength;
    if (!appendTruncationMarker && nextBytes > maxOutputBytes) {
      return yield* new GitCommandError({
        ...gitCommandContext(input),
        detail: `Git output exceeded ${maxOutputBytes} bytes and was truncated.`,
        outputLength: nextBytes,
      });
    }

    const chunkToDecode =
      appendTruncationMarker && nextBytes > maxOutputBytes
        ? chunk.subarray(0, Math.max(0, maxOutputBytes - bytes))
        : chunk;
    bytes += chunkToDecode.byteLength;
    truncated = appendTruncationMarker && nextBytes > maxOutputBytes;

    const decoded = decoder.decode(chunkToDecode, { stream: !truncated });
    text += decoded;
    if (onLine) {
      lineBuffer += lineDecoder ? lineDecoder.decode(chunk, { stream: true }) : decoded;
      yield* emitCompleteLines(false);
    }
  });

  yield* Stream.runForEach(stream, processChunk).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        new GitCommandError({
          ...gitCommandContext(input),
          detail: "Failed to read Git process output.",
          cause,
        }),
    }),
  );

  const remainder = truncated ? "" : decoder.decode();
  text += remainder;
  if (onLine) {
    lineBuffer += remainder;
    if (lineDecoder) lineBuffer += lineDecoder.decode();
    yield* emitCompleteLines(true);
  }
  return {
    text,
    truncated,
  };
});

/** Windows Git needs core.longpaths beyond MAX_PATH (260); OS LongPathsEnabled alone is insufficient. */
export const windowsLongPathConfigEnv = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv =>
  platform === "win32" ? gitConfigEnv(env, "core.longpaths", "true", platform) : {};

const REMOTE_OR_HEAD_REF_PREFIX = /^refs\/(?:remotes|heads)\//;
const HEADS_REF_PREFIX = /^refs\/heads\//;
const REFS_PREFIX = /^refs\//;
const TRAILING_NEWLINE = /\n$/;
const REGEX_SPECIAL_CHARACTER = /[.*+?^${}()|[\]\\]/g;
const SHORT_REF_PATTERN = /^refs\/remotes\//;
const WHITESPACE_RUN = /\s+/;
const GITDIR_LINE = /^gitdir:\s*(.+)$/m;
const PATH_SEPARATOR = /[\\/]/;
const COMMIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const DEFAULT_BRANCH_PATTERN = /^refs\/remotes\/origin\//;
const DIRECTORY_NAME_PATTERN = /\//g;
const CONFLICT_MARKER_LINE = /^(?:<{7}|>{7})(?: |\r?$)/m;
const STASH_REFERENCE = /^stash@\{\d+\}$/;
const CREATED_PATTERN = /no local changes to save/i;

export const makeGitVcsDriverCore = Effect.fn("makeGitVcsDriverCore")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { worktreesDir } = yield* ServerConfig.ServerConfig;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const digest = yield* Digest.Digest;
  const hostPlatform = yield* HostProcess.Platform;
  const serviceScope = yield* Effect.scope;
  const statusFetches = new Map<string, Fiber.Fiber<void, GitCommandError>>();
  const statusFetchProcesses = yield* Semaphore.make(4);

  const executeRaw: GitVcsDriver.GitVcsDriver["Service"]["execute"] = Effect.fnUntraced(
    function* (input) {
      const commandInput = {
        ...input,
        args: [...input.args],
      } as const;
      const timeoutMs = input.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : input.timeoutMs;
      const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      const appendTruncationMarker = input.appendTruncationMarker ?? false;

      const runGitCommand = Effect.fn("runGitCommand")(function* () {
        const trace2Monitor = yield* createTrace2Monitor(commandInput, input.progress).pipe(
          Effect.provideService(Path.Path, path),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...gitCommandContext(commandInput),
                detail: "Failed to create Git trace monitor.",
                cause,
              }),
          ),
        );
        const baseEnv = {
          ...process.env,
          // Concurrent status polls must not take index.lock to save refreshed indexes.
          GIT_OPTIONAL_LOCKS: "0",
          ...input.env,
          ...trace2Monitor.env,
        };
        const env = gitSpawnEnv(baseEnv, hostPlatform);
        const spawnEnv = { ...env, ...windowsLongPathConfigEnv(hostPlatform, env) };
        const resolved = yield* resolveSpawnCommand("git", [], { env: spawnEnv });
        // cmd wrappers truncate multiline commits; leave git.cmd handling to Node lookup.
        const executable = resolved.shell ? "git" : resolved.command;
        const runProcess = Effect.gen(function* () {
          const child = yield* commandSpawner
            .spawn(
              ChildProcess.make(executable, commandInput.args, {
                cwd: commandInput.cwd,
                env: spawnEnv,
                forceKillAfter: input.forceKillAfterMs,
                ...(runsGitWithoutConsole(hostPlatform, executable, commandInput.args)
                  ? { detached: true, windowsHide: true }
                  : {}),
              }),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new GitCommandError({
                    ...gitCommandContext(commandInput),
                    detail: "Failed to spawn Git process.",
                    cause,
                  }),
              ),
            );

          return yield* Effect.all(
            [
              collectOutput(
                commandInput,
                child.stdout,
                maxOutputBytes,
                appendTruncationMarker,
                input.progress?.onStdoutLine,
                input.keepLineCallbacksAfterTruncation,
              ),
              collectOutput(
                commandInput,
                child.stderr,
                maxOutputBytes,
                appendTruncationMarker,
                input.progress?.onStderrLine,
                input.keepLineCallbacksAfterTruncation,
              ),
              child.exitCode.pipe(
                Effect.mapError(
                  (cause) =>
                    new GitCommandError({
                      ...gitCommandContext(commandInput),
                      detail: "Failed to read Git process exit code.",
                      cause,
                    }),
                ),
              ),
              input.stdin === undefined
                ? Effect.void
                : Stream.run(Stream.encodeText(Stream.make(input.stdin)), child.stdin).pipe(
                    Effect.mapError(
                      (cause) =>
                        new GitCommandError({
                          ...gitCommandContext(commandInput),
                          detail: "Failed to write Git process input.",
                          cause,
                        }),
                    ),
                  ),
            ],
            { concurrency: "unbounded" },
          ).pipe(Effect.map(([stdout, stderr, exitCode]) => [stdout, stderr, exitCode] as const));
        });

        let [stdout, stderr, exitCode] = yield* runProcess;
        // Windows can refuse to open .git/config while another Git renames a new one into place, and
        // a worktree add reads it for as long as its hooks run, so the reader starts again instead of
        // waiting. Git removes what a failed add made, except when a post-checkout hook is what failed:
        // the second start then stops at that folder.
        for (
          let retry = 0;
          hostPlatform === "win32" &&
          retry < UNREADABLE_CONFIG_RETRIES &&
          exitCode === 128 &&
          isUnreadableConfig(stderr.text);
          retry += 1
        ) {
          [stdout, stderr, exitCode] = yield* runProcess;
        }
        yield* trace2Monitor.flush;

        if (!input.allowNonZeroExit && exitCode !== 0) {
          const reason = classifyGitFailure(stderr.text);
          return yield* new GitCommandError({
            ...gitCommandContext(commandInput),
            ...(reason === null ? {} : { reason }),
            detail: gitFailureDetail(reason),
            exitCode,
            stdoutLength: stdout.text.length,
            stderrLength: stderr.text.length,
          });
        }

        return {
          exitCode,
          stdout: stdout.text,
          stderr: stderr.text,
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        } satisfies GitVcsDriver.ExecuteGitResult;
      });

      const execution = runGitCommand().pipe(Effect.scoped);
      if (timeoutMs === null) {
        return yield* execution;
      }

      return yield* execution.pipe(
        Effect.timeoutOption(timeoutMs),
        Effect.flatMap((result) =>
          Effect.fromOption(
            result,
            () =>
              new GitCommandError({
                ...gitCommandContext(commandInput),
                detail: "Git command timed out.",
              }),
          ),
        ),
      );
    },
  );

  const sharedConfigLocks = new Map<string, Semaphore.Semaphore>();
  const withSharedConfigLock = <A, E>(cwd: string, effect: Effect.Effect<A, E>) =>
    resolveRepositoryPaths(cwd).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((repositoryPaths) => {
        if (repositoryPaths === null) return effect;
        let lock = sharedConfigLocks.get(repositoryPaths.gitCommonDir);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          sharedConfigLocks.set(repositoryPaths.gitCommonDir, lock);
        }
        return lock.withPermit(effect);
      }),
    );

  const execute: GitVcsDriver.GitVcsDriver["Service"]["execute"] = (input) =>
    executeRaw(input).pipe(
      withMetrics({
        counter: gitCommandsTotal,
        timer: gitCommandDuration,
        attributes: {
          operation: input.operation,
        },
      }),
      (execution) =>
        input.timeoutMs === null || (input.timeoutMs ?? DEFAULT_TIMEOUT_MS) > DEFAULT_TIMEOUT_MS
          ? execution
          : Effect.gen(function* () {
              const lane = (yield* GitVcsDriver.BackgroundGitWork)
                ? backgroundGitProcesses
                : gitProcesses;
              return yield* lane.withPermits(1)(execution);
            }),
      Effect.withSpan(input.operation, {
        kind: "client",
        attributes: {
          "git.operation": input.operation,
          "git.cwd": input.cwd,
          "git.args_count": input.args.length,
        },
      }),
      // Outside the process permit: resolving the repository may itself need one.
      (execution) =>
        input.writesSharedConfig ? withSharedConfigLock(input.cwd, execution) : execution,
    );

  const executeGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError> =>
    execute({
      operation,
      cwd,
      args,
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      allowNonZeroExit: true,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.forceKillAfterMs !== undefined
        ? { forceKillAfterMs: options.forceKillAfterMs }
        : {}),
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.appendTruncationMarker !== undefined
        ? { appendTruncationMarker: options.appendTruncationMarker }
        : {}),
      ...(options.progress ? { progress: options.progress } : {}),
      ...(options.writesSharedConfig ? { writesSharedConfig: true } : {}),
    }).pipe(
      Effect.flatMap((result) => {
        if (options.allowNonZeroExit || result.exitCode === 0) {
          return Effect.succeed(result);
        }
        const reason = classifyGitFailure(result.stderr);
        return Effect.fail(
          new GitCommandError({
            ...gitCommandContext({ operation, cwd, args }),
            ...(reason === null ? {} : { reason }),
            detail: options.fallbackErrorDetail ?? gitFailureDetail(reason),
            ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
        );
      }),
    );

  const executeGitWithStableDiagnostics = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<GitVcsDriver.ExecuteGitResult, GitCommandError> =>
    executeGit(operation, cwd, args, {
      ...options,
      env: {
        ...options.env,
        LC_ALL: "C",
      },
    });

  const runGit = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<void, GitCommandError> =>
    executeGit(operation, cwd, args, options).pipe(Effect.asVoid);

  const runGitStdout = (
    operation: string,
    cwd: string,
    args: readonly string[],
    allowNonZeroExit = false,
  ): Effect.Effect<string, GitCommandError> =>
    executeGit(operation, cwd, args, { allowNonZeroExit }).pipe(
      Effect.map((result) => result.stdout),
    );

  // Pre-2.36 Git rejects worktree list -z; normalize its line fallback to NUL records.
  const executeWorktreeList = Effect.fn("executeWorktreeList")(function* (
    operation: string,
    cwd: string,
    gitArgs: readonly string[],
    options: ExecuteGitOptions = {},
  ) {
    const args = [...gitArgs, "worktree", "list", "--porcelain"];
    const result = yield* executeGit(operation, cwd, [...args, "-z"], {
      ...options,
      allowNonZeroExit: true,
    });
    if (result.exitCode === 0) return result;
    const lineResult = yield* executeGit(operation, cwd, args, options);
    return { ...lineResult, stdout: lineResult.stdout.replaceAll("\n", "\0") };
  });

  const runGitStdoutWithOptions = (
    operation: string,
    cwd: string,
    args: readonly string[],
    options: ExecuteGitOptions = {},
  ): Effect.Effect<string, GitCommandError> =>
    executeGit(operation, cwd, args, options).pipe(
      Effect.map((result) =>
        result.stdoutTruncated ? `${result.stdout}${OUTPUT_TRUNCATED_MARKER}` : result.stdout,
      ),
    );

  // Git matches a config's section and variable name case-insensitively and its subsection
  // exactly, so keys are stored in that canonical form.
  const normalizeConfigKey = (key: string): string => {
    const firstDot = key.indexOf(".");
    const lastDot = key.lastIndexOf(".");
    if (firstDot <= 0) return key.toLowerCase();
    if (firstDot === lastDot) {
      return `${key.slice(0, firstDot).toLowerCase()}.${key.slice(firstDot + 1).toLowerCase()}`;
    }
    return (
      `${key.slice(0, firstDot).toLowerCase()}.${key.slice(firstDot + 1, lastDot)}` +
      `.${key.slice(lastDot + 1).toLowerCase()}`
    );
  };
  // Every value a refresh reads comes from one listing; like `git config --get`, the last value
  // of a repeated key wins.
  const parseConfigSnapshot = (raw: string): Omit<GitConfigSnapshot, "hash"> => {
    const values = new Map<string, string>();
    for (const record of raw.split("\0")) {
      if (record.length === 0) continue;
      const separator = record.indexOf("\n");
      const key = normalizeConfigKey(separator < 0 ? record : record.slice(0, separator));
      const value = separator < 0 ? "" : record.slice(separator + 1);
      values.delete(key);
      values.set(key, value);
    }
    const remoteNames: string[] = [];
    for (const key of values.keys()) {
      if (!key.startsWith("remote.")) continue;
      // A remote name may hold dots; the variable after the last dot holds none.
      const lastDot = key.lastIndexOf(".");
      if (lastDot <= "remote.".length) continue;
      const name = key.slice("remote.".length, lastDot);
      if (!remoteNames.includes(name)) remoteNames.push(name);
    }
    return { raw, values, remoteNames };
  };

  const readConfigSnapshot = Effect.fn("GitVcsDriver.readConfigSnapshot")(function* (cwd: string) {
    const result = yield* executeGit(
      "GitVcsDriver.readBaseBranchInputsStamp",
      cwd,
      ["config", "--list", "-z"],
      { allowNonZeroExit: true },
    );
    if (result.exitCode !== 0 || result.stdoutTruncated) return null;
    return {
      ...parseConfigSnapshot(result.stdout),
      hash: Hex.encode(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(result.stdout)),
      ),
    } satisfies GitConfigSnapshot;
  });

  const branchExists = (cwd: string, refName: string): Effect.Effect<boolean, GitCommandError> =>
    executeGit(
      "GitVcsDriver.branchExists",
      cwd,
      ["show-ref", "--verify", "--quiet", `refs/heads/${refName}`],
      {
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const resolveAvailableBranchName = Effect.fn("resolveAvailableBranchName")(function* (
    cwd: string,
    requestedBranch: string,
  ) {
    // Exceeding the limit fails the command, so the set is never built from a partial list.
    const { stdout } = yield* executeGit(
      "GitVcsDriver.resolveAvailableBranchName",
      cwd,
      ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"],
      { maxOutputBytes: 16 * 1024 * 1024 },
    );
    // Reserve case variants too: loose refs can live on case-insensitive filesystems.
    const branches = new Set(
      stdout
        .split("\n")
        .filter(Boolean)
        .map((name) => name.toLowerCase()),
    );
    // A branch nested under a name (`houston-fix/child`) blocks it as surely as one with the name.
    const blockedNames = new Set(branches);
    for (const branch of branches) {
      const branchSegments = branch.split("/");
      for (let index = 1; index < branchSegments.length; index += 1) {
        blockedNames.add(branchSegments.slice(0, index).join("/"));
      }
    }
    // An ancestor ref blocks every suffix beneath it, so flatten to a sibling.
    const segments = requestedBranch.split("/");
    const blockedByParent = segments.some(
      (_, index) => index > 0 && branches.has(segments.slice(0, index).join("/").toLowerCase()),
    );
    const desiredBranch = blockedByParent ? segments.join("-") : requestedBranch;
    if (!blockedNames.has(desiredBranch.toLowerCase())) return desiredBranch;
    for (let suffix = 1; suffix <= 100; suffix += 1) {
      const candidate = `${desiredBranch}-${suffix}`;
      if (!blockedNames.has(candidate.toLowerCase())) return candidate;
    }

    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.renameBranch",
        cwd,
        args: ["branch", "-m", "--", desiredBranch],
      }),
      detail: `Could not find an available branch name for '${desiredBranch}'.`,
    });
  });

  // `--abbrev-ref` prints `remotes/origin/<name>` when a local `origin/<name>` branch exists.
  const readCurrentUpstreamRef = Effect.fn("readCurrentUpstreamRef")(function* (cwd: string) {
    const upstreamRef = yield* runGitStdout(
      "GitVcsDriver.resolveCurrentUpstream",
      cwd,
      ["rev-parse", "--symbolic-full-name", "@{upstream}"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim().replace(REMOTE_OR_HEAD_REF_PREFIX, "")));

    if (upstreamRef.length === 0 || upstreamRef === "@{upstream}") {
      return null;
    }
    return upstreamRef;
  });

  const resolveCurrentUpstream = Effect.fn("resolveCurrentUpstream")(function* (
    cwd: string,
    knownUpstreamRef?: string,
    configSnapshot?: GitConfigSnapshot,
  ) {
    const upstreamRef = knownUpstreamRef ?? (yield* readCurrentUpstreamRef(cwd));
    if (upstreamRef === null) {
      return null;
    }

    const remoteNames = yield* listRemoteNames(cwd, configSnapshot).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );
    return (
      parseUpstreamRefWithRemoteNames(upstreamRef, remoteNames) ??
      parseUpstreamRefByFirstSeparator(upstreamRef)
    );
  });

  const fetchRemoteForStatus = Effect.fn("GitVcsDriver.fetchRemoteForStatus.wait")(function* (
    gitCommonDir: string,
    remoteName: string,
  ) {
    const fetchCwd =
      path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
    // `--no-auto-gc` (a synonym of `--no-auto-maintenance` that older Git also knows) keeps
    // this poll from starting `git gc --auto`. When that gc fails, for example on a repository
    // with missing objects, Git retries it on every fetch and leaves a full-size `tmp_pack_*`
    // behind each time, so a background poll could fill the disk.
    const args = [
      "--git-dir",
      gitCommonDir,
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-auto-gc",
      "--",
      remoteName,
    ];
    const key = `${gitCommonDir}\0${remoteName}`;
    const failure = statusRemoteRefreshFailures.get(key);
    if (failure && (yield* Clock.currentTimeMillis) < failure.retryAt) return;
    const fiber = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const pending = statusFetches.get(key);
        if (pending) return pending;
        // Frequent poll deadlines and disconnected clients must not interrupt a
        // healthy writer. A separate safety limit prevents a hung transport from
        // occupying its worker slot indefinitely.
        const started = yield* executeGit("GitVcsDriver.fetchRemoteForStatus", fetchCwd, args, {
          env: STATUS_UPSTREAM_REFRESH_ENV,
          fallbackErrorDetail: "Background Git fetch exited with a non-zero status.",
          timeoutMs: Duration.toMillis(STATUS_UPSTREAM_FETCH_TIMEOUT),
          forceKillAfterMs: 1_000,
        }).pipe(
          Effect.asVoid,
          Effect.tap(() =>
            Effect.sync(() => {
              statusRemoteRefreshFailures.delete(key);
            }),
          ),
          Effect.tapError(() => recordStatusRemoteRefreshFailure(key)),
          Effect.tapCause((cause) => Effect.logWarning("Background Git fetch failed", cause)),
          statusFetchProcesses.withPermits(1),
          Effect.onExit(() =>
            Effect.sync(() => {
              statusFetches.delete(key);
            }),
          ),
          Effect.forkIn(serviceScope, { startImmediately: false, uninterruptible: false }),
        );
        statusFetches.set(key, started);
        return started;
      }),
    );
    const result = yield* Fiber.join(fiber).pipe(
      Effect.timeoutOption(STATUS_UPSTREAM_REFRESH_TIMEOUT),
    );
    if (Option.isNone(result)) {
      yield* Effect.logDebug(
        "Background Git fetch is still running; using the last fetched references.",
      );
    }
  });

  const readGitCommonDir = Effect.fn("readGitCommonDir")(function* (cwd: string) {
    // Git reports relative paths from the physical cwd, which can differ from a symlink.
    const commonDirResult = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.resolveRepositoryPaths.commonDir",
      cwd,
      ["rev-parse", "--git-common-dir"],
      {
        timeoutMs: 5_000,
        allowNonZeroExit: true,
      },
    );
    if (commonDirResult.exitCode !== 0) {
      const stderr = commonDirResult.stderr.trim();
      if (isNonRepositoryGitStderr(stderr)) {
        return null;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.resolveRepositoryPaths.commonDir",
          cwd,
          args: ["rev-parse", "--git-common-dir"],
        }),
        detail: "Failed to resolve the Git common directory.",
        exitCode: commonDirResult.exitCode,
        stdoutLength: commonDirResult.stdout.length,
        stderrLength: commonDirResult.stderr.length,
      });
    }

    const commonDirOutput = commonDirResult.stdout.trim();
    const physicalCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
    const resolvedGitCommonDir = path.isAbsolute(commonDirOutput)
      ? path.normalize(commonDirOutput)
      : path.resolve(physicalCwd, commonDirOutput);
    return yield* fileSystem
      .realPath(resolvedGitCommonDir)
      .pipe(Effect.orElseSucceed(() => resolvedGitCommonDir));
  });

  const readWorktreeRoot = Effect.fn("readWorktreeRoot")(function* (cwd: string) {
    const result = yield* executeGit(
      "GitVcsDriver.resolveRepositoryPaths.worktreeRoot",
      cwd,
      ["rev-parse", "--show-toplevel"],
      {
        timeoutMs: 5_000,
        allowNonZeroExit: true,
      },
    );
    // Git terminates --show-toplevel with exactly one "\n" on every platform (stdout is
    // binary mode on Windows). Whitespace before it belongs to the path and must survive,
    // because this root becomes the editor target for every repository-relative status path.
    const output = result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
    return result.exitCode === 0 && output.length > 0
      ? path.normalize(path.isAbsolute(output) ? output : path.resolve(cwd, output))
      : null;
  });

  const resolveRepositoryPathsUncached = Effect.fn("resolveRepositoryPathsUncached")(function* (
    cwd: string,
  ): Effect.fn.Return<GitRepositoryPaths | null, GitCommandError> {
    const gitCommonDir = yield* readGitCommonDir(cwd);
    if (gitCommonDir === null) return null;
    const [worktreeRoot, currentBranchResult] = yield* Effect.all(
      [
        readWorktreeRoot(cwd),
        executeGit(
          "GitVcsDriver.resolveRepositoryPaths.currentBranch",
          cwd,
          ["symbolic-ref", "--quiet", "HEAD"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ),
      ],
      { concurrency: 2 },
    );
    // Git reports physical roots, so resolve project aliases before comparing.
    const isAtRepositoryRoot =
      worktreeRoot === null
        ? undefined
        : yield* fileSystem.realPath(cwd).pipe(
            Effect.map((physicalCwd) => path.relative(worktreeRoot, physicalCwd) === ""),
            Effect.orElseSucceed(() => undefined),
          );
    const currentBranch =
      currentBranchResult.exitCode === 0 ? branchNameFromHeadRef(currentBranchResult.stdout) : null;

    return {
      gitCommonDir,
      worktreeRoot,
      isAtRepositoryRoot,
      currentBranch,
    } satisfies GitRepositoryPaths;
  });

  const resolveReviewWorktreeRoot = Effect.fn("resolveReviewWorktreeRoot")(function* (cwd: string) {
    const worktreeRoot = yield* readWorktreeRoot(cwd);
    if (worktreeRoot !== null) return { worktreeRoot, currentBranch: null };
    // Full discovery tells bare and non-repository directories apart from real Git failures.
    return yield* resolveRepositoryPathsUncached(cwd);
  });

  const repositoryPathsCache = yield* Cache.makeWith(
    (cwd: string) => resolveRepositoryPathsUncached(cwd),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null ? NON_REPOSITORY_PATHS_CACHE_TTL : REPOSITORY_PATHS_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const repositoryPathsRefreshCache = yield* Cache.makeWith(
    (cwd: string) =>
      Cache.invalidate(repositoryPathsCache, cwd).pipe(
        Effect.andThen(Cache.get(repositoryPathsCache, cwd)),
      ),
    {
      capacity: REPOSITORY_PATHS_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (repositoryPaths) =>
          repositoryPaths === null
            ? NON_REPOSITORY_PATHS_CACHE_TTL
            : REPOSITORY_PATHS_REFRESH_COALESCE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const normalizeRepositoryPathsCacheKey = (cwd: string) => path.normalize(path.resolve(cwd));
  const resolveRepositoryPaths = (cwd: string, refresh = false) => {
    const cacheKey = normalizeRepositoryPathsCacheKey(cwd);
    return Cache.get(refresh ? repositoryPathsRefreshCache : repositoryPathsCache, cacheKey);
  };

  const defaultBranchCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* executeGit(
          "GitVcsDriver.statusDetails.defaultBranch",
          fetchCwd,
          ["--git-dir", gitCommonDir, "symbolic-ref", "refs/remotes/origin/HEAD"],
          { allowNonZeroExit: true },
        ).pipe(
          Effect.map((result) => {
            if (result.exitCode !== 0) return null;
            return parseDefaultBranchFromRemoteHeadRef(result.stdout, "origin");
          }),
        );
      }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => STATUS_DEFAULT_BRANCH_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const primaryRemoteExistsCache = yield* Cache.makeWith(
    (gitCommonDir: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fetchCwd =
          path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
        return yield* executeGit(
          "GitVcsDriver.statusDetails.primaryRemoteExists",
          fetchCwd,
          ["--git-dir", gitCommonDir, "remote"],
          { allowNonZeroExit: true },
        ).pipe(Effect.map((result) => result.exitCode === 0 && result.stdout.trim().length > 0));
      }),
    {
      capacity: 2_048,
      timeToLive: Exit.match({
        onSuccess: () => STATUS_ORIGIN_EXISTS_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  const invalidateStatusStaticCaches = Effect.fn("GitVcsDriverCore.invalidateStatusStaticCaches")(
    function* (cwd: string, gitCommonDir?: string | null) {
      const commonDir =
        gitCommonDir === undefined
          ? (yield* resolveRepositoryPaths(cwd).pipe(
              Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
            ))?.gitCommonDir
          : gitCommonDir;
      const cacheKey = commonDir ?? normalizeRepositoryPathsCacheKey(cwd);
      yield* Cache.invalidate(defaultBranchCache, cacheKey);
      yield* Cache.invalidate(primaryRemoteExistsCache, cacheKey);
    },
  );

  const resolveGitCommonDir = Effect.fn("resolveGitCommonDir")(function* (cwd: string) {
    const repositoryPaths = yield* resolveRepositoryPaths(cwd);
    if (repositoryPaths !== null) {
      return repositoryPaths.gitCommonDir;
    }
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.resolveGitCommonDir",
        cwd,
        args: ["rev-parse", "--git-common-dir"],
      }),
      detail: "Cannot resolve a Git common directory outside a repository.",
    });
  });

  const statusRemoteRefreshFailures = new Map<string, { count: number; retryAt: number }>();
  const statusRemoteRefreshFailureKey = (cacheKey: StatusRemoteRefreshCacheKey) =>
    `${cacheKey.gitCommonDir}\0${cacheKey.remoteName}`;
  const recordStatusRemoteRefreshFailure = Effect.fn(
    "GitVcsDriver.recordStatusRemoteRefreshFailure",
  )(function* (key: string) {
    const nextCount = (statusRemoteRefreshFailures.get(key)?.count ?? 0) + 1;
    const now = yield* Clock.currentTimeMillis;
    statusRemoteRefreshFailures.delete(key);
    statusRemoteRefreshFailures.set(key, {
      count: nextCount,
      retryAt: now + Duration.toMillis(statusUpstreamRefreshFailureCooldown(nextCount)),
    });
    if (statusRemoteRefreshFailures.size > STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY) {
      const oldestKey = statusRemoteRefreshFailures.keys().next().value;
      if (oldestKey !== undefined) {
        statusRemoteRefreshFailures.delete(oldestKey);
      }
    }
  });
  const refreshStatusRemoteCacheEntry = Effect.fn("refreshStatusRemoteCacheEntry")(function* (
    cacheKey: StatusRemoteRefreshCacheKey,
  ) {
    return yield* fetchRemoteForStatus(cacheKey.gitCommonDir, cacheKey.remoteName).pipe(
      Effect.as(true as const),
    );
  });

  const statusRemoteRefreshCache = yield* Cache.makeWith(refreshStatusRemoteCacheEntry, {
    capacity: STATUS_UPSTREAM_REFRESH_CACHE_CAPACITY,
    // Cache/back off failed fetches while status uses old refs; repeated mounts must not cause subprocess storms.
    timeToLive: (exit, cacheKey) =>
      Exit.isSuccess(exit)
        ? STATUS_UPSTREAM_REFRESH_INTERVAL
        : statusUpstreamRefreshFailureCooldown(
            statusRemoteRefreshFailures.get(statusRemoteRefreshFailureKey(cacheKey))?.count ?? 1,
          ),
  });

  const refreshStatusUpstreamIfStale = Effect.fn("refreshStatusUpstreamIfStale")(function* (
    cwd: string,
    options?: {
      readonly upstreamRef?: string;
      readonly configSnapshot?: GitConfigSnapshot;
    },
  ) {
    const upstream = yield* resolveCurrentUpstream(
      cwd,
      options?.upstreamRef,
      options?.configSnapshot,
    );
    if (!upstream) return;
    const gitCommonDir = yield* resolveGitCommonDir(cwd);
    yield* Cache.get(
      statusRemoteRefreshCache,
      new StatusRemoteRefreshCacheKey({
        gitCommonDir,
        remoteName: upstream.remoteName,
      }),
    ).pipe(Effect.ignore);
  });

  const resolveDefaultBranchName = (
    cwd: string,
    remoteName: string,
  ): Effect.Effect<string | null, GitCommandError> =>
    executeGit(
      "GitVcsDriver.resolveDefaultBranchName",
      cwd,
      ["symbolic-ref", `refs/remotes/${remoteName}/HEAD`],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.map((result) => {
        if (result.exitCode !== 0) {
          return null;
        }
        return parseDefaultBranchFromRemoteHeadRef(result.stdout, remoteName);
      }),
    );

  const remoteBranchExists: GitVcsDriver.GitVcsDriver["Service"]["remoteBranchExists"] = (input) =>
    executeGit(
      "GitVcsDriver.remoteBranchExists",
      input.cwd,
      ["show-ref", "--verify", "--quiet", `refs/remotes/${input.remoteName}/${input.refName}`],
      {
        allowNonZeroExit: true,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const remoteExists: GitVcsDriver.GitVcsDriver["Service"]["remoteExists"] = (input) =>
    executeGit(
      "GitVcsDriver.remoteExists",
      input.cwd,
      ["remote", "get-url", "--", input.remoteName],
      {
        allowNonZeroExit: true,
      },
    ).pipe(Effect.map((result) => result.exitCode === 0));

  const originRemoteExists = (
    cwd: string,
    configSnapshot?: GitConfigSnapshot,
  ): Effect.Effect<boolean, GitCommandError> =>
    configSnapshot !== undefined
      ? Effect.succeed(configSnapshot.remoteNames.includes("origin"))
      : remoteExists({ cwd, remoteName: "origin" });

  const listRemoteNames = (
    cwd: string,
    configSnapshot?: GitConfigSnapshot,
  ): Effect.Effect<ReadonlyArray<string>, GitCommandError> =>
    configSnapshot !== undefined
      ? Effect.succeed(configSnapshot.remoteNames)
      : runGitStdout("GitVcsDriver.listRemoteNames", cwd, ["remote"]).pipe(
          Effect.map(parseRemoteNamesInGitOrder),
        );

  const resolvePublishBranchName = Effect.fn("resolvePublishBranchName")(function* (
    cwd: string,
    branchName: string,
  ) {
    const remoteNames = yield* listRemoteNames(cwd).pipe(Effect.orElseSucceed(() => []));
    const parsedRemoteRef = parseRemoteRefWithRemoteNames(branchName, remoteNames);
    return parsedRemoteRef?.branchName ?? branchName;
  });

  const resolvePrimaryRemoteName = Effect.fn("resolvePrimaryRemoteName")(function* (
    cwd: string,
    configSnapshot?: GitConfigSnapshot,
  ) {
    if (yield* originRemoteExists(cwd, configSnapshot)) {
      return "origin";
    }
    const remotes = yield* listRemoteNames(cwd, configSnapshot);
    const [firstRemote] = remotes;
    if (firstRemote) {
      return firstRemote;
    }
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.resolvePrimaryRemoteName",
        cwd,
        args: ["remote"],
      }),
      detail: "No git remote is configured for this repository.",
    });
  });

  const resolvePushRemoteName = Effect.fn("resolvePushRemoteName")(function* (
    cwd: string,
    refName: string,
  ) {
    const branchPushRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.branchPushRemote",
      cwd,
      ["config", "--get", `branch.${refName}.pushRemote`],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    if (branchPushRemote.length > 0) {
      return branchPushRemote;
    }

    const pushDefaultRemote = yield* runGitStdout(
      "GitVcsDriver.resolvePushRemoteName.remotePushDefault",
      cwd,
      ["config", "--get", "remote.pushDefault"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    if (pushDefaultRemote.length > 0) {
      return pushDefaultRemote;
    }

    return yield* resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
  });

  const ensureRemote: GitVcsDriver.GitVcsDriver["Service"]["ensureRemote"] = Effect.fn(
    "ensureRemote",
  )(function* (input) {
    const preferredName = sanitizeRemoteName(input.preferredName);
    const normalizedTargetUrl = sourceControlDefinitions.repositoryKeyFromRemote(input.url);
    const listRemoteFetchUrls = runGitStdout(
      "GitVcsDriver.ensureRemote.listRemoteUrls",
      input.cwd,
      ["remote", "-v"],
    ).pipe(Effect.map((stdout) => parseRemoteFetchUrls(stdout)));
    const findMatchingRemote = (remoteFetchUrls: Map<string, string>) =>
      Array.from(remoteFetchUrls.entries()).find(
        ([, remoteUrl]) =>
          sourceControlDefinitions.repositoryKeyFromRemote(remoteUrl) === normalizedTargetUrl,
      )?.[0];

    const remoteFetchUrls = yield* listRemoteFetchUrls;
    const existing = findMatchingRemote(remoteFetchUrls);
    if (existing !== undefined) return existing;

    let remoteName = preferredName;
    let suffix = 1;
    while (remoteFetchUrls.has(remoteName)) {
      remoteName = `${preferredName}-${suffix}`;
      suffix += 1;
    }

    return yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.ensureRemote.add",
      input.cwd,
      ["remote", "add", "--", remoteName, input.url],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.as(remoteName),
      // A parallel launch for the same fork may have added it since the listing above.
      Effect.catch((error) =>
        listRemoteFetchUrls.pipe(
          Effect.flatMap((current) => {
            const added = findMatchingRemote(current);
            return added === undefined ? Effect.fail(error) : Effect.succeed(added);
          }),
        ),
      ),
    );
  });

  const resolveComparisonBaseRef = Effect.fn("resolveComparisonBaseRef")(function* (
    cwd: string,
    baseRef: string,
  ) {
    const comparisonRef =
      baseRef.startsWith("refs/heads/") || baseRef.startsWith("refs/remotes/")
        ? baseRef
        : baseRef.includes("/") && !baseRef.startsWith("refs/")
          ? `refs/remotes/${baseRef}`
          : null;
    if (comparisonRef === null) return null;
    const resolved = yield* executeGit(
      "GitVcsDriver.resolveComparisonBaseRef",
      cwd,
      ["show-ref", "--verify", "--quiet", comparisonRef],
      { allowNonZeroExit: true },
    );
    return resolved.exitCode === 0 ? { baseRef, comparisonRef } : null;
  });

  // Tracking may point to a different remote than the primary one. Resolve its
  // full ref so a similarly named local branch or tag cannot shadow it.
  const resolveTrackedRemoteBaseRef = Effect.fn("resolveTrackedRemoteBaseRef")(function* (
    cwd: string,
    refName: string,
  ) {
    const upstream = yield* executeGit(
      "GitVcsDriver.resolveTrackedRemoteBaseRef",
      cwd,
      ["rev-parse", "--symbolic-full-name", `${refName}@{upstream}`],
      { allowNonZeroExit: true },
    );
    const comparisonRef = upstream.stdout.trim();
    if (upstream.exitCode !== 0 || !comparisonRef.startsWith("refs/remotes/")) return null;
    return { baseRef: comparisonRef.slice("refs/remotes/".length), comparisonRef };
  });

  const readCommitTimestamp = (cwd: string, sha: string) =>
    executeGit("GitVcsDriver.readCommitTimestamp", cwd, ["show", "-s", "--format=%ct", sha], {
      allowNonZeroExit: true,
    }).pipe(
      Effect.map((result) => {
        const parsed = Number.parseInt(result.stdout.trim(), 10);
        return Number.isFinite(parsed) ? parsed : 0;
      }),
      Effect.orElseSucceed(() => 0),
    );

  // One process reads the commit times a tied base choice compares.
  const readCommitTimestamps = (cwd: string, shas: ReadonlyArray<string>) =>
    shas.length === 0
      ? Effect.succeed(new Map<string, number>())
      : executeGit(
          "GitVcsDriver.readCommitTimestamp",
          cwd,
          ["log", "--no-walk", "--format=%H %ct", ...shas],
          { allowNonZeroExit: true },
        ).pipe(
          Effect.map((result) => {
            const timestamps = new Map<string, number>();
            for (const line of result.stdout.split("\n")) {
              const [sha, seconds] = line.trim().split(WHITESPACE_RUN);
              const parsed = Number.parseInt(seconds ?? "", 10);
              if (sha !== undefined && Number.isFinite(parsed)) timestamps.set(sha, parsed);
            }
            return timestamps;
          }),
          Effect.orElseSucceed(() => new Map<string, number>()),
        );

  // One process reads the three branch-base keys; like `config --get`, the last value wins.
  const readBranchBaseConfig = Effect.fn("readBranchBaseConfig")(function* (
    cwd: string,
    refName: string,
    configSnapshot?: GitConfigSnapshot,
  ) {
    if (configSnapshot !== undefined) {
      return (key: string) => {
        const value = configSnapshot.values.get(key);
        return value?.trim() || null;
      };
    }
    const escaped = refName.replace(REGEX_SPECIAL_CHARACTER, "\\$&");
    const result = yield* executeGit(
      "GitVcsDriver.readBranchBaseConfig",
      cwd,
      [
        "config",
        "-z",
        "--get-regexp",
        `^branch\\.${escaped}\\.(houston-merge-base-ref|houston-merge-base|gh-merge-base)$`,
      ],
      { allowNonZeroExit: true },
    );
    const values = new Map<string, string>();
    if (result.exitCode === 0) {
      for (const record of result.stdout.split("\0")) {
        const separator = record.indexOf("\n");
        if (separator > 0) values.set(record.slice(0, separator), record.slice(separator + 1));
      }
    }
    return (key: string) => values.get(key)?.trim() || null;
  });

  // Choosing the nearest base already ran merge-base against HEAD; review totals reuse it.
  const knownMergeBases = new WeakMap<object, string>();

  const findBaseBranchRef = Effect.fn("findBaseBranchRef")(function* (
    cwd: string,
    refName: string,
    options: GitVcsDriver.GitResolveBaseBranchOptions | undefined,
    trace: { degraded: boolean },
    configSnapshot?: GitConfigSnapshot,
  ): Effect.fn.Return<GitVcsDriver.GitResolvedBaseBranch | null, GitCommandError> {
    const remoteNames = yield* listRemoteNames(cwd, configSnapshot).pipe(
      Effect.orElseSucceed(() => {
        trace.degraded = true;
        return [];
      }),
    );
    const remoteNamesLongestFirst = remoteNames.toSorted(
      (left, right) => right.length - left.length,
    );
    const primaryRemoteName = yield* resolvePrimaryRemoteName(cwd, configSnapshot).pipe(
      Effect.orElseSucceed(() => {
        trace.degraded = true;
        return null;
      }),
    );

    const toResolvedBase = (
      baseRef: string,
      comparisonRef: string,
    ): GitVcsDriver.GitResolvedBaseBranch => {
      if (comparisonRef.startsWith("refs/heads/")) {
        return {
          baseRef,
          comparisonRef,
          branchName: comparisonRef.slice("refs/heads/".length),
        };
      }
      if (comparisonRef.startsWith("refs/remotes/")) {
        const parsed = parseRemoteRefWithRemoteNames(
          comparisonRef.slice("refs/remotes/".length),
          remoteNamesLongestFirst,
        );
        if (parsed !== null) return { baseRef, comparisonRef, branchName: parsed.branchName };
      }
      return { baseRef, comparisonRef, branchName: baseRef };
    };

    const resolveNamedBase = Effect.fn("resolveNamedBase")(function* (name: string) {
      if (name.length === 0) return null;
      if (name.startsWith("refs/heads/") || name.startsWith("refs/remotes/")) {
        const resolved = yield* resolveComparisonBaseRef(cwd, name);
        return resolved === null ? null : toResolvedBase(name, resolved.comparisonRef);
      }
      const comparison = yield* resolveComparisonBaseRef(cwd, name);
      if (comparison !== null) {
        // A local branch that shares a slash-named remote ref's name is the intended base.
        const localExists = name.includes("/") && (yield* branchExists(cwd, name));
        return toResolvedBase(name, localExists ? `refs/heads/${name}` : comparison.comparisonRef);
      }
      if (
        primaryRemoteName !== null &&
        (yield* remoteBranchExists({
          cwd,
          remoteName: primaryRemoteName,
          refName: name,
        }))
      ) {
        return toResolvedBase(
          `${primaryRemoteName}/${name}`,
          `refs/remotes/${primaryRemoteName}/${name}`,
        );
      }
      if (yield* branchExists(cwd, name)) {
        return toResolvedBase(name, `refs/heads/${name}`);
      }
      return null;
    });

    // 1. The branch's own upstream, unless it is this branch's published copy.
    if (options?.allowUpstream !== false) {
      const tracked = yield* resolveTrackedRemoteBaseRef(cwd, refName);
      if (tracked !== null) {
        const parsed = parseRemoteRefWithRemoteNames(tracked.baseRef, remoteNamesLongestFirst);
        const isOwnPublishedCopy =
          parsed !== null &&
          primaryRemoteName !== null &&
          parsed.remoteName === primaryRemoteName &&
          parsed.branchName === refName;
        if (!isOwnPublishedCopy) return toResolvedBase(tracked.baseRef, tracked.comparisonRef);
      }
    }

    // 2. The base recorded when the volume or worktree was created.
    const branchBaseConfig = yield* readBranchBaseConfig(cwd, refName, configSnapshot);
    const recordedRef = branchBaseConfig(`branch.${refName}.houston-merge-base-ref`);
    if (recordedRef?.startsWith("refs/heads/") || recordedRef?.startsWith("refs/remotes/")) {
      const recordedBase = yield* resolveComparisonBaseRef(cwd, recordedRef);
      if (recordedBase !== null) {
        const shortRef = recordedRef.replace(SHORT_REF_PATTERN, "");
        return toResolvedBase(
          (yield* branchExists(cwd, shortRef)) ? recordedRef : shortRef,
          recordedBase.comparisonRef,
        );
      }
    }
    const recordedBranch = branchBaseConfig(branchBaseConfigKey(refName));
    if (recordedBranch) {
      const recordedBase = yield* resolveNamedBase(recordedBranch);
      if (recordedBase !== null) return recordedBase;
    }

    // 3. An open change request's base, handed in by the caller or recorded by the host tool.
    const changeRequestBase =
      options?.knownChangeRequestBase ?? branchBaseConfig(legacyBranchBaseConfigKey(refName));
    if (changeRequestBase) {
      const resolvedChangeRequestBase = yield* resolveNamedBase(changeRequestBase);
      if (resolvedChangeRequestBase !== null) return resolvedChangeRequestBase;
    }

    // 4. The nearest remote long-lived branch by merge-base.
    const defaultBranch =
      options?.knownOriginDefaultBranch !== undefined
        ? options.knownOriginDefaultBranch
        : primaryRemoteName === null
          ? null
          : yield* resolveDefaultBranchName(cwd, primaryRemoteName).pipe(
              Effect.orElseSucceed(() => null),
            );
    const isCurrentDefaultBranch =
      defaultBranch !== null
        ? refName === defaultBranch
        : refName === "main" || refName === "master";
    if (primaryRemoteName !== null && !isCurrentDefaultBranch) {
      const remotePrefix = `refs/remotes/${primaryRemoteName}`;
      const readMergeBase = (comparisonRef: string) =>
        executeGit(
          "GitVcsDriver.resolveBaseBranchRef.mergeBase",
          cwd,
          ["merge-base", "--end-of-options", comparisonRef, "HEAD"],
          { allowNonZeroExit: true },
        ).pipe(
          Effect.map((result) =>
            result.exitCode === 0 && result.stdout.trim().length > 0 ? result.stdout.trim() : null,
          ),
        );
      type BaseCandidate = { candidate: string; distance: number; mergeBase: string };
      let best: (BaseCandidate & { mergedAt: number }) | null = null;
      // The ahead-behind atom (Git 2.41) gives every candidate's distance in one process.
      const batched = yield* executeGit(
        "GitVcsDriver.resolveBaseBranchRef.remoteBranches",
        cwd,
        ["for-each-ref", "--format=%(refname:short)%00%(ahead-behind:HEAD)", remotePrefix],
        { allowNonZeroExit: true },
      );
      if (batched.exitCode === 0) {
        const byDistance = new Map<number, string[]>();
        for (const line of batched.stdout.split("\n")) {
          const [ref, counts] = line.split("\0");
          if (ref === undefined || counts === undefined) continue;
          const parsed = parseRemoteRefWithRemoteNames(ref.trim(), remoteNamesLongestFirst);
          if (parsed === null) continue;
          if (parsed.branchName === refName || parsed.branchName === "HEAD") continue;
          if (!isLongLivedBaseBranchName(parsed.branchName, defaultBranch)) continue;
          // "<ahead> <behind>": behind counts HEAD's own commits, the old rev-list distance,
          // except with several merge bases (criss-cross history), where the base can differ.
          const behind = Number.parseInt(counts.trim().split(WHITESPACE_RUN)[1] ?? "", 10);
          if (!Number.isFinite(behind)) continue;
          byDistance.set(behind, [...(byDistance.get(behind) ?? []), parsed.branchName]);
        }
        for (const distance of [...byDistance.keys()].toSorted((left, right) => left - right)) {
          const tied = byDistance.get(distance)!;
          // One merge-base per tied candidate; a candidate with no common commit is skipped.
          const withBases = (yield* Effect.forEach(
            tied,
            (candidate) =>
              readMergeBase(`${remotePrefix}/${candidate}`).pipe(
                Effect.map((mergeBase) => (mergeBase === null ? null : { candidate, mergeBase })),
              ),
            { concurrency: 4 },
          )).filter((entry) => entry !== null);
          if (withBases.length === 0) continue;
          if (withBases.length === 1) {
            best = { ...withBases[0]!, distance, mergedAt: 0 };
            break;
          }
          // A tie is broken by the merge base's commit time, then by name.
          const timestamps = yield* readCommitTimestamps(
            cwd,
            withBases.map((entry) => entry.mergeBase),
          );
          let winner = withBases[0]!;
          let winnerAt = timestamps.get(winner.mergeBase) ?? 0;
          for (const entry of withBases.slice(1)) {
            const mergedAt = timestamps.get(entry.mergeBase) ?? 0;
            if (
              mergedAt > winnerAt ||
              (mergedAt === winnerAt && entry.candidate.localeCompare(winner.candidate) < 0)
            ) {
              winner = entry;
              winnerAt = mergedAt;
            }
          }
          best = { ...winner, distance, mergedAt: winnerAt };
          break;
        }
      } else {
        // Older Git keeps today's per-candidate chain.
        const listing = yield* executeGit(
          "GitVcsDriver.resolveBaseBranchRef.remoteBranches",
          cwd,
          ["for-each-ref", "--format=%(refname:short)", remotePrefix],
          { allowNonZeroExit: true },
        );
        if (listing.exitCode !== 0) {
          // A failed listing can pick the default branch instead of the nearest one.
          trace.degraded = true;
        } else {
          for (const line of listing.stdout.split("\n")) {
            const ref = line.trim();
            if (ref.length === 0) continue;
            const parsed = parseRemoteRefWithRemoteNames(ref, remoteNamesLongestFirst);
            if (parsed === null) continue;
            if (parsed.branchName === refName || parsed.branchName === "HEAD") continue;
            if (!isLongLivedBaseBranchName(parsed.branchName, defaultBranch)) continue;
            const mergeBase = yield* readMergeBase(`${remotePrefix}/${parsed.branchName}`);
            if (mergeBase === null) continue;
            const counted = yield* executeGit(
              "GitVcsDriver.resolveBaseBranchRef.distance",
              cwd,
              ["rev-list", "--count", `${mergeBase}..HEAD`],
              { allowNonZeroExit: true },
            );
            const distance = Number.parseInt(counted.stdout.trim(), 10);
            if (counted.exitCode !== 0 || !Number.isFinite(distance)) continue;
            const mergedAt = yield* readCommitTimestamp(cwd, mergeBase);
            if (
              best === null ||
              distance < best.distance ||
              (distance === best.distance &&
                (mergedAt > best.mergedAt ||
                  (mergedAt === best.mergedAt &&
                    parsed.branchName.localeCompare(best.candidate) < 0)))
            ) {
              best = { candidate: parsed.branchName, distance, mergedAt, mergeBase };
            }
          }
        }
      }
      if (best !== null) {
        const resolved = toResolvedBase(
          `${primaryRemoteName}/${best.candidate}`,
          `${remotePrefix}/${best.candidate}`,
        );
        knownMergeBases.set(resolved, best.mergeBase);
        return resolved;
      }
    }

    // 5. The default branch.
    const candidates = [
      primaryRemoteName === null
        ? null
        : primaryRemoteName === "origin" && options?.knownOriginDefaultBranch != null
          ? options.knownOriginDefaultBranch
          : yield* resolveDefaultBranchName(cwd, primaryRemoteName).pipe(
              Effect.orElseSucceed(() => null),
            ),
      ...DEFAULT_BASE_BRANCH_CANDIDATES,
    ];

    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }

      const remotePrefix =
        primaryRemoteName && primaryRemoteName !== "origin" ? `${primaryRemoteName}/` : null;
      const normalizedCandidate = candidate.startsWith("origin/")
        ? candidate.slice("origin/".length)
        : remotePrefix && candidate.startsWith(remotePrefix)
          ? candidate.slice(remotePrefix.length)
          : candidate;
      if (normalizedCandidate.length === 0) {
        continue;
      }
      if (normalizedCandidate === refName) {
        if (options?.allowRemoteOfCurrent) {
          const trackedRemoteBase = yield* resolveTrackedRemoteBaseRef(cwd, refName);
          if (trackedRemoteBase !== null) {
            return toResolvedBase(trackedRemoteBase.baseRef, trackedRemoteBase.comparisonRef);
          }
          if (
            primaryRemoteName &&
            (yield* remoteBranchExists({
              cwd,
              remoteName: primaryRemoteName,
              refName: normalizedCandidate,
            }))
          ) {
            return toResolvedBase(
              `${primaryRemoteName}/${normalizedCandidate}`,
              `refs/remotes/${primaryRemoteName}/${normalizedCandidate}`,
            );
          }
        }
        continue;
      }

      if (
        primaryRemoteName &&
        (yield* remoteBranchExists({
          cwd,
          remoteName: primaryRemoteName,
          refName: normalizedCandidate,
        }))
      ) {
        return toResolvedBase(
          `${primaryRemoteName}/${normalizedCandidate}`,
          `refs/remotes/${primaryRemoteName}/${normalizedCandidate}`,
        );
      }

      if (yield* branchExists(cwd, normalizedCandidate)) {
        return toResolvedBase(normalizedCandidate, `refs/heads/${normalizedCandidate}`);
      }
    }

    return null;
  });

  // The effective config listing covers included, global, system and worktree config. Git writes
  // packed-refs by rename and each loose ref by a rename in its directory, so those stats change
  // whenever a ref could. Cost: one git process, plus a stat and listing per refs directory.
  const readBaseBranchInputsStamp = Effect.fn("GitVcsDriverCore.readBaseBranchInputsStamp")(
    function* (cwd: string, gitCommonDir: string, configSnapshot?: GitConfigSnapshot) {
      let configHash = configSnapshot?.hash;
      if (configHash === undefined) {
        const effectiveConfig = yield* executeGit(
          "GitVcsDriver.readBaseBranchInputsStamp",
          cwd,
          ["config", "--list", "-z"],
          { allowNonZeroExit: true },
        );
        if (effectiveConfig.exitCode !== 0 || effectiveConfig.stdoutTruncated) return null;
        configHash = Hex.encode(
          yield* digest.digest(Digest.sha256, new TextEncoder().encode(effectiveConfig.stdout)),
        );
      }
      const statToken = (target: string) =>
        fileSystem.stat(target).pipe(
          Effect.map(
            (info) =>
              `${Option.getOrElse(info.ino, () => "")}:${info.size}:${Option.match(info.mtime, {
                onNone: () => "",
                onSome: (mtime) => mtime.getTime(),
              })}`,
          ),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("-")),
        );
      const tokens = yield* Effect.forEach(
        ["packed-refs", "reftable/tables.list"],
        (name) => statToken(path.join(gitCommonDir, name)),
        { concurrency: "unbounded" },
      );
      const directories = [
        path.join(gitCommonDir, "refs", "heads"),
        path.join(gitCommonDir, "refs", "remotes"),
      ];
      for (let index = 0; index < directories.length; index++) {
        const directory = directories[index]!;
        tokens.push(`${directory}=${yield* statToken(directory)}`);
        const entries = yield* fileSystem
          .readDirectoryEntries(directory)
          .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed([])));
        for (const entry of entries.toSorted((left, right) =>
          left.name.localeCompare(right.name),
        )) {
          if (entry.type === "Directory") directories.push(path.join(directory, entry.name));
        }
      }
      tokens.push(configHash);
      return tokens.join("\0");
    },
  );
  const baseBranchCache = yield* Cache.makeWith(
    (key: BaseBranchCacheKey) =>
      Effect.suspend(() => {
        const trace = { degraded: false };
        return findBaseBranchRef(
          key.cwd,
          key.refName,
          {
            allowUpstream: key.allowUpstream,
            allowRemoteOfCurrent: key.allowRemoteOfCurrent,
            knownOriginDefaultBranch: key.knownOriginDefaultBranch,
            knownChangeRequestBase: key.knownChangeRequestBase,
          },
          trace,
        ).pipe(Effect.map((base) => ({ base, degraded: trace.degraded })));
      }),
    {
      capacity: BASE_BRANCH_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: () => BASE_BRANCH_CACHE_TTL,
        onFailure: () => Duration.zero,
      }),
    },
  );
  // A resolved base is reused while the refs and config it was resolved from are unchanged, even
  // when the stamp churns (a fetch bumps a refs directory) or the TTL expires. A changed entry is
  // re-resolved exactly as before.
  interface BaseRevalidationEntry {
    readonly inputsStamp: string;
    readonly snapshot: string;
    readonly base: GitVcsDriver.GitResolvedBaseBranch | null;
    readonly degraded: boolean;
  }
  const baseRevalidationEntries = new Map<string, BaseRevalidationEntry>();
  const rememberBaseRevalidationEntry = (key: string, entry: BaseRevalidationEntry) => {
    baseRevalidationEntries.delete(key);
    if (baseRevalidationEntries.size >= BASE_BRANCH_CACHE_CAPACITY) {
      const oldestKey = baseRevalidationEntries.keys().next().value;
      if (oldestKey !== undefined) baseRevalidationEntries.delete(oldestKey);
    }
    baseRevalidationEntries.set(key, entry);
  };
  const baseRevalidationKey = (cacheKey: BaseBranchCacheKey) =>
    [
      cacheKey.cwd,
      cacheKey.refName,
      cacheKey.allowUpstream,
      cacheKey.allowRemoteOfCurrent,
      cacheKey.knownOriginDefaultBranch ?? "",
      cacheKey.knownChangeRequestBase ?? "",
    ].join("\0");
  const configValuesPart = (
    refName: string,
    primaryRemoteName: string | null,
    defaultBranch: string | null,
    configValue: (key: string) => string | null,
  ) =>
    [
      `primary=${primaryRemoteName ?? ""}`,
      `default=${defaultBranch ?? ""}`,
      ...[
        `branch.${refName}.remote`,
        `branch.${refName}.merge`,
        `branch.${refName}.houston-merge-base-ref`,
        `branch.${refName}.houston-merge-base`,
        `branch.${refName}.gh-merge-base`,
        ...(primaryRemoteName !== null ? [`remote.${primaryRemoteName}.url`] : []),
        "remote.origin.url",
      ].map((key) => `${key}=${configValue(key) ?? ""}`),
    ].join("\0");
  const readBaseRevalidationSnapshot = Effect.fn("GitVcsDriverCore.readBaseRevalidationSnapshot")(
    function* (
      cwd: string,
      refName: string,
      options: GitVcsDriver.GitResolveBaseBranchOptions | undefined,
      configSnapshot: GitConfigSnapshot | undefined,
      sameStamp: boolean,
    ) {
      const configValue = (key: string) => configSnapshot?.values.get(key) ?? null;
      // Without a listing an unchanged stamp still proves the config unchanged; a changed one
      // cannot be attributed, so the base is resolved again.
      if (configSnapshot === undefined && !sameStamp) return null;
      const primaryRemoteName = yield* resolvePrimaryRemoteName(cwd, configSnapshot).pipe(
        Effect.orElseSucceed(() => null),
      );
      const defaultBranch =
        options?.knownOriginDefaultBranch !== undefined
          ? options.knownOriginDefaultBranch
          : primaryRemoteName === null
            ? null
            : yield* resolveDefaultBranchName(cwd, primaryRemoteName).pipe(
                Effect.orElseSucceed(() => null),
              );
      const patterns = new Set<string>([`refs/heads/${refName}`]);
      if (primaryRemoteName !== null) {
        patterns.add(`refs/remotes/${primaryRemoteName}`);
        patterns.add(`refs/remotes/${primaryRemoteName}/HEAD`);
      }
      const addBranch = (branch: string) => {
        patterns.add(`refs/heads/${branch}`);
        if (primaryRemoteName !== null) patterns.add(`refs/remotes/${primaryRemoteName}/${branch}`);
      };
      if (defaultBranch !== null) addBranch(defaultBranch);
      for (const candidate of DEFAULT_BASE_BRANCH_CANDIDATES) addBranch(candidate);
      const branchRemote = configValue(`branch.${refName}.remote`);
      const branchMerge = configValue(`branch.${refName}.merge`);
      if (branchRemote !== null && branchMerge !== null && branchRemote !== ".") {
        patterns.add(branchMerge);
        patterns.add(`refs/remotes/${branchRemote}/${branchMerge.replace(HEADS_REF_PREFIX, "")}`);
      }
      for (const key of [
        `branch.${refName}.houston-merge-base-ref`,
        `branch.${refName}.houston-merge-base`,
        `branch.${refName}.gh-merge-base`,
      ]) {
        const value = configValue(key);
        if (value === null) continue;
        patterns.add(value);
        if (!value.startsWith("refs/")) {
          patterns.add(`refs/heads/${value}`);
          // A recorded short base may name another remote (upstream/main); its full refname
          // is refs/remotes/<value>, which a deletion must be noticed from too.
          if (value.includes("/")) patterns.add(`refs/remotes/${value}`);
          if (primaryRemoteName !== null)
            patterns.add(`refs/remotes/${primaryRemoteName}/${value}`);
        }
      }
      const listing = yield* executeGit(
        "GitVcsDriver.resolveBaseBranchRef.revalidate",
        cwd,
        ["for-each-ref", "--format=%(refname)%00%(objectname)", ...patterns],
        { allowNonZeroExit: true },
      );
      if (listing.exitCode !== 0) return null;
      return `${listing.stdout}\0${configValuesPart(refName, primaryRemoteName, defaultBranch, configValue)}`;
    },
  );
  const resolveBaseBranchRef = Effect.fn("resolveBaseBranchRef.cached")(function* (
    cwd: string,
    refName: string,
    options?: GitVcsDriver.GitResolveBaseBranchOptions,
    configSnapshot?: GitConfigSnapshot,
  ): Effect.fn.Return<GitVcsDriver.GitResolvedBaseBranch | null, GitCommandError> {
    // Reuse a resolved repository root when one is cached; a review-only path reads just the
    // common directory instead of resolving the worktree root again.
    const repositoryPathsKey = normalizeRepositoryPathsCacheKey(cwd);
    const gitCommonDir = (yield* Cache.has(repositoryPathsCache, repositoryPathsKey))
      ? ((yield* Cache.get(repositoryPathsCache, repositoryPathsKey))?.gitCommonDir ?? null)
      : yield* readGitCommonDir(cwd).pipe(Effect.orElseSucceed(() => null));
    // The stamp needs one config listing; sharing it with the revalidation costs no process.
    const sharedConfigSnapshot =
      configSnapshot ??
      (gitCommonDir === null
        ? undefined
        : ((yield* readConfigSnapshot(cwd).pipe(Effect.orElseSucceed(() => null))) ?? undefined));
    const inputsStamp =
      gitCommonDir === null
        ? null
        : yield* readBaseBranchInputsStamp(cwd, gitCommonDir, sharedConfigSnapshot).pipe(
            Effect.orElseSucceed(() => null),
          );
    if (inputsStamp === null) {
      return yield* findBaseBranchRef(cwd, refName, options, { degraded: false }, configSnapshot);
    }
    const cacheKey = new BaseBranchCacheKey({
      cwd: normalizeRepositoryPathsCacheKey(cwd),
      refName,
      inputsStamp,
      allowUpstream: options?.allowUpstream !== false,
      allowRemoteOfCurrent: options?.allowRemoteOfCurrent === true,
      knownOriginDefaultBranch: options?.knownOriginDefaultBranch ?? null,
      knownChangeRequestBase: options?.knownChangeRequestBase ?? null,
    });
    const cached = yield* Cache.getOption(baseBranchCache, cacheKey);
    if (Option.isSome(cached)) {
      // A fallback forced by a failed remote lookup must not outlive the failure.
      if (cached.value.degraded) yield* Cache.invalidate(baseBranchCache, cacheKey);
      return cached.value.base;
    }

    const revalidationKey = baseRevalidationKey(cacheKey);
    const previous = baseRevalidationEntries.get(revalidationKey);
    if (previous !== undefined && !previous.degraded) {
      const sameStamp = previous.inputsStamp === inputsStamp;
      const snapshot = yield* readBaseRevalidationSnapshot(
        cwd,
        refName,
        options,
        sharedConfigSnapshot,
        sameStamp,
      ).pipe(Effect.orElseSucceed(() => null));
      if (snapshot !== null && snapshot === previous.snapshot) {
        yield* Effect.annotateCurrentSpan({ reason: sameStamp ? "ttl" : "stamp" });
        yield* Cache.set(baseBranchCache, cacheKey, { base: previous.base, degraded: false });
        rememberBaseRevalidationEntry(revalidationKey, {
          ...previous,
          inputsStamp,
        });
        return previous.base;
      }
    }

    // Reaching here with an unchanged stamp means the entry expired by TTL (or its snapshot
    // read failed); a changed stamp is the only case the stamp explains.
    yield* Effect.annotateCurrentSpan({
      reason:
        previous === undefined ? "cold" : previous.inputsStamp === inputsStamp ? "ttl" : "stamp",
    });
    const trace = { degraded: false };
    const base = yield* findBaseBranchRef(cwd, refName, options, trace, sharedConfigSnapshot);
    const snapshot = trace.degraded
      ? null
      : yield* readBaseRevalidationSnapshot(cwd, refName, options, sharedConfigSnapshot, true).pipe(
          Effect.orElseSucceed(() => null),
        );
    if (snapshot !== null) {
      rememberBaseRevalidationEntry(revalidationKey, {
        inputsStamp,
        snapshot,
        base,
        degraded: trace.degraded,
      });
    }
    yield* Cache.set(baseBranchCache, cacheKey, { base, degraded: trace.degraded });
    return base;
  });

  const computeAheadCountAgainstBase = Effect.fn("computeAheadCountAgainstBase")(function* (
    cwd: string,
    refName: string,
    options?: {
      readonly knownOriginDefaultBranch: string | null;
      readonly configSnapshot?: GitConfigSnapshot;
    },
  ) {
    const base = yield* resolveBaseBranchRef(cwd, refName, options, options?.configSnapshot);
    if (!base) {
      return 0;
    }

    const result = yield* executeGit(
      "GitVcsDriver.computeAheadCountAgainstBase",
      cwd,
      ["rev-list", "--count", "--end-of-options", `${base.comparisonRef}..HEAD`],
      { allowNonZeroExit: true },
    );
    if (result.exitCode !== 0) {
      return 0;
    }

    const parsed = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  });

  interface GitRemoteIdentity {
    readonly headOid: string;
    readonly branchRef: string;
    readonly upstreamRef: string;
  }
  // One process reads HEAD's commit, its branch ref and its upstream ref. Any other shape
  // (detached, unborn, no upstream) falls back to the separate reads.
  const readRemoteIdentity = Effect.fn("GitVcsDriver.readRemoteIdentity")(function* (cwd: string) {
    const result = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetailsRemote.identity",
      cwd,
      ["rev-parse", "HEAD^{commit}", "--symbolic-full-name", "HEAD", "@{upstream}"],
      { allowNonZeroExit: true },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    if (result === null) return { kind: "non-repository" } as const;
    if (result.exitCode !== 0) return { kind: "fallback" } as const;
    const lines = result.stdout.replace(TRAILING_NEWLINE, "").split("\n");
    if (lines.length !== 3) return { kind: "fallback" } as const;
    const [headOid, branchRef, upstreamRef] = lines as [string, string, string];
    if (!HEADS_REF_PREFIX.test(branchRef) || !REFS_PREFIX.test(upstreamRef)) {
      return { kind: "fallback" } as const;
    }
    return { kind: "identity", identity: { headOid, branchRef, upstreamRef } } as const;
  });

  const readStatusDetailsRemote = Effect.fn("readStatusDetailsRemote")(function* (
    cwd: string,
    configSnapshot?: GitConfigSnapshot,
    identity?: GitRemoteIdentity,
  ) {
    let branch: string | null;
    if (identity !== undefined) {
      branch = branchNameFromHeadRef(identity.branchRef);
    } else {
      const branchResult = yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.statusDetailsRemote.branch",
        cwd,
        ["rev-parse", "--symbolic-full-name", "HEAD"],
        { allowNonZeroExit: true },
      ).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );

      if (branchResult === null) {
        return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
      }
      if (branchResult.exitCode !== 0) {
        if (isNonRepositoryGitStderr(branchResult.stderr)) {
          return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
        }
        if (!isUnbornHeadStderr(branchResult.stderr)) {
          return yield* new GitCommandError({
            ...gitCommandContext({
              operation: "GitVcsDriver.statusDetailsRemote.branch",
              cwd,
              args: ["rev-parse", "--symbolic-full-name", "HEAD"],
            }),
            detail: "Git branch lookup failed.",
            exitCode: branchResult.exitCode,
            stdoutLength: branchResult.stdout.length,
            stderrLength: branchResult.stderr.length,
          });
        }

        const branchValue = yield* runGitStdout(
          "GitVcsDriver.statusDetailsRemote.unbornBranch",
          cwd,
          ["symbolic-ref", "--quiet", "HEAD"],
        );
        branch = branchNameFromHeadRef(branchValue);
      } else {
        branch = branchNameFromHeadRef(branchResult.stdout);
      }
    }
    const currentUpstreamRef =
      identity !== undefined
        ? identity.upstreamRef.replace(REMOTE_OR_HEAD_REF_PREFIX, "")
        : yield* readCurrentUpstreamRef(cwd);
    let upstreamRef =
      currentUpstreamRef === null
        ? null
        : (parseUpstreamRefByFirstSeparator(currentUpstreamRef)?.upstreamRef ?? null);
    // Trimming a remote that starts with Unicode whitespace can leave a leading slash.
    if (currentUpstreamRef?.startsWith("/")) {
      upstreamRef = (yield* resolveCurrentUpstream(cwd, currentUpstreamRef))?.upstreamRef ?? null;
    }
    let aheadCount = 0;
    let behindCount = 0;

    if (upstreamRef) {
      const divergence = yield* executeGit(
        "GitVcsDriver.statusDetailsRemote.divergence",
        cwd,
        ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
        { allowNonZeroExit: true },
      );
      if (divergence.exitCode === 0) {
        const [aheadRaw, behindRaw] = divergence.stdout.trim().split(WHITESPACE_RUN);
        const parsedAhead = Number.parseInt(aheadRaw ?? "0", 10);
        const parsedBehind = Number.parseInt(behindRaw ?? "0", 10);
        aheadCount = Number.isFinite(parsedAhead) ? Math.max(0, parsedAhead) : 0;
        behindCount = Number.isFinite(parsedBehind) ? Math.max(0, parsedBehind) : 0;
      }
    } else if (branch) {
      aheadCount = yield* computeAheadCountAgainstBase(cwd, branch, {
        knownOriginDefaultBranch: null,
        ...(configSnapshot !== undefined ? { configSnapshot } : {}),
      }).pipe(Effect.orElseSucceed(() => 0));
    }

    const repositoryPathsKey = normalizeRepositoryPathsCacheKey(cwd);
    const statusCacheKey = (yield* Cache.has(repositoryPathsCache, repositoryPathsKey))
      ? ((yield* Cache.get(repositoryPathsCache, repositoryPathsKey))?.gitCommonDir ?? null)
      : null;
    // The default branch is cached per repository; a tick must not spawn symbolic-ref for it.
    const defaultBranch =
      statusCacheKey === null
        ? yield* resolveDefaultBranchName(cwd, "origin")
        : yield* Cache.get(defaultBranchCache, statusCacheKey).pipe(
            Effect.orElseSucceed(() => null),
          );
    const isDefaultBranch =
      branch !== null &&
      (branch === defaultBranch ||
        (defaultBranch === null && (branch === "main" || branch === "master")));
    const aheadOfDefaultCount =
      branch && !isDefaultBranch
        ? upstreamRef === null
          ? aheadCount
          : yield* computeAheadCountAgainstBase(cwd, branch, {
              knownOriginDefaultBranch: defaultBranch,
              ...(configSnapshot !== undefined ? { configSnapshot } : {}),
            }).pipe(Effect.orElseSucceed(() => 0))
        : 0;

    return {
      isRepo: true,
      defaultBranch,
      isDefaultBranch,
      branch,
      upstreamRef,
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });

  // Git keeps in-progress operation markers in the worktree's own git directory, which a linked
  // worktree reaches through a `gitdir:` file; reading them costs no git process.
  const readPausedOperation = Effect.fn("readPausedOperation")(function* (cwd: string) {
    const dotGit = path.join(cwd, ".git");
    const dotGitInfo = yield* fileSystem.stat(dotGit).pipe(Effect.orElseSucceed(() => null));
    let gitDir: string | null = null;
    if (dotGitInfo?.type === "Directory") {
      gitDir = dotGit;
    } else {
      const contents = yield* fileSystem
        .readFileString(dotGit)
        .pipe(Effect.orElseSucceed(() => ""));
      const target = GITDIR_LINE.exec(contents)?.[1]?.trim();
      if (target !== undefined && target.length > 0) {
        gitDir = path.isAbsolute(target) ? target : path.resolve(cwd, target);
      }
    }
    if (gitDir === null) return undefined;
    const exists = (marker: string) =>
      fileSystem.exists(path.join(gitDir!, marker)).pipe(Effect.orElseSucceed(() => false));
    if (yield* exists("CHERRY_PICK_HEAD")) return "cherry-pick" as const;
    if (yield* exists("MERGE_HEAD")) return "merge" as const;
    if ((yield* exists("rebase-merge")) || (yield* exists("rebase-apply"))) {
      return "rebase" as const;
    }
    // A paused revert shows no banner, so REVERT_HEAD is not read.
    return undefined;
  });

  const readStatusDetailsLocal = Effect.fn("readStatusDetailsLocal")(function* (
    cwd: string,
    options?: GitVcsDriver.GitLocalStatusOptions,
  ) {
    const includeDivergence = options?.includeDivergence !== false;
    const statusArgs = [
      "status",
      "--porcelain=2",
      "--branch",
      "-z",
      ...(includeDivergence ? [] : ["--no-ahead-behind"]),
    ];
    const repositoryPathsCacheKey = normalizeRepositoryPathsCacheKey(cwd);
    // A warm repository-paths entry already holds the index path, so it costs no rev-parse.
    const cachedRepositoryPaths = (yield* Cache.has(repositoryPathsCache, repositoryPathsCacheKey))
      ? yield* Cache.get(repositoryPathsCache, repositoryPathsCacheKey)
      : null;
    const readPaths = (...args: ReadonlyArray<string>) =>
      executeGitWithStableDiagnostics(
        "GitVcsDriver.statusDetails.indexPath",
        cwd,
        ["rev-parse", ...args],
        { allowNonZeroExit: true },
      ).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
    // One process reads the index path, common directory and worktree root on a cold read.
    const paths =
      cachedRepositoryPaths?.indexPath !== undefined
        ? null
        : yield* readPaths(
            "--path-format=absolute",
            "--git-path",
            "index",
            "--git-common-dir",
            "--show-toplevel",
          );
    if (paths === null && cachedRepositoryPaths === null) return NON_REPOSITORY_STATUS_DETAILS;
    if (paths !== null && paths.exitCode !== 0 && isNonRepositoryGitStderr(paths.stderr)) {
      return NON_REPOSITORY_STATUS_DETAILS;
    }
    // Older Git may echo the flag. Newlines in paths also require the separate lookups.
    const pathFields = paths === null ? [] : paths.stdout.replace(TRAILING_NEWLINE, "").split("\n");
    const batchedPaths =
      paths !== null &&
      paths.exitCode === 0 &&
      pathFields.length === 3 &&
      pathFields.every((field) => path.isAbsolute(field))
        ? { index: pathFields[0]!, commonDir: pathFields[1]!, root: pathFields[2]! }
        : null;
    const indexResult =
      batchedPaths !== null || cachedRepositoryPaths?.indexPath !== undefined
        ? undefined
        : yield* readPaths("--git-path", "index");
    if (indexResult === null) return NON_REPOSITORY_STATUS_DETAILS;
    const indexPath =
      batchedPaths?.index ??
      cachedRepositoryPaths?.indexPath ??
      (indexResult?.exitCode === 0
        ? path.isAbsolute(indexResult.stdout.trim())
          ? indexResult.stdout.trim()
          : path.resolve(cwd, indexResult.stdout.trim())
        : undefined);
    if (indexPath !== undefined) {
      const lockPath = `${path.resolve(cwd, indexPath)}.lock`;
      const lockError = new GitCommandError({
        operation: "GitVcsDriver.statusDetails.indexPath",
        command: "git",
        cwd,
        detail: "Git index is locked. Status will resume when the index lock is removed.",
      });
      // Status can succeed while locked, repeatedly running LFS clean filters without caching.
      if (
        yield* fileSystem.exists(lockPath).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                ...lockError,
                detail: "Failed to check the Git index lock.",
                cause,
              }),
          ),
        )
      ) {
        return yield* lockError;
      }
    }
    const repositoryPaths: GitRepositoryPaths | null =
      batchedPaths !== null
        ? {
            gitCommonDir: yield* fileSystem
              .realPath(batchedPaths.commonDir)
              .pipe(Effect.orElseSucceed(() => path.normalize(batchedPaths.commonDir))),
            worktreeRoot: path.normalize(batchedPaths.root),
            isAtRepositoryRoot: undefined,
            currentBranch: null,
            ...(indexPath !== undefined ? { indexPath } : {}),
          }
        : yield* resolveRepositoryPaths(cwd).pipe(
            Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
          );
    const statusCacheKey = repositoryPaths?.gitCommonDir;
    const refsGeneration =
      statusCacheKey === undefined ? undefined : currentListRefsGeneration(statusCacheKey);
    const readStatus = executeGitWithStableDiagnostics(
      "GitVcsDriver.statusDetails.status",
      cwd,
      statusArgs,
      {
        allowNonZeroExit: true,
        maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
      },
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    // diff-index does not read status output, so both spawn together; a non-repository discards it.
    const [statusResult, numstatResult, defaultBranch, hasPrimaryRemote] = yield* Effect.all(
      [
        readStatus,
        // Porcelain diff rewrites indexes despite GIT_OPTIONAL_LOCKS=0; plumbing with -M preserves rename detection.
        executeGitWithStableDiagnostics(
          "GitVcsDriver.statusDetails.numstat",
          cwd,
          ["diff-index", "-M", "--numstat", "-z", "HEAD", "--"],
          { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
        ).pipe(
          Effect.flatMap((result) => {
            if (result.exitCode === 0) return Effect.succeed(parseReviewNumstat(result.stdout));
            if (isUnbornHeadStderr(result.stderr)) {
              return Effect.map(
                Effect.all([
                  runGitStdoutWithOptions(
                    "GitVcsDriver.statusDetails.numstat.unborn",
                    cwd,
                    ["diff-files", "--numstat", "-z"],
                    { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
                  ),
                  runGitStdoutWithOptions(
                    "GitVcsDriver.statusDetails.numstat.unborn.staged",
                    cwd,
                    ["diff", "--cached", "--numstat", "-z"],
                    { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
                  ),
                ]),
                ([unstagedStdout, stagedStdout]) => [
                  ...parseReviewNumstat(stagedStdout),
                  ...parseReviewNumstat(unstagedStdout),
                ],
              );
            }
            return Effect.fail(
              new GitCommandError({
                ...gitCommandContext({
                  operation: "GitVcsDriver.statusDetails.numstat",
                  cwd,
                  args: ["diff-index", "-M", "--numstat", "-z", "HEAD", "--"],
                }),
                detail: "git diff-index HEAD --numstat failed.",
                exitCode: result.exitCode,
                stdoutLength: result.stdout.length,
                stderrLength: result.stderr.length,
              }),
            );
          }),
          Effect.result,
        ),
        statusCacheKey
          ? Cache.get(defaultBranchCache, statusCacheKey).pipe(Effect.orElseSucceed(() => null))
          : resolveDefaultBranchName(cwd, "origin").pipe(Effect.orElseSucceed(() => null)),
        statusCacheKey
          ? Cache.get(primaryRemoteExistsCache, statusCacheKey).pipe(
              Effect.orElseSucceed(() => false),
            )
          : listRemoteNames(cwd).pipe(
              Effect.map((remoteNames) => remoteNames.length > 0),
              Effect.orElseSucceed(() => false),
            ),
      ],
      { concurrency: "unbounded" },
    );
    if (statusResult === null) {
      return NON_REPOSITORY_STATUS_DETAILS;
    }

    if (statusResult.exitCode !== 0) {
      if (isNonRepositoryGitStderr(statusResult.stderr)) {
        return NON_REPOSITORY_STATUS_DETAILS;
      }
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.statusDetails.status",
          cwd,
          args: statusArgs,
        }),
        detail: "Git status failed.",
        exitCode: statusResult.exitCode,
        stdoutLength: statusResult.stdout.length,
        stderrLength: statusResult.stderr.length,
      });
    }

    const numstatEntries = yield* Effect.fromResult(numstatResult);
    const statusStdout = statusResult.stdout;

    let refName: string | null = null;
    let upstreamRef: string | null = null;
    let aheadCount = 0;
    let behindCount = 0;
    let aheadOfDefaultCount = 0;
    let hasWorkingTreeChanges = false;
    const changedFilesWithoutNumstat = new Set<string>();
    const fileStatuses = new Map<string, VcsWorkingTreeFileStatus>();
    const untrackedRoots: string[] = [];
    const conflictedPaths: string[] = [];
    const fileFlags = new Map<
      string,
      { staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean }
    >();
    const setFlags = (
      filePath: string,
      flags: Partial<{
        staged: boolean;
        unstaged: boolean;
        untracked: boolean;
        conflicted: boolean;
      }>,
    ) => {
      const current = fileFlags.get(filePath) ?? {
        staged: false,
        unstaged: false,
        untracked: false,
        conflicted: false,
      };
      fileFlags.set(filePath, { ...current, ...flags });
    };

    const statusRecords = statusStdout.split("\0");
    for (let index = 0; index < statusRecords.length; index++) {
      const line = statusRecords[index]!;
      if (line.startsWith("# branch.head ")) {
        const value = line.slice("# branch.head ".length).trim();
        refName = value.startsWith("(") ? null : value;
        continue;
      }
      if (line.startsWith("# branch.upstream ")) {
        const value = line.slice("# branch.upstream ".length).trim();
        upstreamRef = value.length > 0 ? value : null;
        continue;
      }
      if (includeDivergence && line.startsWith("# branch.ab ")) {
        const value = line.slice("# branch.ab ".length).trim();
        const parsed = parseBranchAb(value);
        aheadCount = parsed.ahead;
        behindCount = parsed.behind;
        continue;
      }
      if (line.length > 0 && !line.startsWith("#")) {
        hasWorkingTreeChanges = true;
        const pathValue = parsePorcelainPath(line);
        if (pathValue) {
          changedFilesWithoutNumstat.add(pathValue);
          const status = parsePorcelainFileStatus(line);
          if (status !== null) fileStatuses.set(pathValue, status);
          if (line.startsWith("? ")) {
            untrackedRoots.push(pathValue);
            setFlags(pathValue, { untracked: true });
          } else if (line.startsWith("u ")) {
            conflictedPaths.push(pathValue);
            setFlags(pathValue, { conflicted: true });
          } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
            // `1 XY ...` / `2 XY ...`: X is the index state, Y the worktree state.
            const indexState = line[2];
            const worktreeState = line[3];
            setFlags(pathValue, {
              staged: indexState !== undefined && indexState !== "." && indexState !== " ",
              unstaged:
                worktreeState !== undefined && worktreeState !== "." && worktreeState !== " ",
            });
          }
        }
        // A rename record is followed by its original path as a separate record. Listing it
        // keeps the deletion selectable when committing only some files.
        if (line.startsWith("2 ")) {
          const originalPath = statusRecords[++index];
          if (originalPath) {
            changedFilesWithoutNumstat.add(originalPath);
            setFlags(originalPath, { staged: true });
            fileStatuses.set(originalPath, "deleted");
          }
        }
      }
    }

    // Warm the repository-paths cache with everything the batched read learned, so a later read
    // starts no rev-parse for the index path. A refs invalidation in between discards it.
    if (batchedPaths !== null && repositoryPaths?.worktreeRoot) {
      const { gitCommonDir, worktreeRoot } = repositoryPaths;
      if (!(yield* Cache.has(repositoryPathsCache, repositoryPathsCacheKey))) {
        const isAtRepositoryRoot = yield* fileSystem.realPath(cwd).pipe(
          Effect.map((physicalCwd) => path.relative(worktreeRoot, physicalCwd) === ""),
          Effect.orElseSucceed(() => undefined),
        );
        if (
          currentListRefsGeneration(gitCommonDir) === refsGeneration &&
          !(yield* Cache.has(repositoryPathsCache, repositoryPathsCacheKey))
        ) {
          yield* Cache.set(repositoryPathsCache, repositoryPathsCacheKey, {
            gitCommonDir,
            worktreeRoot,
            isAtRepositoryRoot,
            currentBranch: refName,
            ...(indexPath !== undefined ? { indexPath } : {}),
          });
        }
      }
    }

    const isDefaultBranch =
      refName !== null &&
      (refName === defaultBranch ||
        (defaultBranch === null && (refName === "main" || refName === "master")));
    const needsFallbackAhead = includeDivergence && !upstreamRef && refName !== null;
    const needsAheadOfDefault = includeDivergence && refName !== null && !isDefaultBranch;
    // A retained snapshot from the caller saves a listing; a failed one falls back to the
    // separate reads instead of being read again. It is read after status so a branch renamed
    // while status ran is still caught by the branch-exists check below. Nothing below reads it
    // when there is no divergence or Changes work, so that case starts no listing at all.
    const needsConfigSnapshot =
      needsFallbackAhead || needsAheadOfDefault || options?.includeBranchChanges === true;
    const providedSnapshot = options?.configSnapshot;
    const configSnapshot = !needsConfigSnapshot
      ? undefined
      : providedSnapshot !== undefined
        ? (providedSnapshot ?? undefined)
        : ((yield* readConfigSnapshot(cwd).pipe(Effect.orElseSucceed(() => null))) ?? undefined);
    const [baseAheadCount, branchChanges] = yield* Effect.all(
      [
        refName !== null && (needsFallbackAhead || needsAheadOfDefault)
          ? computeAheadCountAgainstBase(cwd, refName, {
              knownOriginDefaultBranch: defaultBranch,
              ...(configSnapshot !== undefined ? { configSnapshot } : {}),
            }).pipe(Effect.orElseSucceed(() => 0))
          : Effect.succeed(0),
        options?.includeBranchChanges
          ? readBranchChangeTotals(repositoryPaths?.worktreeRoot ?? cwd, refName, {
              knownOriginDefaultBranch: defaultBranch,
              untrackedRoots,
              ...(configSnapshot !== undefined ? { configSnapshot } : {}),
              ...(indexPath !== undefined ? { indexPath } : {}),
            }).pipe(Effect.orElseSucceed(() => undefined))
          : Effect.undefined,
      ],
      { concurrency: "unbounded" },
    );

    if (needsFallbackAhead) {
      aheadCount = baseAheadCount;
      behindCount = 0;
    }
    if (needsAheadOfDefault) {
      aheadOfDefaultCount = baseAheadCount;
    }

    const fileStatMap = new Map<string, { insertions: number; deletions: number }>();
    for (const entry of numstatEntries) {
      const stat = fileStatMap.get(entry.path) ?? { insertions: 0, deletions: 0 };
      stat.insertions += entry.additions;
      stat.deletions += entry.deletions;
      fileStatMap.set(entry.path, stat);
    }

    let insertions = 0;
    let deletions = 0;
    const statusFlagsOf = (filePath: string) => {
      const flags = fileFlags.get(filePath);
      return flags === undefined
        ? {}
        : {
            staged: flags.staged,
            unstaged: flags.unstaged,
            ...(flags.untracked ? { untracked: true } : {}),
            ...(flags.conflicted ? { conflicted: true } : {}),
          };
    };
    const statusOf = (filePath: string) => {
      const status = fileStatuses.get(filePath);
      return status === undefined ? {} : { status };
    };
    const files = Array.from(fileStatMap.entries()).map(([filePath, stat]) => {
      insertions += stat.insertions;
      deletions += stat.deletions;
      return {
        path: filePath,
        insertions: stat.insertions,
        deletions: stat.deletions,
        ...statusFlagsOf(filePath),
        ...statusOf(filePath),
      };
    });

    for (const filePath of changedFilesWithoutNumstat) {
      if (fileStatMap.has(filePath)) continue;
      files.push({
        path: filePath,
        insertions: 0,
        deletions: 0,
        ...statusFlagsOf(filePath),
        ...statusOf(filePath),
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const pausedKind = yield* readPausedOperation(cwd);

    return {
      isRepo: true,
      hasOriginRemote: hasPrimaryRemote,
      isDefaultBranch,
      branch: refName,
      upstreamRef,
      hasWorkingTreeChanges,
      workingTree: {
        ...(repositoryPaths?.worktreeRoot ? { rootPath: repositoryPaths.worktreeRoot } : {}),
        files,
        insertions,
        deletions,
      },
      ...(branchChanges ? { branchChanges } : {}),
      ...(pausedKind === undefined
        ? {}
        : { pausedOperation: { kind: pausedKind, conflictedPaths } }),
      hasUpstream: upstreamRef !== null,
      aheadCount,
      behindCount,
      aheadOfDefaultCount,
    };
  });

  const statusDetailsLocal: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsLocal"] = Effect.fn(
    "statusDetailsLocal",
  )(function* (cwd, options) {
    return yield* readStatusDetailsLocal(cwd, options);
  });

  const statusDetails: GitVcsDriver.GitVcsDriver["Service"]["statusDetails"] = Effect.fn(
    "statusDetails",
  )(function* (cwd) {
    yield* refreshStatusUpstreamIfStale(cwd).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
      }),
      Effect.ignoreCause({ log: true }),
    );
    return yield* readStatusDetailsLocal(cwd);
  });

  const statusDetailsRemote: GitVcsDriver.GitVcsDriver["Service"]["statusDetailsRemote"] =
    Effect.fn("statusDetailsRemote")(function* (cwd, options) {
      const configSnapshot = options?.configSnapshot ?? undefined;
      // One identity read serves both the upstream refresh and the status read below.
      const identityRead = yield* readRemoteIdentity(cwd);
      if (identityRead.kind === "non-repository") return NON_REPOSITORY_REMOTE_STATUS_DETAILS;
      const identity = identityRead.kind === "identity" ? identityRead.identity : undefined;
      if (options?.refreshUpstream !== false) {
        yield* refreshStatusUpstreamIfStale(cwd, {
          ...(identity !== undefined
            ? { upstreamRef: identity.upstreamRef.replace(REMOTE_OR_HEAD_REF_PREFIX, "") }
            : {}),
          ...(configSnapshot !== undefined ? { configSnapshot } : {}),
        }).pipe(
          Effect.catchTags({
            GitCommandError: (error) =>
              isMissingGitCwdError(error) ? Effect.void : Effect.fail(error),
          }),
          Effect.ignoreCause({ log: true }),
        );
      }
      return yield* readStatusDetailsRemote(cwd, configSnapshot, identity);
    });

  const status: GitVcsDriver.GitVcsDriver["Service"]["status"] = (input) =>
    statusDetails(input.cwd).pipe(
      Effect.map((details) => ({
        isRepo: details.isRepo,
        hasPrimaryRemote: details.hasOriginRemote,
        isDefaultRef: details.isDefaultBranch,
        refName: details.branch,
        hasWorkingTreeChanges: details.hasWorkingTreeChanges,
        workingTree: details.workingTree,
        ...(details.pausedOperation ? { pausedOperation: details.pausedOperation } : {}),
        hasUpstream: details.hasUpstream,
        aheadCount: details.aheadCount,
        behindCount: details.behindCount,
        aheadOfDefaultCount: details.aheadOfDefaultCount,
        pr: null,
      })),
    );

  /**
   * `add` marks a conflicted file resolved whatever it holds, so markers would be committed. A
   * conflict edited but not staged still passes: the app has no way to stage a conflicted file.
   */
  const refuseConflictMarkers = Effect.fnUntraced(function* (cwd: string) {
    const operation = "GitVcsDriver.commit.conflicts";
    const unmerged = yield* runGitStdout(operation, cwd, [
      "ls-files",
      "--unmerged",
      "--full-name",
      "-z",
      "--",
      ":/",
    ]);
    if (unmerged.length === 0) return;
    const root = yield* resolveWorktreeRoot(operation, cwd);
    const paths = new Set(
      unmerged
        .split("\0")
        .filter(Boolean)
        .map((record) => record.slice(record.indexOf("\t") + 1)),
    );
    const marked: Array<string> = [];
    for (const file of paths) {
      // A file deleted to resolve the conflict, or a submodule, has nothing to read.
      const content = yield* fileSystem
        .readFileString(path.join(root, file))
        .pipe(Effect.orElseSucceed(() => ""));
      if (CONFLICT_MARKER_LINE.test(content)) marked.push(file);
    }
    if (marked.length === 0) return;
    const more = marked.length > 10 ? ` and ${marked.length - 10} more` : "";
    return yield* new GitCommandError({
      operation,
      command: "git commit",
      cwd,
      detail: `Nothing was committed. Resolve the conflict markers first in: ${marked.slice(0, 10).join(", ")}${more}.`,
    });
  });

  const stageCommitChanges = Effect.fnUntraced(function* (
    cwd: string,
    filePaths?: readonly string[],
    env?: NodeJS.ProcessEnv,
  ) {
    const config = env
      ? ["-c", "core.splitIndex=false", "-c", "splitIndex.sharedIndexExpire=never"]
      : [];
    if (filePaths && filePaths.length > 0) {
      if (env) {
        yield* refuseConflictMarkers(cwd);
        const head = yield* executeGit(
          "GitVcsDriver.prepareCommitContext.head",
          cwd,
          ["rev-parse", "--verify", "--quiet", "HEAD"],
          { allowNonZeroExit: true },
        );
        // Even with GIT_INDEX_FILE, reset clears the repository's merge state.
        yield* runGit(
          "GitVcsDriver.prepareCommitContext.readTree",
          cwd,
          [...config, "read-tree", ...(head.exitCode === 0 ? ["HEAD"] : ["--empty"])],
          { env },
        );
      } else {
        const mergeHeadPath = yield* runGitStdout("GitVcsDriver.commit.mergeHead", cwd, [
          "rev-parse",
          "--git-path",
          "MERGE_HEAD",
        ]);
        const isMerging = yield* fileSystem.exists(path.resolve(cwd, mergeHeadPath.trim())).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                operation: "GitVcsDriver.commit.mergeHead",
                command: "git commit",
                cwd,
                detail: "Could not check whether a merge is in progress.",
                cause,
              }),
          ),
        );
        // Like git commit --only, reject partial merges before reset can discard their ancestry.
        if (isMerging) {
          return yield* new GitCommandError({
            operation: "GitVcsDriver.commit",
            command: "git commit",
            cwd,
            detail:
              "Cannot commit selected files during a merge. Commit all files to finish the merge.",
          });
        }
        // Before the reset, which would forget which files are unmerged.
        yield* refuseConflictMarkers(cwd);
        yield* runGit("GitVcsDriver.commit.reset", cwd, ["reset", "--quiet"]);
      }
      yield* runGit(
        "GitVcsDriver.commit.addSelected",
        cwd,
        // Status paths are repository-relative, while cwd can be a subdirectory.
        [...config, "add", "-A", "--", ...filePaths.map((file) => `:(top,literal)${file}`)],
        env ? { env } : {},
      );
    } else {
      yield* refuseConflictMarkers(cwd);
      yield* runGit(
        "GitVcsDriver.commit.addAll",
        cwd,
        [...config, "add", "-A"],
        env ? { env } : {},
      );
    }
  });

  const prepareCommitContext: GitVcsDriver.GitVcsDriver["Service"]["prepareCommitContext"] =
    Effect.fn("prepareCommitContext")(function* (cwd, filePaths, options) {
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const indexValue = yield* runGitStdout(
            "GitVcsDriver.prepareCommitContext.indexPath",
            cwd,
            ["rev-parse", "--git-path", "index"],
          );
          const indexPath = path.resolve(cwd, indexValue.trim());
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "houston-commit-index-",
          });
          const tempIndexPath = path.join(directory, "index");
          const env = { GIT_INDEX_FILE: tempIndexPath } satisfies NodeJS.ProcessEnv;
          const config = [
            "-c",
            "core.splitIndex=false",
            "-c",
            "splitIndex.sharedIndexExpire=never",
          ];
          if (yield* fileSystem.exists(indexPath)) {
            const { mtime } = yield* fileSystem.stat(indexPath);
            yield* fileSystem.copyFile(indexPath, tempIndexPath);
            const indexTime = Option.isSome(mtime)
              ? Math.max(0, Math.floor(mtime.value.getTime() / 1000))
              : 0;
            yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
            yield* runGit(
              "GitVcsDriver.prepareCommitContext.expandSplitIndex",
              cwd,
              [...config, "update-index", "--no-split-index"],
              { env },
            );
          } else {
            yield* runGit(
              "GitVcsDriver.prepareCommitContext.emptyIndex",
              cwd,
              [...config, "read-tree", "--empty"],
              { env },
            );
          }
          yield* stageCommitChanges(cwd, filePaths, env);

          const stagedSummary = yield* runGitStdoutWithOptions(
            "GitVcsDriver.prepareCommitContext.stagedSummary",
            cwd,
            // cwd can be a subdirectory; diff.relative would hide changes outside it.
            ["-c", "diff.relative=false", "diff", "--cached", "--name-status"],
            { env, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
          ).pipe(Effect.map((stdout) => stdout.trim()));
          if (stagedSummary.length === 0) {
            return null;
          }

          // A user-supplied message needs change detection, but no patch for generation.
          if (options?.includePatch === false) return { stagedSummary, stagedPatch: "" };

          const stagedPatch = yield* runGitStdoutWithOptions(
            "GitVcsDriver.prepareCommitContext.stagedPatch",
            cwd,
            [
              "-c",
              "diff.relative=false",
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--no-textconv",
              "--cached",
              "--patch",
              "--minimal",
            ],
            {
              env,
              maxOutputBytes: PREPARED_COMMIT_PATCH_MAX_OUTPUT_BYTES,
              appendTruncationMarker: true,
            },
          );

          return {
            stagedSummary,
            stagedPatch,
          };
        }),
      ).pipe(
        Effect.catchTags({
          PlatformError: (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.prepareCommitContext",
              command: "git",
              cwd,
              detail: "Failed to prepare the temporary commit index.",
              cause,
            }),
        }),
      );
    });

  const assertRepoRelativePaths = (
    operation: string,
    cwd: string,
    paths: ReadonlyArray<string>,
  ): Effect.Effect<void, GitCommandError> =>
    Effect.forEach(paths, (file) => {
      // An untracked directory arrives with a trailing separator.
      const normalized = file.endsWith("/") ? file.slice(0, -1) : file;
      const leavesRoot = normalized
        .split(PATH_SEPARATOR)
        .some((segment) => segment.length === 0 || segment === "." || segment === "..");
      return normalized.length === 0 || path.isAbsolute(file) || leavesRoot
        ? Effect.fail(
            new GitCommandError({
              operation,
              command: "git",
              cwd,
              detail: `The path '${file}' must be relative to the repository root and stay inside it.`,
            }),
          )
        : Effect.void;
    }).pipe(Effect.asVoid);

  const resolveWorktreeRoot = (operation: string, cwd: string) =>
    runGitStdout(operation, cwd, ["rev-parse", "--show-toplevel"]).pipe(
      Effect.map((stdout) => stdout.trim()),
    );

  const stageFiles: GitVcsDriver.GitVcsDriver["Service"]["stageFiles"] = Effect.fn("stageFiles")(
    function* (cwd, filePaths) {
      const operation = "GitVcsDriver.stageFiles";
      yield* assertRepoRelativePaths(operation, cwd, filePaths);
      const root = yield* resolveWorktreeRoot(operation, cwd);
      yield* executeGit(operation, root, ["--literal-pathspecs", "add", "--", ...filePaths], {
        fallbackErrorDetail: "git add failed",
      });
    },
  );

  const unstageFiles: GitVcsDriver.GitVcsDriver["Service"]["unstageFiles"] = Effect.fn(
    "unstageFiles",
  )(function* (cwd, filePaths) {
    const operation = "GitVcsDriver.unstageFiles";
    yield* assertRepoRelativePaths(operation, cwd, filePaths);
    const root = yield* resolveWorktreeRoot(operation, cwd);
    const head = yield* executeGit(operation, root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      allowNonZeroExit: true,
    });
    if (head.exitCode === 0) {
      yield* executeGit(
        operation,
        root,
        ["--literal-pathspecs", "reset", "-q", "--", ...filePaths],
        {
          fallbackErrorDetail: "git reset failed",
        },
      );
    } else {
      // An unborn HEAD has nothing to reset to; drop the entries from the index instead.
      yield* executeGit(
        operation,
        root,
        ["--literal-pathspecs", "rm", "--cached", "-q", "-r", "--", ...filePaths],
        {
          fallbackErrorDetail: "git rm --cached failed",
        },
      );
    }
  });

  const isGitMetadataPath = (filePath: string) =>
    filePath.split(PATH_SEPARATOR).some((segment) => segment.toLowerCase() === ".git");

  const assertReportedUntracked = (
    operation: string,
    root: string,
    filePath: string,
  ): Effect.Effect<void, GitCommandError> =>
    runGitStdout(operation, root, [
      "--literal-pathspecs",
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      filePath,
    ]).pipe(
      Effect.flatMap((stdout) => {
        const normalized = filePath.endsWith("/") ? filePath.slice(0, -1) : filePath;
        const reported = stdout
          .split("\0")
          .some((entry) => entry === normalized || entry.startsWith(`${normalized}/`));
        return reported
          ? Effect.void
          : Effect.fail(
              new GitCommandError({
                operation,
                command: "git ls-files",
                cwd: root,
                detail:
                  `Refusing to delete '${filePath}': git does not report it as untracked ` +
                  "(`git ls-files --others --exclude-standard` lists only untracked paths).",
              }),
            );
      }),
    );

  /** Whether restoring `from` would replace something on disk other than the renamed `to`. */
  const renameSourceIsTaken = Effect.fn("renameSourceIsTaken")(function* (
    root: string,
    from: string,
    to: string,
  ) {
    const isLink = (target: string) =>
      fileSystem.readLink(target).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    // Git replaces a file or link standing where a parent folder belongs.
    const segments = from.split("/");
    for (let depth = 1; depth < segments.length; depth++) {
      const parent = segments.slice(0, depth).join("/");
      if (parent === to) return false;
      const absolute = path.join(root, parent);
      if (yield* isLink(absolute)) return true;
      const info = yield* fileSystem.stat(absolute).pipe(Effect.orElseSucceed(() => null));
      if (info === null) return false;
      if (info.type !== "Directory") return true;
    }
    const absolute = path.join(root, from);
    if (yield* isLink(absolute)) return true;
    if (!(yield* fileSystem.exists(absolute).pipe(Effect.orElseSucceed(() => true)))) return false;
    // A rename that only changes case finds the new file under the old name.
    if (from.toLowerCase() !== to.toLowerCase()) return true;
    const names = yield* fileSystem
      .readDirectory(path.dirname(absolute))
      .pipe(Effect.orElseSucceed(() => [path.basename(absolute)]));
    return names.includes(path.basename(absolute));
  });

  /**
   * The old paths of the staged renames among `paths`, so discarding one brings the file back.
   * Refuses when something else now sits at an old path.
   */
  const stagedRenameSources = Effect.fn("stagedRenameSources")(function* (
    operation: string,
    root: string,
    paths: ReadonlyArray<string>,
  ) {
    const sources = new Map<string, string>();
    if (paths.length === 0) return sources;
    // The whole index: a pathspec naming the new path alone would hide the rename.
    const fields = (yield* runGitStdout(operation, root, [
      "diff",
      "--cached",
      "--name-status",
      "-z",
      "--find-renames",
      "--diff-filter=R",
    ])).split("\0");
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const [from, to] = [fields[index + 1]!, fields[index + 2]!];
      if (!paths.includes(to)) continue;
      if (yield* renameSourceIsTaken(root, from, to)) {
        return yield* new GitCommandError({
          operation,
          command: "git restore",
          cwd: root,
          detail: `Discarding the rename of '${from}' to '${to}' would overwrite what is at '${from}' now. Move it away, then try again.`,
        });
      }
      sources.set(to, from);
    }
    return sources;
  });

  const discardFiles: GitVcsDriver.GitVcsDriver["Service"]["discardFiles"] = Effect.fn(
    "discardFiles",
  )(function* (cwd, files) {
    const operation = "GitVcsDriver.discardFiles";
    yield* assertRepoRelativePaths(
      operation,
      cwd,
      files.map((file) => file.path),
    );
    for (const file of files) {
      if (isGitMetadataPath(file.path)) {
        return yield* new GitCommandError({
          operation,
          command: "git",
          cwd,
          detail:
            `The path '${file.path}' is inside the Git metadata directory; ` +
            "discard accepts worktree paths only and never .git or anything under it.",
        });
      }
    }
    const root = yield* resolveWorktreeRoot(operation, cwd);
    const realRoot = yield* fileSystem.realPath(root).pipe(
      Effect.mapError(
        (cause) =>
          new GitCommandError({
            operation,
            command: "git",
            cwd: root,
            detail: `Could not resolve the worktree root '${root}'.`,
            cause,
          }),
      ),
    );
    const renamedFrom = yield* stagedRenameSources(
      operation,
      root,
      files.filter((file) => file.kind === "staged").map((file) => file.path),
    );
    for (const file of files) {
      if (file.kind === "untracked") {
        const absolute = path.resolve(root, file.path);
        const relative = path.relative(root, absolute);
        if (relative.startsWith("..") || path.isAbsolute(relative)) {
          return yield* new GitCommandError({
            operation,
            command: "rm",
            cwd: root,
            detail: `The path '${file.path}' resolves outside the worktree ${root}.`,
          });
        }
        const realParent = yield* fileSystem.realPath(path.dirname(absolute)).pipe(
          Effect.mapError(
            (cause) =>
              new GitCommandError({
                operation,
                command: "rm",
                cwd: root,
                detail: `Could not resolve the parent directory of '${file.path}'.`,
                cause,
              }),
          ),
        );
        if (!isPathWithinRoot(realRoot, realParent)) {
          return yield* new GitCommandError({
            operation,
            command: "rm",
            cwd: root,
            detail:
              `The path '${file.path}' resolves outside the worktree ${root} ` +
              "through a symlinked parent directory.",
          });
        }
        yield* assertReportedUntracked(operation, root, file.path);
        // git clean removes only untracked entries: tracked and ignored files under a directory,
        // nested repositories and symlink targets are left alone.
        yield* executeGit(
          operation,
          root,
          ["--literal-pathspecs", "clean", "-f", "-d", "-q", "--", file.path],
          { fallbackErrorDetail: `git clean failed for the untracked path '${file.path}'` },
        );
      } else {
        const source = renamedFrom.get(file.path);
        // One name at a time, the new one first: names differing only in case are one file.
        for (const target of source === undefined ? [file.path] : [file.path, source]) {
          yield* executeGit(
            operation,
            root,
            file.kind === "staged"
              ? ["--literal-pathspecs", "restore", "--staged", "--worktree", "--", target]
              : ["--literal-pathspecs", "restore", "--", target],
            { fallbackErrorDetail: "git restore failed" },
          );
        }
      }
    }
  });

  const amendCommit: GitVcsDriver.GitVcsDriver["Service"]["amendCommit"] = Effect.fn("amendCommit")(
    function* (cwd, message) {
      const operation = "GitVcsDriver.amendCommit";
      const trimmed = message.trim();
      if (trimmed.length === 0) {
        return yield* new GitCommandError({
          operation,
          command: "git commit --amend",
          cwd,
          detail: "A commit message is required; the message was empty.",
        });
      }
      const sync = yield* readStatusDetailsRemote(cwd);
      if (sync.hasUpstream && sync.aheadCount === 0) {
        return yield* new GitCommandError({
          operation,
          command: "git commit --amend",
          cwd,
          detail:
            `Refusing to amend: HEAD on ${sync.branch ?? "detached HEAD"} is already contained ` +
            `in ${sync.upstreamRef ?? "its upstream"}; amend only unpublished work.`,
        });
      }
      yield* executeGit(operation, cwd, ["commit", "--amend", "-m", trimmed], {
        maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
        fallbackErrorDetail: "git commit --amend failed",
      });
      const commitSha = yield* runGitStdout("GitVcsDriver.amendCommit.revParseHead", cwd, [
        "rev-parse",
        "HEAD",
      ]).pipe(Effect.map((stdout) => stdout.trim()));
      return { commitSha };
    },
  );

  const fetchCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchCurrentBranch"] = Effect.fn(
    "fetchCurrentBranch",
  )(function* (cwd) {
    const operation = "GitVcsDriver.fetchCurrentBranch";
    const remoteName = yield* resolvePrimaryRemoteName(cwd);
    const result = yield* executeGit(operation, cwd, ["fetch", "--prune", remoteName], {
      fallbackErrorDetail: "git fetch failed",
    });
    const summary =
      `${result.stderr}\n${result.stdout}`
        .split(LINE_BREAK)
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? "Fetched";
    return { remoteName, summary: summary.slice(0, 500) };
  });

  const commit: GitVcsDriver.GitVcsDriver["Service"]["commit"] = Effect.fn("commit")(function* (
    cwd,
    subject,
    body,
    options?: GitVcsDriver.GitCommitOptions,
  ) {
    if (options?.stage !== undefined) {
      yield* stageCommitChanges(cwd, options.stage.filePaths);
    }
    const args = ["commit", "-m", subject];
    const trimmedBody = body.trim();
    if (trimmedBody.length > 0) {
      args.push("-m", trimmedBody);
    }
    const progress =
      options?.progress?.onOutputLine === undefined
        ? options?.progress
        : {
            ...options.progress,
            onStdoutLine: (line: string) =>
              options.progress?.onOutputLine?.({ stream: "stdout", text: line }) ?? Effect.void,
            onStderrLine: (line: string) =>
              options.progress?.onOutputLine?.({ stream: "stderr", text: line }) ?? Effect.void,
          };
    yield* executeGit("GitVcsDriver.commit.commit", cwd, args, {
      maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(progress ? { progress } : {}),
    }).pipe(Effect.asVoid);
    const commitSha = yield* runGitStdout("GitVcsDriver.commit.revParseHead", cwd, [
      "rev-parse",
      "HEAD",
    ]).pipe(Effect.map((stdout) => stdout.trim()));

    return { commitSha };
  });

  // `push -u` exits 0 without the upstream when another writer holds the config lock.
  const recordPushedUpstream = Effect.fn("recordPushedUpstream")(
    function* (cwd: string, branch: string, remoteName: string, publishBranch: string) {
      // Without a prior upstream, Git ignores a merge ref with no remote, so losing the second
      // write leaves none rather than a wrong one.
      yield* writeConfigValue({
        cwd,
        key: `branch.${branch}.merge`,
        value: `refs/heads/${publishBranch}`,
      });
      yield* writeConfigValue({ cwd, key: `branch.${branch}.remote`, value: remoteName });
      // Matches what `push -u` sets for a remote upstream.
      const autoSetupRebase = yield* readConfigValue(cwd, "branch.autoSetupRebase");
      if (autoSetupRebase === "always" || autoSetupRebase === "remote") {
        yield* writeConfigValue({ cwd, key: `branch.${branch}.rebase`, value: "true" });
      }
      return true;
    },
    Effect.catch((cause) =>
      Effect.logWarning("pushed, but could not record the branch upstream", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );

  const pushCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pushCurrentBranch"] = Effect.fn(
    "pushCurrentBranch",
  )(function* (cwd, fallbackBranch, options) {
    const details = yield* statusDetails(cwd);
    const branch = details.branch ?? fallbackBranch;
    if (!branch) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pushCurrentBranch",
          cwd,
          args: ["push"],
        }),
        detail: "Cannot push from detached HEAD.",
      });
    }

    const requestedRemoteName = options?.remoteName?.trim() || null;
    if (requestedRemoteName) {
      const publishBranch = yield* resolvePublishBranchName(cwd, branch);
      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushWithRequestedRemote",
        cwd,
        ["push", "--", requestedRemoteName, `HEAD:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${requestedRemoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, requestedRemoteName, publishBranch),
      };
    }

    const hasNoLocalDelta = details.aheadCount === 0 && details.behindCount === 0;
    if (hasNoLocalDelta) {
      if (details.hasUpstream) {
        return {
          status: "skipped_up_to_date" as const,
          branch,
          ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
        };
      }

      const comparableBaseBranch = yield* resolveBaseBranchRef(cwd, branch).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (comparableBaseBranch) {
        const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (!publishRemoteName) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }

        const publishBranch = yield* resolvePublishBranchName(cwd, branch);
        // The configured diff base can contain HEAD while the publish branch is still behind.
        const publishContainsHead = yield* executeGit(
          "GitVcsDriver.pushCurrentBranch.publishContainsHead",
          cwd,
          [
            "merge-base",
            "--is-ancestor",
            "HEAD",
            `refs/remotes/${publishRemoteName}/${publishBranch}`,
          ],
          { allowNonZeroExit: true },
        ).pipe(
          Effect.map((result) => result.exitCode === 0),
          Effect.orElseSucceed(() => false),
        );
        if (publishContainsHead) {
          return {
            status: "skipped_up_to_date" as const,
            branch,
          };
        }
      }
    }

    if (!details.hasUpstream) {
      const publishRemoteName = yield* resolvePushRemoteName(cwd, branch);
      if (!publishRemoteName) {
        return yield* new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.pushCurrentBranch",
            cwd,
            args: ["push"],
          }),
          detail: "Cannot push because no git remote is configured for this repository.",
        });
      }
      const publishBranch = yield* resolvePublishBranchName(cwd, branch);
      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushWithUpstream",
        cwd,
        ["push", "--", publishRemoteName, `HEAD:refs/heads/${publishBranch}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: `${publishRemoteName}/${publishBranch}`,
        setUpstream: yield* recordPushedUpstream(cwd, branch, publishRemoteName, publishBranch),
      };
    }

    const currentUpstream = yield* resolveCurrentUpstream(cwd).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (currentUpstream) {
      // Differently named upstreams are bases, not publish targets; pushing HEAD there would write features to shared branches.
      const isAliasOfUpstreamHead =
        branch === currentUpstream.branchName ||
        (branch.endsWith(`/${currentUpstream.branchName}`) &&
          currentUpstream.upstreamRef.endsWith(`/${branch}`));
      if (!isAliasOfUpstreamHead) {
        const publishRemoteName = yield* resolvePushRemoteName(cwd, branch).pipe(
          Effect.orElseSucceed(() => null),
        );
        const remoteName = publishRemoteName ?? currentUpstream.remoteName;
        const publishBranch = yield* resolvePublishBranchName(cwd, branch);
        // Publishing retargets the upstream, so preserve its comparison base first.
        if ((yield* readBranchBase(cwd, branch)) === null) {
          yield* writeConfigValue({
            cwd,
            key: branchBaseConfigKey(branch),
            value: currentUpstream.branchName,
          });
          if (!(yield* readConfigValue(cwd, `branch.${branch}.houston-merge-base-ref`))) {
            yield* writeConfigValue({
              cwd,
              key: `branch.${branch}.houston-merge-base-ref`,
              value: `refs/remotes/${currentUpstream.upstreamRef}`,
            });
          }
        }
        yield* runGit(
          "GitVcsDriver.pushCurrentBranch.pushOwnBranch",
          cwd,
          ["push", "--", remoteName, `HEAD:refs/heads/${publishBranch}`],
          { timeoutMs: null },
        );
        return {
          status: "pushed" as const,
          branch,
          upstreamBranch: `${remoteName}/${publishBranch}`,
          setUpstream: yield* recordPushedUpstream(cwd, branch, remoteName, publishBranch),
        };
      }

      yield* runGit(
        "GitVcsDriver.pushCurrentBranch.pushUpstream",
        cwd,
        ["push", "--", currentUpstream.remoteName, `HEAD:refs/heads/${currentUpstream.branchName}`],
        { timeoutMs: null },
      );
      return {
        status: "pushed" as const,
        branch,
        upstreamBranch: currentUpstream.upstreamRef,
        setUpstream: false,
      };
    }

    yield* runGit("GitVcsDriver.pushCurrentBranch.push", cwd, ["push"], { timeoutMs: null });
    return {
      status: "pushed" as const,
      branch,
      ...(details.upstreamRef ? { upstreamBranch: details.upstreamRef } : {}),
      setUpstream: false,
    };
  });

  const pullCurrentBranch: GitVcsDriver.GitVcsDriver["Service"]["pullCurrentBranch"] = Effect.fn(
    "pullCurrentBranch",
  )(function* (cwd) {
    const details = yield* readStatusDetailsLocal(cwd);
    const refName = details.branch;
    if (!refName) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Cannot pull from detached HEAD.",
      });
    }
    if (!details.hasUpstream) {
      return yield* new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.pullCurrentBranch",
          cwd,
          args: ["pull", "--ff-only"],
        }),
        detail: "Current branch has no upstream configured. Push with upstream first.",
      });
    }
    const remote = yield* readConfigValue(cwd, `branch.${refName}.remote`);
    if (remote) {
      const gitCommonDir = yield* resolveGitCommonDir(cwd);
      const pending = statusFetches.get(`${gitCommonDir}\0${remote}`);
      // The status wait can finish while its fetch still owns reference locks.
      // Let our existing writer finish before starting the pull's fetch.
      if (pending) yield* Fiber.await(pending);
    }
    const beforeSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.beforeSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));
    // After a successful pull, HEAD before and after decides the result, so its output is not
    // needed. A large fast-forward's diffstat can exceed the output cap, which must not fail a
    // pull Git applied.
    const options = {
      timeoutMs: 30_000,
      appendTruncationMarker: true,
      allowNonZeroExit: true,
      // The pull advances this branch only: no user hook, fsmonitor command or submodule recursion.
      env: confinedGitEnv(process.env, hostPlatform),
    };
    let args = ["pull", "--ff-only"];
    let result = yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.pullCurrentBranch.pull",
      cwd,
      args,
      options,
    );
    if (result.exitCode !== 0 && isRefLockFailure(result.stderr)) {
      const [remote, mergeRefs, currentBranch, currentSha] = yield* Effect.all([
        readConfigValue(cwd, `branch.${refName}.remote`),
        runGitStdout(
          "GitVcsDriver.pullCurrentBranch.mergeRefs",
          cwd,
          ["config", "--get-all", `branch.${refName}.merge`],
          true,
        ).pipe(Effect.map((stdout) => stdout.trim().split("\n").filter(Boolean))),
        runGitStdout(
          "GitVcsDriver.pullCurrentBranch.currentBranch",
          cwd,
          ["symbolic-ref", "--quiet", "HEAD"],
          true,
        ).pipe(Effect.map(branchNameFromHeadRef)),
        runGitStdout("GitVcsDriver.pullCurrentBranch.currentSha", cwd, ["rev-parse", "HEAD"]).pipe(
          Effect.map((stdout) => stdout.trim()),
        ),
      ]);
      // A full fetch can fail on an unrelated branch's lock. Keep that fetch as the
      // default, but retry only the configured upstream before any checkout movement.
      const [mergeRef] = mergeRefs;
      if (
        remote &&
        mergeRef &&
        mergeRefs.length === 1 &&
        currentBranch === refName &&
        currentSha === beforeSha
      ) {
        args = ["pull", "--ff-only", "--", remote, mergeRef];
        result = yield* executeGitWithStableDiagnostics(
          "GitVcsDriver.pullCurrentBranch.pull",
          cwd,
          args,
          options,
        );
      }
    }
    if (result.exitCode !== 0) {
      const reason = classifyGitFailure(result.stderr);
      return yield* new GitCommandError({
        ...gitCommandContext({ operation: "GitVcsDriver.pullCurrentBranch.pull", cwd, args }),
        ...(reason === null ? {} : { reason }),
        detail: fetchFailureDetail(result.stderr) ?? "git pull failed",
        exitCode: result.exitCode,
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    }
    const afterSha = yield* runGitStdout(
      "GitVcsDriver.pullCurrentBranch.afterSha",
      cwd,
      ["rev-parse", "HEAD"],
      true,
    ).pipe(Effect.map((stdout) => stdout.trim()));

    const refreshed = yield* readStatusDetailsLocal(cwd);
    return {
      status: beforeSha.length > 0 && beforeSha === afterSha ? "skipped_up_to_date" : "pulled",
      refName,
      upstreamRef: refreshed.upstreamRef,
    };
  });

  const readRangeContext: GitVcsDriver.GitVcsDriver["Service"]["readRangeContext"] = Effect.fn(
    "readRangeContext",
  )(function* (cwd, baseRef) {
    const commitRange = `${baseRef}..HEAD`;
    const diffRange = `${baseRef}...HEAD`;
    const [commitSummary, diffSummary, diffPatch] = yield* Effect.all(
      [
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.log",
          cwd,
          [
            "log",
            "--oneline",
            "--no-color",
            "--no-decorate",
            "--no-show-signature",
            "--end-of-options",
            commitRange,
          ],
          {
            maxOutputBytes: RANGE_COMMIT_SUMMARY_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.diffStat",
          cwd,
          [
            "-c",
            "diff.relative=false",
            "diff",
            "--stat",
            "--no-color",
            "--end-of-options",
            diffRange,
          ],
          {
            maxOutputBytes: RANGE_DIFF_SUMMARY_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
        runGitStdoutWithOptions(
          "GitVcsDriver.readRangeContext.diffPatch",
          cwd,
          [
            "-c",
            "diff.relative=false",
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--patch",
            "--minimal",
            "--end-of-options",
            diffRange,
          ],
          {
            maxOutputBytes: RANGE_DIFF_PATCH_MAX_OUTPUT_BYTES,
            appendTruncationMarker: true,
          },
        ),
      ],
      { concurrency: "unbounded" },
    );

    return {
      commitSummary,
      diffSummary,
      diffPatch,
    };
  });

  const prepareReviewIndex = Effect.fn("prepareReviewIndex")(function* (
    cwd: string,
    untrackedPaths: ReadonlyArray<string>,
    isolated: boolean,
    knownIndexPath?: string,
  ) {
    const [stagedDeletionsStdout, indexValue] = yield* Effect.all(
      [
        isolated
          ? Effect.succeed("")
          : runGitStdoutWithOptions(
              "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.stagedDeletions",
              cwd,
              [
                "diff",
                "--cached",
                "--no-renames",
                "--name-only",
                "--diff-filter=D",
                "-z",
                "HEAD",
                "--",
              ],
              { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
            ),
        isolated || knownIndexPath !== undefined
          ? Effect.succeed(knownIndexPath ?? "")
          : runGitStdout("GitVcsDriver.readUnifiedWorkingTreeReviewDiff.indexPath", cwd, [
              "rev-parse",
              "--git-path",
              "index",
            ]),
      ],
      { concurrency: 2 },
    );
    const stagedDeletions = new Set(stagedDeletionsStdout.split("\0").filter(Boolean));
    const pathsToAdd = untrackedPaths.filter((relativePath) => !stagedDeletions.has(relativePath));
    if (pathsToAdd.length === 0) return undefined;

    const prefix = `houston-review-index-${process.pid}-`;
    // The pathspec excludes every other entry, so an index holding only the added paths diffs
    // the same as a copy of the real one. Git reads a missing index file as empty.
    const tempIndexPath = isolated
      ? path.join(yield* fileSystem.makeTempDirectoryScoped({ prefix }), "index")
      : yield* fileSystem.makeTempFileScoped({ prefix });
    const env = { GIT_INDEX_FILE: tempIndexPath } satisfies NodeJS.ProcessEnv;
    const tempIndexConfig = [
      "-c",
      "core.splitIndex=false",
      "-c",
      "splitIndex.sharedIndexExpire=never",
    ];
    if (!isolated) {
      const indexPath =
        knownIndexPath ??
        (path.isAbsolute(indexValue.trim())
          ? indexValue.trim()
          : path.resolve(cwd, indexValue.trim()));
      const indexExists = yield* fileSystem.exists(indexPath);
      if (indexExists) {
        const { mtime } = yield* fileSystem.stat(indexPath);
        yield* fileSystem.copyFile(indexPath, tempIndexPath);
        // stat truncates bigint times to ms; floor seconds to avoid making preceding-second files racy.
        const indexTime = Option.isSome(mtime)
          ? Math.max(0, Math.floor(mtime.value.getTime() / 1000))
          : 0;
        yield* fileSystem.utimes(tempIndexPath, indexTime, indexTime);
      } else {
        yield* executeGit("GitVcsDriver.review.emptyIndex", cwd, ["read-tree", "--empty"], {
          env,
        });
      }
      yield* executeGit(
        "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.expandSplitIndex",
        cwd,
        [...tempIndexConfig, "update-index", "--no-split-index"],
        { env },
      );
    }
    yield* executeGit(
      "GitVcsDriver.readUnifiedWorkingTreeReviewDiff.addUntracked",
      cwd,
      [
        ...tempIndexConfig,
        // Avoid redundant tracked-entry pathspec matching in this disposable index.
        "-c",
        "core.preloadIndex=false",
        // Sparse checkout refuses to add untracked files outside the cone, failing the whole review.
        "-c",
        "core.sparseCheckout=false",
        "--literal-pathspecs",
        "add",
        "--intent-to-add",
        "--pathspec-from-file=-",
        "--pathspec-file-nul",
      ],
      { env, stdin: `${pathsToAdd.join("\0")}\0` },
    );
    return env;
  });

  const readEmptyTreeHash = Effect.fn("readEmptyTreeHash")(function* (cwd: string) {
    const stdout = yield* runGitStdout("GitVcsDriver.review.emptyTree", cwd, [
      "hash-object",
      "-t",
      "tree",
      (yield* HostProcess.Platform) === "win32" ? "NUL" : "/dev/null",
    ]);
    return stdout.trim();
  });

  const prepareUntrackedReviewIndex = Effect.fn("prepareUntrackedReviewIndex")(function* (
    cwd: string,
    pathArgs: ReadonlyArray<string>,
    onlyPath?: string,
    knownIndexPath?: string,
  ) {
    // Only the untracked path itself in the pathspec: a rename's tracked previous path needs its
    // real index entry.
    const isolated = onlyPath !== undefined && pathArgs.length === 1;
    const listUntracked = (withTree: boolean) =>
      executeGit(
        "GitVcsDriver.review.listUntracked",
        cwd,
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          ...(withTree ? ["--with-tree=HEAD"] : []),
          "-z",
          "--",
          ...pathArgs,
        ],
        { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, allowNonZeroExit: withTree },
      );
    // An isolated index skips prepareReviewIndex's staged-deletion read, so --with-tree drops them
    // here. It fails only without a HEAD, where nothing can be a staged deletion.
    const untracked = yield* (
      isolated
        ? listUntracked(true).pipe(
            Effect.filterOrElse(
              (result) => result.exitCode === 0,
              () => listUntracked(false),
            ),
          )
        : listUntracked(false)
    ).pipe(Effect.orElseSucceed(() => null));
    if (untracked === null) return null;
    // ls-files lists a nested repository with a trailing slash; its diff path has none.
    const paths = splitNullSeparatedGitStdoutPaths(untracked).filter(
      (candidate) =>
        onlyPath === undefined || candidate === onlyPath || candidate === `${onlyPath}/`,
    );
    if (paths.length === 0) return { env: undefined };
    if (paths.length > REVIEW_UNTRACKED_MAX_FILES) return null;
    const env = yield* prepareReviewIndex(cwd, paths, isolated, knownIndexPath).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(
            new GitCommandError({
              operation: "GitVcsDriver.prepareReviewIndex",
              cwd,
              command: "git diff",
              detail: "Could not prepare the review index.",
              cause,
            }),
          ),
      }),
    );
    return { env };
  });

  const resolveReviewMergeBase = Effect.fn("resolveReviewMergeBase")(function* (
    cwd: string,
    branch: string | null,
    explicitBaseRef?: string,
    knownOriginDefaultBranch: string | null = null,
    configSnapshot?: GitConfigSnapshot,
  ) {
    const base =
      explicitBaseRef !== undefined
        ? ((yield* resolveComparisonBaseRef(cwd, explicitBaseRef)) ?? {
            baseRef: explicitBaseRef,
            comparisonRef:
              !explicitBaseRef.startsWith("refs/") && (yield* branchExists(cwd, explicitBaseRef))
                ? `refs/heads/${explicitBaseRef}`
                : explicitBaseRef,
          })
        : branch
          ? yield* resolveBaseBranchRef(
              cwd,
              branch,
              {
                allowRemoteOfCurrent: true,
                knownOriginDefaultBranch,
              },
              configSnapshot,
            ).pipe(Effect.orElseSucceed(() => null))
          : null;
    if (base === null) return { baseRef: null, mergeBase: "HEAD" };
    const { baseRef, comparisonRef } = base;
    const knownMergeBase = knownMergeBases.get(base);
    if (knownMergeBase !== undefined) return { baseRef, mergeBase: knownMergeBase };
    const args = ["merge-base", "--end-of-options", comparisonRef, "HEAD"];
    const result = yield* executeGit("GitVcsDriver.resolveReviewMergeBase", cwd, args, {
      allowNonZeroExit: true,
    });
    const mergeBase = result.stdout.trim();
    if (result.exitCode !== 0 || mergeBase.length === 0) {
      const head = yield* executeGit(
        "GitVcsDriver.resolveReviewMergeBase.head",
        cwd,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        { allowNonZeroExit: true },
      );
      if (explicitBaseRef === undefined && head.exitCode !== 0) {
        return { baseRef: null, mergeBase: "HEAD" };
      }
      return yield* new GitCommandError({
        ...gitCommandContext({ operation: "GitVcsDriver.resolveReviewMergeBase", cwd, args }),
        detail: `Could not find a common commit between '${baseRef}' and HEAD.`,
        exitCode: result.exitCode,
      });
    }
    return { baseRef, mergeBase };
  });

  const readBranchChangeTotals = Effect.fn("readBranchChangeTotals")(function* (
    cwd: string,
    branch: string | null,
    options?: {
      readonly knownOriginDefaultBranch: string | null;
      readonly untrackedRoots: ReadonlyArray<string>;
      readonly indexPath?: string;
      readonly configSnapshot?: GitConfigSnapshot;
    },
  ) {
    const resolved = yield* resolveReviewMergeBase(
      cwd,
      branch,
      undefined,
      options?.knownOriginDefaultBranch ?? null,
      options?.configSnapshot,
    );
    // A rename after `git status` read HEAD moves the base config away, so the base was guessed.
    const { baseRef, mergeBase } =
      branch === null || (yield* branchExists(cwd, branch))
        ? resolved
        : { baseRef: null, mergeBase: "HEAD" };
    const roots = options?.untrackedRoots ?? [];
    // Bound pathspec matching work and stay below Windows' command-line limit.
    const pathspecs =
      roots.length <= 128 && roots.reduce((length, root) => length + root.length + 16, 0) < 8_000
        ? roots.map((root) => `:(top,literal)${root}`)
        : [];
    // Empty status means no untracked files unless config hides them; then scan the whole tree.
    const untrackedSetting =
      options?.configSnapshot !== undefined
        ? (options.configSnapshot.values.get(normalizeConfigKey("status.showUntrackedFiles")) ??
          null)
        : yield* readConfigValue(cwd, "status.showUntrackedFiles").pipe(
            Effect.orElseSucceed(() => "no"),
          );
    const untracked =
      roots.length === 0 && !untrackedFilesHiddenByConfig(untrackedSetting)
        ? { env: undefined }
        : yield* prepareUntrackedReviewIndex(cwd, pathspecs, undefined, options?.indexPath);
    if (untracked === null) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.readBranchChangeTotals",
        command: "git ls-files",
        cwd,
        detail: "Too many untracked files to count.",
      });
    }
    const readNumstat = (ref: string) =>
      executeGit(
        "GitVcsDriver.readBranchChangeTotals",
        cwd,
        [...REVIEW_DIFF_ARGS, "--numstat", "-z", ref, "--"],
        {
          allowNonZeroExit: true,
          maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES,
          env: untracked.env,
        },
      );
    let result = yield* readNumstat(mergeBase);
    if (result.exitCode !== 0 && mergeBase === "HEAD" && isUnbornHeadStderr(result.stderr)) {
      result = yield* readNumstat(yield* readEmptyTreeHash(cwd));
    }
    if (result.exitCode !== 0) {
      return yield* new GitCommandError({
        operation: "GitVcsDriver.readBranchChangeTotals",
        command: "git diff --numstat",
        cwd,
        detail: "Could not read Changes totals.",
        exitCode: result.exitCode,
      });
    }
    let insertions = 0;
    let deletions = 0;
    for (const file of parseReviewNumstat(result.stdout)) {
      insertions += file.additions;
      deletions += file.deletions;
    }
    return { baseRef, insertions, deletions };
  }, Effect.scoped);

  const reviewCommitError = (cwd: string, detail: string) =>
    new GitCommandError({
      operation: "GitVcsDriver.reviewCommit",
      command: "git cat-file",
      cwd,
      detail,
    });

  const resolveReviewCommit = Effect.fn("resolveReviewCommit")(function* (
    cwd: string,
    sha: string,
  ) {
    if (!COMMIT_HASH.test(sha)) {
      return yield* reviewCommitError(cwd, "Selected commit is invalid or no longer available.");
    }
    const present = yield* executeGit(
      "GitVcsDriver.reviewCommit.present",
      cwd,
      ["cat-file", "-e", `${sha}^{commit}`],
      { allowNonZeroExit: true, env: { GIT_NO_LAZY_FETCH: "1" } },
    );
    if (present.exitCode !== 0) {
      return yield* reviewCommitError(cwd, "Selected commit is invalid or no longer available.");
    }
    // The raw object keeps the parents a shallow clone grafts away, so a boundary is not a root.
    const object = yield* runGitStdout("GitVcsDriver.reviewCommit.parents", cwd, [
      "cat-file",
      "commit",
      sha,
    ]);
    const secondLine = object.split("\n", 2)[1];
    const firstParent = secondLine?.startsWith("parent ") ? secondLine.slice(7) : undefined;
    if (firstParent !== undefined) {
      const parent = yield* executeGit(
        "GitVcsDriver.reviewCommit.parent",
        cwd,
        ["cat-file", "-e", `${firstParent}^{commit}`],
        { allowNonZeroExit: true, env: { GIT_NO_LAZY_FETCH: "1" } },
      );
      if (parent.exitCode !== 0) {
        return yield* reviewCommitError(cwd, "Selected commit's parent is not available locally.");
      }
    }
    return { sha: sha.toLowerCase(), parent: firstParent ?? (yield* readEmptyTreeHash(cwd)) };
  });

  const readReviewCommitMessage = Effect.fn("GitVcsDriver.readReviewCommitMessage")(function* (
    cwd: string,
    sha: string,
  ) {
    const result = yield* executeGit(
      "GitVcsDriver.readReviewCommitMessage",
      cwd,
      ["show", "-s", "--no-notes", "--no-show-signature", "--format=%B", sha],
      { maxOutputBytes: 8_192, appendTruncationMarker: true },
    );
    const endOfSubject = result.stdout.indexOf("\n");
    return {
      subject: result.stdout.slice(0, endOfSubject < 0 ? undefined : endOfSubject).slice(0, 300),
    };
  });

  const getReviewBranchCommits = Effect.fn("getReviewBranchCommits")(function* (
    input: ReviewBranchCommitsInput,
  ) {
    const repository = yield* resolveRepositoryPathsUncached(input.cwd);
    if (!repository?.worktreeRoot) return { commits: [], truncated: false };
    const cwd = repository.worktreeRoot;
    const head = yield* executeGit(
      "GitVcsDriver.getReviewBranchCommits.head",
      cwd,
      ["rev-parse", "--verify", "--quiet", "HEAD"],
      { allowNonZeroExit: true },
    );
    if (head.exitCode !== 0) {
      if (head.exitCode === 1 && head.stderr.trim() === "") {
        return { commits: [], truncated: false };
      }
      return yield* reviewCommitError(cwd, "Could not resolve the current branch commit.");
    }
    const { mergeBase } = yield* resolveReviewMergeBase(
      cwd,
      repository.currentBranch,
      input.baseRef,
    );
    const result = yield* executeGit(
      "GitVcsDriver.getReviewBranchCommits",
      cwd,
      [
        "log",
        "-z",
        "--no-notes",
        "--no-show-signature",
        "--format=%H%x00%s%x00%cI",
        `--max-count=${REVIEW_BRANCH_COMMIT_LIMIT + 1}`,
        `${mergeBase}..HEAD`,
      ],
      {
        maxOutputBytes: REVIEW_BRANCH_COMMIT_MAX_OUTPUT_BYTES,
        appendTruncationMarker: true,
      },
    );
    if (!result.stdoutTruncated && result.stdout.length > 0 && !result.stdout.endsWith("\0")) {
      return yield* reviewCommitError(cwd, "Could not read branch commit metadata.");
    }
    const fields = result.stdout.split("\0");
    const completeFieldCount = fields.length - 1;
    const commits: Array<{ sha: string; subject: string; committedAt: string }> = [];
    for (
      let index = 0;
      index + 2 < completeFieldCount && commits.length <= REVIEW_BRANCH_COMMIT_LIMIT;
      index += 3
    ) {
      const sha = fields[index];
      const subject = fields[index + 1];
      const committedAt = fields[index + 2];
      if (!sha || subject === undefined || !committedAt || !COMMIT_HASH.test(sha)) {
        return yield* reviewCommitError(cwd, "Could not read branch commit metadata.");
      }
      commits.push({ sha, subject: subject.slice(0, REVIEW_BRANCH_SUBJECT_LIMIT), committedAt });
    }
    if (result.stdoutTruncated && commits.length === 0) {
      return yield* reviewCommitError(cwd, "Branch commit metadata exceeds the response limit.");
    }
    return {
      commits: commits.slice(0, REVIEW_BRANCH_COMMIT_LIMIT),
      truncated: result.stdoutTruncated || commits.length > REVIEW_BRANCH_COMMIT_LIMIT,
    };
  });

  const getReviewDiffPreview = Effect.fn("getReviewDiffPreview")(function* (
    input: ReviewDiffPreviewInput,
  ) {
    const pathArgs = input.file
      ? [input.file.path, ...(input.file.previousPath ? [input.file.previousPath] : [])].map(
          (path) => `:(top,literal)${path}`,
        )
      : [];
    const patchLimit = input.file
      ? REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES
      : REVIEW_DIFF_PATCH_MAX_OUTPUT_BYTES;
    const sourceKind = input.file?.sourceKind ?? input.sourceKind;
    const needsCurrentBranch =
      input.commitSha === undefined &&
      input.file?.sourceKind !== "commit" &&
      sourceKind !== "working-tree";
    const repository = yield* (
      needsCurrentBranch
        ? resolveRepositoryPathsUncached(input.cwd)
        : resolveReviewWorktreeRoot(input.cwd)
    ).pipe(
      Effect.catchTags({
        GitCommandError: (error) =>
          isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
      }),
    );
    if (!repository?.worktreeRoot) {
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [],
      };
    }

    const cwd = repository.worktreeRoot;
    const hashDiff = (diff: string, files: ReadonlyArray<ReviewDiffFileStat>) =>
      digest.digest(Digest.sha256, new TextEncoder().encode(JSON.stringify([diff, files]))).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) =>
            new GitCommandError({
              operation: "GitVcsDriver.getReviewDiffPreview.hash",
              command: "crypto.digest SHA-256",
              cwd,
              detail: "Failed to hash review diff.",
              cause,
            }),
        ),
      );
    if (input.commitSha !== undefined || input.file?.sourceKind === "commit") {
      if (!input.commitSha || (input.file && input.file.sourceKind !== "commit")) {
        return yield* reviewCommitError(cwd, "Selected commit request is invalid.");
      }
      const commit = yield* resolveReviewCommit(cwd, input.commitSha);
      const { subject } = yield* readReviewCommitMessage(cwd, commit.sha);
      const diffArgs = [
        ...REVIEW_DIFF_ARGS,
        ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
      ];
      const stat = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.commitStat",
        cwd,
        [...diffArgs, "--numstat", "-z", commit.parent, commit.sha, "--", ...pathArgs],
        { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES },
      );
      const files = parseReviewNumstat(stat.stdout);
      const patch =
        input.metadataOnly && !input.file
          ? { stdout: "", stdoutTruncated: false }
          : yield* executeGit(
              "GitVcsDriver.getReviewDiffPreview.commitPatch",
              cwd,
              [...diffArgs, "--patch", commit.parent, commit.sha, "--", ...pathArgs],
              { maxOutputBytes: patchLimit, appendTruncationMarker: true },
            );
      const diffHash = yield* hashDiff(patch.stdout, files);
      return {
        cwd: input.cwd,
        generatedAt: yield* DateTime.now,
        sources: [
          {
            id: commit.sha,
            kind: "commit" as const,
            title: `Commit ${commit.sha.slice(0, 7)}`,
            ...(subject.trim() ? { commitSubject: subject.trim() } : {}),
            baseRef: commit.parent,
            headRef: commit.sha,
            diff: patch.stdout,
            files,
            diffHash,
            truncated: patch.stdoutTruncated,
            ...(input.metadataOnly && !input.file ? { patchesDeferred: true } : {}),
          },
        ],
      };
    }

    const dirtyRef = sourceKind === "branch-range" ? null : "HEAD";
    const review =
      sourceKind === "working-tree"
        ? { baseRef: input.baseRef ?? null, mergeBase: null }
        : yield* resolveReviewMergeBase(cwd, repository.currentBranch, input.baseRef);

    const diffArgs = [
      ...REVIEW_DIFF_ARGS,
      "--minimal",
      ...(input.ignoreWhitespace ? ["--ignore-all-space"] : []),
    ];
    const readStats = Effect.fn("GitVcsDriver.getReviewDiffPreview.stat")(function* (
      ref: string,
      env?: NodeJS.ProcessEnv,
    ) {
      const args = [...diffArgs, "--numstat", "-z"];
      const result = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        [...args, ref, "--", ...pathArgs],
        { allowNonZeroExit: true, maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
      );
      if (result.exitCode === 0) return { ref, files: parseReviewNumstat(result.stdout) };
      if (ref === "HEAD" && isUnbornHeadStderr(result.stderr)) {
        const emptyTree = yield* readEmptyTreeHash(cwd);
        const stdout = yield* runGitStdoutWithOptions(
          "GitVcsDriver.getReviewDiffPreview.unbornStat",
          cwd,
          [...args, emptyTree, "--", ...pathArgs],
          { maxOutputBytes: REVIEW_METADATA_MAX_OUTPUT_BYTES, env },
        );
        return { ref: emptyTree, files: parseReviewNumstat(stdout) };
      }
      return yield* new GitCommandError({
        operation: "GitVcsDriver.getReviewDiffPreview.stat",
        cwd,
        command: "git diff --numstat",
        detail: "Could not read complete diff statistics.",
        exitCode: result.exitCode,
      });
    });
    const readTrackedDiff = Effect.fn("GitVcsDriver.getReviewDiffPreview.tracked")(function* (
      ref: string | null,
      env?: NodeJS.ProcessEnv,
      metadataOnly = false,
    ) {
      if (ref === null) return { stdout: "", stdoutTruncated: false, files: [] };
      const stat = yield* readStats(ref, env);
      if (metadataOnly || stat.files.length === 0) {
        return { stdout: "", stdoutTruncated: false, files: stat.files };
      }
      const patch = yield* executeGit(
        "GitVcsDriver.getReviewDiffPreview.patch",
        cwd,
        [...diffArgs, "--patch", stat.ref, "--", ...pathArgs],
        { maxOutputBytes: patchLimit, appendTruncationMarker: true, env },
      );
      return { ...patch, files: stat.files };
    });
    const [dirtyTrackedResult, baseResult] = yield* Effect.gen(function* () {
      const untracked = input.trackedOnly
        ? { env: undefined }
        : yield* prepareUntrackedReviewIndex(cwd, pathArgs, input.file?.path);
      const metadataOnly = input.metadataOnly === true && !input.file && untracked !== null;
      const [dirty, base] =
        review.mergeBase === dirtyRef
          ? yield* readTrackedDiff(dirtyRef, untracked?.env, metadataOnly).pipe(
              Effect.map((result) => [result, result] as const),
            )
          : yield* Effect.all(
              [
                readTrackedDiff(dirtyRef, untracked?.env, metadataOnly),
                readTrackedDiff(review.mergeBase, untracked?.env, metadataOnly),
              ],
              { concurrency: 2 },
            );
      if (untracked !== null) return [dirty, base] as const;
      const incomplete = (ref: string | null, result: typeof dirty) =>
        ref === null ? result : { ...result, files: undefined, stdoutTruncated: true };
      return [incomplete(dirtyRef, dirty), incomplete(review.mergeBase, base)] as const;
    }).pipe(Effect.scoped);
    const dirtyFiles = dirtyTrackedResult.files;
    const baseFiles = baseResult.files;
    const dirtyDiff = dirtyTrackedResult.stdout;
    const baseDiff = baseResult.stdout;
    const [dirtyDiffHash, baseDiffHash] = yield* Effect.all([
      hashDiff(dirtyDiff, dirtyFiles ?? []),
      hashDiff(baseDiff, baseFiles ?? []),
    ]);

    const sources: ReviewDiffPreviewSource[] = [
      {
        id: "working-tree",
        kind: "working-tree",
        title: "Uncommitted",
        baseRef: "HEAD",
        headRef: null,
        diff: dirtyDiff,
        ...(dirtyFiles === undefined ? {} : { files: dirtyFiles }),
        diffHash: dirtyDiffHash,
        truncated: dirtyTrackedResult.stdoutTruncated,
        ...(input.metadataOnly && !input.file && dirtyFiles !== undefined
          ? { patchesDeferred: true }
          : {}),
      },
      {
        id: "branch-range",
        kind: "branch-range",
        title: review.baseRef ? `Changes vs ${review.baseRef}` : "Changes",
        baseRef: review.baseRef,
        headRef: repository.currentBranch ?? "HEAD",
        diff: baseDiff,
        ...(baseFiles === undefined ? {} : { files: baseFiles }),
        diffHash: baseDiffHash,
        truncated: baseResult.stdoutTruncated,
        ...(input.metadataOnly && !input.file && baseFiles !== undefined
          ? { patchesDeferred: true }
          : {}),
      },
    ];

    return {
      cwd: input.cwd,
      generatedAt: yield* DateTime.now,
      sources: input.sourceKind
        ? sources.filter((source) => source.kind === input.sourceKind)
        : sources,
      ...(input.trackedOnly ? { incomplete: true } : {}),
    };
  });

  const reviewDiffFileError = (
    input: ReviewDiffFileContentsInput,
    detail: string,
    cause?: unknown,
  ) =>
    new GitCommandError({
      operation: "GitVcsDriver.getReviewDiffFileContents",
      command: "git",
      cwd: input.cwd,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  const isPathWithinRoot = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };

  const readReviewFileAtRevision = Effect.fn("readReviewFileAtRevision")(function* (
    input: ReviewDiffFileContentsInput,
    revision: string,
    relativePath: string,
  ) {
    const result = yield* executeGit(
      "GitVcsDriver.getReviewDiffFileContents.revision",
      input.cwd,
      ["show", "--end-of-options", `${revision}:${relativePath}`],
      { maxOutputBytes: REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES },
    );
    if (result.stdout.includes("\0")) {
      return yield* reviewDiffFileError(input, `Cannot expand binary file '${relativePath}'.`);
    }
    return result.stdout;
  });

  const readWorkingTreeReviewFile = Effect.fn("readWorkingTreeReviewFile")(function* (
    input: ReviewDiffFileContentsInput,
    repositoryRoot: string,
  ) {
    const fileError = (stage: string, detail: string, cause?: unknown) =>
      new GitCommandError({
        operation: `GitVcsDriver.getReviewDiffFileContents.workingTree.${stage}`,
        command: stage,
        cwd: input.cwd,
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    const requestedPath = path.resolve(repositoryRoot, input.newPath);
    if (!isPathWithinRoot(repositoryRoot, requestedPath)) {
      return yield* fileError(
        "path.resolve",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }

    const [realRepositoryRoot, realTarget] = yield* Effect.all([
      fileSystem.realPath(repositoryRoot),
      fileSystem.realPath(requestedPath),
    ]).pipe(
      Effect.mapError((cause) =>
        fileError("fs.realPath", `Could not resolve diff file '${input.newPath}'.`, cause),
      ),
    );
    if (!isPathWithinRoot(realRepositoryRoot, realTarget)) {
      return yield* fileError(
        "fs.realPath",
        `Diff file '${input.newPath}' resolves outside the review workspace.`,
      );
    }
    if (yield* isServerInternalPath(realTarget)) {
      return yield* fileError("fs.realPath", `Diff file '${input.newPath}' is not available.`);
    }

    const info = yield* fileSystem
      .stat(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.stat", `Could not inspect diff file '${input.newPath}'.`, cause),
        ),
      );
    if (info.type !== "File") {
      return yield* fileError("fs.stat", `Diff path '${input.newPath}' is not a file.`);
    }
    if (info.size > BigInt(REVIEW_DIFF_FILE_MAX_OUTPUT_BYTES)) {
      return yield* fileError(
        "fs.stat",
        `Diff file '${input.newPath}' exceeds the 1 MB expansion limit.`,
      );
    }

    const bytes = yield* fileSystem
      .readFile(realTarget)
      .pipe(
        Effect.mapError((cause) =>
          fileError("fs.readFile", `Could not read diff file '${input.newPath}'.`, cause),
        ),
      );
    if (bytes.includes(0)) {
      return yield* fileError("fs.readFile", `Cannot expand binary file '${input.newPath}'.`);
    }
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  });

  const getReviewDiffFileContents = Effect.fn("getReviewDiffFileContents")(function* (
    input: ReviewDiffFileContentsInput,
  ) {
    const repositoryRoot = yield* runGitStdout(
      "GitVcsDriver.getReviewDiffFileContents.repositoryRoot",
      input.cwd,
      ["rev-parse", "--show-toplevel"],
    ).pipe(Effect.map((value) => value.trim()));
    if (repositoryRoot.length === 0) {
      return yield* reviewDiffFileError(input, "Could not resolve the Git repository root.");
    }
    if (input.sourceKind === "commit") {
      if (!input.headRef) {
        return yield* reviewDiffFileError(input, "Selected commit is no longer available.");
      }
      const commit = yield* resolveReviewCommit(input.cwd, input.headRef);
      if (input.baseRef !== commit.parent) {
        return yield* reviewDiffFileError(
          input,
          "Selected commit changed. Refresh the comparison.",
        );
      }
      const [oldContents, newContents] = yield* Effect.all(
        [
          input.changeType === "new"
            ? Effect.succeed("")
            : readReviewFileAtRevision(input, commit.parent, input.oldPath),
          input.changeType === "deleted"
            ? Effect.succeed("")
            : readReviewFileAtRevision(input, commit.sha, input.newPath),
        ],
        { concurrency: 2 },
      );
      return { oldContents, newContents };
    }
    const oldRevision =
      input.sourceKind === "working-tree"
        ? (input.baseRef ?? "HEAD")
        : (yield* resolveReviewMergeBase(input.cwd, null, input.baseRef ?? undefined)).mergeBase;
    const [oldContents, newContents] = yield* Effect.all(
      [
        input.changeType === "new"
          ? Effect.succeed("")
          : readReviewFileAtRevision(input, oldRevision, input.oldPath),
        input.changeType === "deleted"
          ? Effect.succeed("")
          : readWorkingTreeReviewFile(input, repositoryRoot),
      ],
      { concurrency: 2 },
    );
    return { oldContents, newContents };
  });

  const readConfigValue: GitVcsDriver.GitVcsDriver["Service"]["readConfigValue"] = (cwd, key) =>
    runGitStdout("GitVcsDriver.readConfigValue", cwd, ["config", "--get", key], true).pipe(
      Effect.map((stdout) => stdout.trim()),
      Effect.map((trimmed) => (trimmed.length > 0 ? trimmed : null)),
    );

  // Git never waits for .git/config.lock, and git run outside Houston, such as an agent's, can hold it.
  // Only writes that are safe to repeat retry.
  const retryWhileConfigLocked = <A>(effect: Effect.Effect<A, GitCommandError>) =>
    effect.pipe(
      Effect.retry({
        while: (error) => error.reason === "config_locked",
        times: 10,
        schedule: Schedule.spaced("50 millis"),
      }),
    );

  const writeConfigValue: GitVcsDriver.GitVcsDriver["Service"]["writeConfigValue"] = Effect.fn(
    "writeConfigValue",
  )(function* (input) {
    yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.writeConfigValue",
      input.cwd,
      ["config", input.key, input.value],
      { writesSharedConfig: true },
    ).pipe(retryWhileConfigLocked);
  });

  // `git branch` writes a remote start point's upstream itself and fails outright if the
  // config is locked, so tracking is recorded afterwards by a write that retries.
  const createBranchAt = Effect.fn("createBranchAt")(function* (
    operation: string,
    input: GitVcsDriver.GitCreateBranchInput,
    fallbackErrorDetail: string,
  ) {
    // `git branch` does not read a lone - as the previous checkout.
    const startPoint = input.startPoint === "-" ? "@{-1}" : input.startPoint;
    yield* executeGitWithStableDiagnostics(
      operation,
      input.cwd,
      ["branch", "--no-track", "--", input.branch, startPoint],
      { fallbackErrorDetail },
    );
    const startRef = yield* executeGit(
      `${operation}.resolveStartPoint`,
      input.cwd,
      ["rev-parse", "--symbolic-full-name", startPoint],
      { allowNonZeroExit: true },
    ).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")));
    if (!startRef.startsWith("refs/remotes/")) return;
    yield* executeGitWithStableDiagnostics(
      `${operation}.track`,
      input.cwd,
      ["branch", `--set-upstream-to=${startRef}`, "--", input.branch],
      { writesSharedConfig: true },
    ).pipe(
      retryWhileConfigLocked,
      Effect.catch((cause) =>
        Effect.logWarning("created the branch without tracking its start point", { cause }),
      ),
    );
  });

  const createBranch: GitVcsDriver.GitVcsDriver["Service"]["createBranch"] = Effect.fn(
    "createBranch",
  )(function* (input) {
    yield* refuseOptionLikeRefName("GitVcsDriver.createBranch", input.cwd, input.startPoint);
    yield* createBranchAt("GitVcsDriver.createBranch", input, "git branch create failed");
  });

  const readBranchBase: GitVcsDriver.GitVcsDriver["Service"]["readBranchBase"] = Effect.fn(
    "GitVcsDriver.readBranchBase",
  )(function* (cwd, branch) {
    const base = yield* readConfigValue(cwd, branchBaseConfigKey(branch));
    return base ?? (yield* readConfigValue(cwd, legacyBranchBaseConfigKey(branch)));
  });

  const resolveBranchBase = Effect.fn("GitVcsDriver.resolveBranchBase")(function* (
    cwd: string,
    refName: string,
  ) {
    const result = yield* executeGit(
      "GitVcsDriver.resolveBranchName.resolveRef",
      cwd,
      ["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", refName],
      { allowNonZeroExit: true },
    );
    if (result.exitCode !== 0) {
      const remoteName = yield* resolvePrimaryRemoteName(cwd).pipe(
        Effect.orElseSucceed(() => null),
      );
      return remoteName && (yield* remoteBranchExists({ cwd, remoteName, refName }))
        ? { baseRef: `refs/remotes/${remoteName}/${refName}`, branchName: refName }
        : null;
    }
    const ref = result.stdout.trim();
    if (ref.startsWith("refs/heads/")) {
      const branchName = ref.slice("refs/heads/".length);
      return { baseRef: ref, branchName };
    }
    if (!ref.startsWith("refs/remotes/")) return null;
    const remoteNames = yield* listRemoteNames(cwd);
    const remoteRef = parseRemoteRefWithRemoteNames(
      ref.slice("refs/remotes/".length),
      remoteNames.toSorted((left, right) => right.length - left.length),
    );
    return remoteRef ? { baseRef: ref, branchName: remoteRef.branchName } : null;
  });

  const resolveBranchName = Effect.fn("GitVcsDriver.resolveBranchName")(function* (
    cwd: string,
    refName: string,
  ) {
    const base = yield* resolveBranchBase(cwd, refName);
    return base?.branchName ?? null;
  });

  const readGitRefsSnapshot = Effect.fn("readGitRefsSnapshot")(function* (gitCommonDir: string) {
    const fetchCwd =
      path.basename(gitCommonDir) === ".git" ? path.dirname(gitCommonDir) : gitCommonDir;
    const gitDirArgs = ["--git-dir", gitCommonDir] as const;
    const [refsResult, defaultRefResult, worktreeListResult, remoteNamesResult] = yield* Effect.all(
      [
        executeGitWithStableDiagnostics(
          "GitVcsDriver.listRefs.snapshotRefs",
          fetchCwd,
          [
            ...gitDirArgs,
            "for-each-ref",
            "--format=%(refname)%09%(committerdate:unix)%09%(symref)%09%(upstream)",
            "refs/heads",
            "refs/remotes",
          ],
          {
            timeoutMs: 30_000,
            maxOutputBytes: 16 * 1024 * 1024,
            fallbackErrorDetail: "Git ref snapshot enumeration failed.",
          },
        ),
        executeGit(
          "GitVcsDriver.listRefs.defaultRef",
          fetchCwd,
          [...gitDirArgs, "symbolic-ref", "refs/remotes/origin/HEAD"],
          {
            timeoutMs: 5_000,
            allowNonZeroExit: true,
          },
        ),
        executeWorktreeList("GitVcsDriver.listRefs.worktreeList", fetchCwd, gitDirArgs, {
          timeoutMs: 30_000,
          allowNonZeroExit: true,
          maxOutputBytes: 16 * 1024 * 1024,
        }),
        executeGit("GitVcsDriver.listRefs.remoteNames", fetchCwd, [...gitDirArgs, "remote"], {
          timeoutMs: 5_000,
          allowNonZeroExit: true,
        }),
      ],
      { concurrency: 2 },
    );

    const remoteNames =
      remoteNamesResult.exitCode === 0 ? parseRemoteNames(remoteNamesResult.stdout) : [];
    if (remoteNamesResult.exitCode !== 0 && remoteNamesResult.stderr.trim().length > 0) {
      yield* Effect.logWarning(
        `GitVcsDriver.listRefs: remote name lookup returned code ${remoteNamesResult.exitCode} for ${gitCommonDir}: ${remoteNamesResult.stderr.trim()}. Falling back to an empty remote name list.`,
      );
    }
    const defaultBranch =
      defaultRefResult.exitCode === 0
        ? defaultRefResult.stdout.trim().replace(DEFAULT_BRANCH_PATTERN, "")
        : null;
    const parsedWorktreeEntries =
      worktreeListResult.exitCode === 0
        ? [...parseWorktreeBranchPaths(worktreeListResult.stdout)].map(
            ([branchName, worktreePath]) =>
              [branchName, path.normalize(path.resolve(worktreePath))] as const,
          )
        : [];
    // Without `core.worktree`, Git reports a separate git dir as the main checkout.
    const normalizedGitCommonDir = path.normalize(path.resolve(gitCommonDir));
    const existingWorktreeEntries = yield* Effect.filter(
      parsedWorktreeEntries,
      ([, worktreePath]) =>
        worktreePath === normalizedGitCommonDir
          ? Effect.succeed(false)
          : fileSystem.stat(worktreePath).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
      { concurrency: 16 },
    );
    const worktreeMap = new Map(existingWorktreeEntries);
    const localBranches: Array<{ readonly ref: VcsRef; readonly lastCommit: number }> = [];
    const remoteBranches: Array<{ readonly ref: VcsRef; readonly lastCommit: number }> = [];

    for (const line of refsResult.stdout.split("\n")) {
      if (line.length === 0) continue;
      const [fullRefName, lastCommitRaw, symbolicTarget, upstreamRef] = line.split("\t");
      if (!fullRefName || symbolicTarget) continue;
      const parsedLastCommit = Number.parseInt(lastCommitRaw ?? "0", 10);
      const lastCommit = Number.isFinite(parsedLastCommit) ? parsedLastCommit : 0;

      if (fullRefName.startsWith("refs/heads/")) {
        const name = fullRefName.slice("refs/heads/".length);
        localBranches.push({
          ref: {
            name,
            current: false,
            isRemote: false,
            isDefault: name === defaultBranch,
            worktreePath: worktreeMap.get(name) ?? null,
            ...(upstreamRef ? { upstreamRef } : {}),
          },
          lastCommit,
        });
        continue;
      }
      if (!fullRefName.startsWith("refs/remotes/")) continue;

      const name = fullRefName.slice("refs/remotes/".length);
      const parsedRemoteRef = parseRemoteRefWithRemoteNames(name, remoteNames);
      const remoteBranch: VcsRef = {
        name,
        current: false,
        isRemote: true,
        isDefault:
          defaultBranch !== null &&
          parsedRemoteRef?.remoteName === "origin" &&
          parsedRemoteRef.branchName === defaultBranch,
        worktreePath: null,
        ...(parsedRemoteRef ? { remoteName: parsedRemoteRef.remoteName } : {}),
      };
      remoteBranches.push({ ref: remoteBranch, lastCommit });
    }

    const byRecencyThenName = (
      left: { readonly ref: VcsRef; readonly lastCommit: number },
      right: { readonly ref: VcsRef; readonly lastCommit: number },
    ) =>
      left.lastCommit !== right.lastCommit
        ? right.lastCommit - left.lastCommit
        : left.ref.name.localeCompare(right.ref.name);

    return {
      localBranches: localBranches.toSorted(byRecencyThenName).map(({ ref }) => ref),
      remoteBranches: remoteBranches.toSorted(byRecencyThenName).map(({ ref }) => ref),
      hasPrimaryRemote: remoteNames.length > 0,
    } satisfies GitRefsSnapshot;
  });

  const listRefsEpochByCommonDir = new Map<string, number>();
  let listRefsEpochSequence = 0;
  const bumpListRefsEpoch = (gitCommonDir: string): number => {
    const nextEpoch = ++listRefsEpochSequence;
    listRefsEpochByCommonDir.delete(gitCommonDir);
    listRefsEpochByCommonDir.set(gitCommonDir, nextEpoch);
    if (listRefsEpochByCommonDir.size > LIST_REFS_SNAPSHOT_CACHE_CAPACITY) {
      const oldestKey = listRefsEpochByCommonDir.keys().next().value;
      if (oldestKey !== undefined) {
        listRefsEpochByCommonDir.delete(oldestKey);
      }
    }
    return nextEpoch;
  };
  const listRefsGenerationByCommonDir = new Map<string, number>();
  let listRefsGenerationSequence = 0;
  const setListRefsGeneration = (gitCommonDir: string, generation: number): number => {
    listRefsGenerationByCommonDir.delete(gitCommonDir);
    listRefsGenerationByCommonDir.set(gitCommonDir, generation);
    if (listRefsGenerationByCommonDir.size > LIST_REFS_SNAPSHOT_CACHE_CAPACITY) {
      const oldestKey = listRefsGenerationByCommonDir.keys().next().value;
      if (oldestKey !== undefined) {
        listRefsGenerationByCommonDir.delete(oldestKey);
      }
    }
    return generation;
  };
  const currentListRefsGeneration = (gitCommonDir: string): number => {
    const current = listRefsGenerationByCommonDir.get(gitCommonDir);
    return current === undefined
      ? setListRefsGeneration(gitCommonDir, ++listRefsGenerationSequence)
      : setListRefsGeneration(gitCommonDir, current);
  };
  const bumpListRefsGeneration = (gitCommonDir: string): number =>
    setListRefsGeneration(gitCommonDir, ++listRefsGenerationSequence);
  const listRefsSnapshotCache = yield* Cache.makeWith(
    (cacheKey: GitRefsSnapshotCacheKey) => readGitRefsSnapshot(cacheKey.gitCommonDir),
    {
      capacity: LIST_REFS_SNAPSHOT_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? LIST_REFS_SNAPSHOT_CACHE_TTL : Duration.zero),
    },
  );
  const listRefsRefreshSnapshotCache = yield* Cache.makeWith(
    (cacheKey: GitRefsRefreshCacheKey) =>
      Effect.suspend(() => {
        const epoch = bumpListRefsEpoch(cacheKey.gitCommonDir);
        return Cache.get(
          listRefsSnapshotCache,
          new GitRefsSnapshotCacheKey({ gitCommonDir: cacheKey.gitCommonDir, epoch }),
        );
      }),
    {
      capacity: LIST_REFS_SNAPSHOT_CACHE_CAPACITY,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? LIST_REFS_REFRESH_COALESCE_TTL : LIST_REFS_REFRESH_FAILURE_COOLDOWN,
    },
  );
  const resolveListRefsSnapshot = Effect.fn("resolveListRefsSnapshot")(function* (
    gitCommonDir: string,
    refresh: boolean,
  ) {
    while (true) {
      const generation = currentListRefsGeneration(gitCommonDir);
      const currentEpoch = listRefsEpochByCommonDir.get(gitCommonDir);
      const snapshot =
        refresh || currentEpoch === undefined
          ? // Cache the entire snapshot read so slow scans stay single-flight beyond the coalescing TTL.
            yield* Cache.get(
              listRefsRefreshSnapshotCache,
              new GitRefsRefreshCacheKey({ gitCommonDir, generation }),
            )
          : yield* Cache.get(
              listRefsSnapshotCache,
              new GitRefsSnapshotCacheKey({ gitCommonDir, epoch: currentEpoch }),
            );
      if (currentListRefsGeneration(gitCommonDir) === generation) {
        return snapshot;
      }
    }
  });
  const invalidateListRefsSnapshot = Effect.fn("invalidateListRefsSnapshot")(function* (
    cwd: string,
    gitCommonDir?: string | null,
  ) {
    const repositoryPathsCacheKey = normalizeRepositoryPathsCacheKey(cwd);
    const commonDir =
      gitCommonDir === undefined
        ? (yield* Cache.get(repositoryPathsCache, repositoryPathsCacheKey))?.gitCommonDir
        : gitCommonDir;
    if (commonDir == null) return;
    const previousGeneration = currentListRefsGeneration(commonDir);
    bumpListRefsGeneration(commonDir);
    bumpListRefsEpoch(commonDir);
    yield* Cache.invalidate(
      listRefsRefreshSnapshotCache,
      new GitRefsRefreshCacheKey({
        gitCommonDir: commonDir,
        generation: previousGeneration,
      }),
    );
    yield* Cache.invalidate(repositoryPathsRefreshCache, repositoryPathsCacheKey);
    yield* Cache.invalidate(repositoryPathsCache, repositoryPathsCacheKey);
  });

  const listRefs: GitVcsDriver.GitVcsDriver["Service"]["listRefs"] = Effect.fn("listRefs")(
    function* (input) {
      const repositoryPaths = yield* resolveRepositoryPaths(input.cwd, input.refresh === true).pipe(
        Effect.catchTags({
          GitCommandError: (error) =>
            isMissingGitCwdError(error) ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
      if (repositoryPaths === null) {
        return {
          refs: [],
          isRepo: false,
          hasPrimaryRemote: false,
          nextCursor: null,
          totalCount: 0,
        };
      }

      const snapshot = yield* resolveListRefsSnapshot(
        repositoryPaths.gitCommonDir,
        input.refresh === true,
      );
      const hasCurrentWorktreeBranch =
        repositoryPaths.worktreeRoot !== null &&
        snapshot.localBranches.some((ref) => ref.worktreePath === repositoryPaths.worktreeRoot);
      const localBranches = snapshot.localBranches.map((ref) => ({
        ...ref,
        worktreePath:
          ref.worktreePath ??
          (ref.name === repositoryPaths.currentBranch ? repositoryPaths.worktreeRoot : null),
        current: hasCurrentWorktreeBranch
          ? ref.worktreePath === repositoryPaths.worktreeRoot
          : ref.name === repositoryPaths.currentBranch,
      }));
      const combinedBranches = input.includeMatchingRemoteRefs
        ? [...localBranches, ...snapshot.remoteBranches]
        : dedupeRemoteBranchesWithLocalMatches([...localBranches, ...snapshot.remoteBranches]);
      const allBranches = combinedBranches.toSorted((left, right) => {
        const leftPriority = left.current ? 0 : left.isDefault ? 1 : 2;
        const rightPriority = right.current ? 0 : right.isDefault ? 1 : 2;
        return leftPriority - rightPriority;
      });
      const branchesForKind =
        input.refKind === "local"
          ? allBranches.filter((ref) => !ref.isRemote)
          : input.refKind === "remote"
            ? allBranches.filter((ref) => ref.isRemote)
            : allBranches;
      const refs = paginateBranches({
        refs: filterBranchesForListQuery(branchesForKind, input.query),
        cursor: input.cursor,
        limit: input.limit,
      });

      return {
        ...(repositoryPaths.isAtRepositoryRoot === undefined
          ? {}
          : { isAtRepositoryRoot: repositoryPaths.isAtRepositoryRoot }),
        refs: [...refs.refs],
        isRepo: true,
        hasPrimaryRemote: snapshot.hasPrimaryRemote,
        nextCursor: refs.nextCursor,
        totalCount: refs.totalCount,
      };
    },
  );

  const createWorktree: GitVcsDriver.GitVcsDriver["Service"]["createWorktree"] = Effect.fn(
    "createWorktree",
  )(function* (input, options) {
    yield* refuseOptionLikeRefName("GitVcsDriver.createWorktree", input.cwd, input.refName);
    yield* refuseOptionLikeRefName("GitVcsDriver.createWorktree", input.cwd, input.newRefName);
    const targetBranch = input.newRefName ?? input.refName;
    // Resolve sub/.. before taking the basename.
    const repoName = path.basename(path.resolve(input.cwd));
    let worktreePath = input.path;
    if (worktreePath == null) {
      const parentDir = resolveWorktreesDirectory(
        options?.worktreesDirectory ?? "",
        worktreesDir,
        path,
        yield* HostProcess.HomeDirectory,
      );
      if (parentDir === null) {
        return yield* new GitCommandError({
          operation: "GitVcsDriver.createWorktree",
          command: "git worktree add",
          cwd: input.cwd,
          detail: `The worktree location "${options?.worktreesDirectory}" must be an absolute folder on this machine, not a drive root. Change it in Settings → Threads → New threads → Worktree location.`,
        });
      }
      const identity = `${yield* readGitCommonDir(input.cwd)}\0${targetBranch}`;
      const hash = yield* digest.digest(Digest.sha256, new TextEncoder().encode(identity));
      // UTF-8 bytes bound UTF-16 length too, leaving room for files on Windows.
      let prefix = "";
      for (const character of targetBranch.replace(DIRECTORY_NAME_PATTERN, "-")) {
        if (Buffer.byteLength(prefix + character) > 23) break;
        prefix += character;
      }
      const directoryName = `${prefix}-${Hex.encode(hash).slice(0, 16)}`;
      worktreePath = path.join(parentDir, repoName, directoryName);
    }
    const newRefName = input.newRefName;
    if (newRefName) {
      // Kept apart from the checkout so the shared-config lock only covers the tracking write.
      yield* createBranchAt(
        "GitVcsDriver.createWorktree.createBranch",
        { cwd: input.cwd, branch: newRefName, startPoint: input.refName },
        "git worktree add failed",
      );
    }
    const args = ["worktree", "add", "--", worktreePath, newRefName ?? input.refName];
    const progress = options?.progress;
    const onCheckoutProgress = progress?.onCheckoutProgress;

    // Both reads leave the repository alone, so they share one round trip before the checkout.
    const [configuredCheckoutWorkers, base] = yield* Effect.all(
      [
        readConfigValue(input.cwd, "checkout.workers"),
        input.newRefName && input.baseRefName
          ? resolveBranchBase(input.cwd, input.baseRefName)
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
    );
    const checkoutWorkers = configuredCheckoutWorkers ?? "0";
    yield* executeGitWithStableDiagnostics(
      "GitVcsDriver.createWorktree",
      input.cwd,
      ["-c", `checkout.workers=${checkoutWorkers}`, ...args],
      {
        fallbackErrorDetail: "git worktree add failed",
        // Large checkouts and post-checkout hooks can legitimately run for many
        // minutes; a fixed deadline kills them and leaves an orphaned worktree.
        timeoutMs: null,
        ...(onCheckoutProgress
          ? {
              // Git only prints checkout progress when stderr is a tty or the
              // delay elapsed. GIT_PROGRESS_DELAY=0 forces it through the pipe.
              env: { GIT_PROGRESS_DELAY: "0" },
              progress: {
                onStderrLine: (line) => {
                  const parsed = parseGitCheckoutProgressLine(line);
                  return parsed ? onCheckoutProgress(parsed) : Effect.void;
                },
              },
            }
          : {}),
      },
    ).pipe(
      Effect.onError(() =>
        newRefName
          ? deleteLocalBranch({ cwd: input.cwd, refName: newRefName, force: true }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("could not remove the branch of a failed worktree", { cause }),
              ),
            )
          : Effect.void,
      ),
    );

    if (progress?.onWorktreeClaimed) {
      yield* progress.onWorktreeClaimed(worktreePath);
    }

    // A fresh index leaves checkout mtimes stale, so every later status re-hashes the tree.
    yield* runGit(
      "GitVcsDriver.createWorktree.refreshIndex",
      worktreePath,
      ["update-index", "-q", "--refresh"],
      { env: confinedGitEnv(process.env, hostPlatform) },
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("worktree index refresh failed; status will re-hash it", {
          worktreePath,
          cause,
        }),
      ),
    );

    // worktree add leaves submodules empty, potentially omitting project skills, tools or source.
    const hasSubmodules = yield* fileSystem
      .exists(path.join(worktreePath, ".gitmodules"))
      .pipe(Effect.orElseSucceed(() => false));
    const submoduleMode = !hasSubmodules
      ? { value: "none" as const, source: "environment" as const }
      : resolveProjectFileBackedSetting(
          "worktreeSubmodules",
          options?.submodules ?? null,
          options?.submodules != null
            ? null
            : yield* fileSystem
                .readFileString(path.join(worktreePath, HOUSTON_PROJECT_FILE_NAME))
                .pipe(
                  Effect.flatMap((contents) => {
                    const file = parseHoustonProjectFile(contents);
                    return file === null
                      ? Effect.logWarning(
                          "houston.json is invalid; initializing submodules recursively",
                          {
                            worktreePath,
                          },
                        ).pipe(Effect.as(null))
                      : Effect.succeed(file);
                  }),
                  Effect.orElseSucceed(() => null),
                ),
        );
    if (hasSubmodules && submoduleMode.value === "none" && progress?.onSubmodulesDisabled) {
      yield* progress.onSubmodulesDisabled({
        source: submoduleMode.source === "houston.json" ? "houston.json" : "settings",
      });
    }
    if (submoduleMode.value !== "none") {
      if (progress?.onSubmodulesStarted) {
        yield* progress.onSubmodulesStarted();
      }
      const onSubmoduleLine = progress?.onSubmoduleLine;
      // Registering submodule URLs writes the shared config; the clones that follow do not.
      yield* runGit(
        "GitVcsDriver.createWorktree.initSubmodules",
        worktreePath,
        ["submodule", "init"],
        { writesSharedConfig: true },
      ).pipe(
        Effect.andThen(
          runGit(
            "GitVcsDriver.createWorktree.updateSubmodules",
            worktreePath,
            submoduleMode.value === "recursive"
              ? ["submodule", "update", "--init", "--recursive"]
              : ["submodule", "update", "--init"],
            {
              // Cloning scales with remote size; let it finish or be cancelled, like worktree add.
              timeoutMs: null,
              ...(onSubmoduleLine
                ? {
                    env: { LC_ALL: "C" },
                    progress: { onStdoutLine: onSubmoduleLine, onStderrLine: onSubmoduleLine },
                  }
                : {}),
            },
          ),
        ),
        Effect.matchEffect({
          onFailure: (cause) =>
            Effect.logWarning("worktree submodule checkout failed; submodules may be incomplete", {
              worktreePath,
              cause,
            }).pipe(
              Effect.andThen(
                progress?.onSubmodulesFinished
                  ? progress.onSubmodulesFinished({ ok: false, detail: cause.message })
                  : Effect.void,
              ),
            ),
          onSuccess: () =>
            progress?.onSubmodulesFinished
              ? progress.onSubmodulesFinished({ ok: true, detail: null })
              : Effect.void,
        }),
      );
    }

    yield* carryOverWorktreeInclude(
      (request) =>
        executeGit(request.operation, request.cwd, request.args, {
          ...(request.stdin !== undefined ? { stdin: request.stdin } : {}),
          ...(request.allowNonZeroExit !== undefined
            ? { allowNonZeroExit: request.allowNonZeroExit }
            : {}),
        }),
      fileSystem,
      path,
      { sourceRoot: input.cwd, worktreePath },
    );

    if (newRefName && base) {
      yield* Effect.gen(function* () {
        yield* writeConfigValue({
          cwd: input.cwd,
          key: branchBaseConfigKey(newRefName),
          value: base.branchName,
        });
        if (base.baseRef.startsWith("refs/remotes/")) {
          // The base key names a branch on the host; this one keeps the remote it came from.
          yield* writeConfigValue({
            cwd: input.cwd,
            key: `branch.${newRefName}.houston-merge-base-ref`,
            value: base.baseRef,
          });
        }
      }).pipe(
        Effect.catchTags({
          GitCommandError: () =>
            Effect.logWarning("worktree base-ref configuration failed; using base-branch fallback"),
        }),
      );
    }

    return {
      worktree: {
        path: worktreePath,
        refName: targetBranch,
      },
    };
  });

  const resolveCommit: GitVcsDriver.GitVcsDriver["Service"]["resolveCommit"] = Effect.fn(
    "resolveCommit",
  )(function* (input) {
    const commitSha = yield* runGitStdout("GitVcsDriver.resolveCommit", input.cwd, [
      "rev-parse",
      "--verify",
      `${input.revision}^{commit}`,
    ]).pipe(Effect.map((stdout) => stdout.trim()));

    return { commitSha };
  });

  const fetchRefIntoBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRefIntoBranch"] = Effect.fn(
    "GitVcsDriver.fetchRefIntoBranch",
  )(function* (input) {
    const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
    // A head ref has no tracking branch, so keep what was last fetched for this branch: it tells
    // a force-pushed head from local commits.
    const fetchedRef = `refs/houston/fetched-heads/${input.branch.replaceAll("/", "%2F")}`;
    const upstreamRef = (yield* runGitStdout(
      "GitVcsDriver.fetchRefIntoBranch.upstream",
      input.cwd,
      ["rev-parse", "--symbolic-full-name", `${input.branch}@{upstream}`],
      true,
    )).trim();
    const recordedHeads = yield* readRemoteHeads(input.cwd, fetchedRef);
    const remoteHeads = [
      ...recordedHeads,
      ...(upstreamRef.startsWith("refs/remotes/")
        ? yield* readRemoteHeads(input.cwd, upstreamRef)
        : []),
    ];
    yield* executeGit(
      "GitVcsDriver.fetchRefIntoBranch",
      input.cwd,
      ["fetch", "--quiet", "--no-tags", "--", remoteName, `+${input.ref}:${fetchedRef}`],
      { fallbackErrorDetail: "git fetch ref into branch failed" },
    );
    const { commitSha } = yield* resolveCommit({ cwd: input.cwd, revision: fetchedRef });
    if (!(yield* branchExists(input.cwd, input.branch))) {
      return yield* createBranchAt(
        "GitVcsDriver.fetchRefIntoBranch.materialize",
        { cwd: input.cwd, branch: input.branch, startPoint: commitSha },
        "git branch create failed",
      );
    }
    yield* moveBranchToRemoteHead(input.cwd, input.branch, commitSha, remoteHeads).pipe(
      // The branch stayed where it was, so its record must too: the next try needs it.
      Effect.tapError(() =>
        runGit(
          "GitVcsDriver.fetchRefIntoBranch.restoreRecord",
          input.cwd,
          recordedHeads[0] === undefined
            ? ["update-ref", "-d", fetchedRef]
            : ["update-ref", fetchedRef, recordedHeads[0]],
        ).pipe(Effect.ignore),
      ),
    );
  });

  const fetchRefCommit: GitVcsDriver.GitVcsDriver["Service"]["fetchRefCommit"] = Effect.fn(
    "GitVcsDriver.fetchRefCommit",
  )(function* (input) {
    const remoteName = yield* resolvePrimaryRemoteName(input.cwd);
    // No refspec destination: the ref lands in FETCH_HEAD (per worktree) instead of a branch,
    // which is the only way to read it while that branch is checked out somewhere.
    yield* executeGit(
      "GitVcsDriver.fetchRefCommit",
      input.cwd,
      ["fetch", "--quiet", "--no-tags", "--", remoteName, input.ref],
      {
        fallbackErrorDetail: "git fetch ref failed",
      },
    );

    return yield* resolveCommit({ cwd: input.cwd, revision: "FETCH_HEAD" });
  });

  const refreshCheckedOutBranch: GitVcsDriver.GitVcsDriver["Service"]["refreshCheckedOutBranch"] =
    Effect.fn("refreshCheckedOutBranch")(function* (input) {
      const { commitSha: headCommit } = yield* resolveCommit({ cwd: input.cwd, revision: "HEAD" });
      if (headCommit === input.targetCommit) {
        return { headCommit, moved: false, onTarget: true };
      }

      const worktreeChanges = yield* runGitStdout(
        "GitVcsDriver.refreshCheckedOutBranch.status",
        input.cwd,
        ["status", "--porcelain"],
      );
      if (worktreeChanges.trim().length > 0) {
        return { headCommit, moved: false, onTarget: false };
      }

      const isAncestor = yield* executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.isAncestor",
        input.cwd,
        ["merge-base", "--is-ancestor", headCommit, input.targetCommit],
        { allowNonZeroExit: true },
      ).pipe(Effect.map((result) => result.exitCode === 0));
      // Rewritten heads require reset; allow only clean checkouts still at the pre-fetch upstream commit.
      if (!isAncestor && headCommit !== input.resetWhenHeadCommit) {
        return { headCommit, moved: false, onTarget: false };
      }

      if (!isAncestor) {
        // Retain the reset-away commit; rewritten remote heads no longer provide a path back.
        yield* executeGit(
          "GitVcsDriver.refreshCheckedOutBranch.keepPrevious",
          input.cwd,
          ["update-ref", "refs/houston/pre-refresh", headCommit],
          { fallbackErrorDetail: "git failed to record the previous checkout commit" },
        );
      }

      yield* executeGit(
        "GitVcsDriver.refreshCheckedOutBranch.move",
        input.cwd,
        // reset --merge refuses tracked edits racing our cleanliness check, preserving work like --ff-only does.
        isAncestor
          ? ["merge", "--ff-only", input.targetCommit]
          : ["reset", "--merge", input.targetCommit],
        {
          timeoutMs: 30_000,
          fallbackErrorDetail: "git failed to move the checkout onto the pull request head",
        },
      );

      return { headCommit: input.targetCommit, moved: true, onTarget: true };
    });

  const fetchRemote = Effect.fn("fetchRemote")(function* (
    input: GitVcsDriver.GitFetchRemoteInput,
    failureOf?: (
      args: ReadonlyArray<string>,
      result: GitVcsDriver.ExecuteGitResult,
    ) => GitCommandError,
  ) {
    const args = ["fetch", "--quiet", "--", input.remoteName];
    const options = {
      env: STATUS_UPSTREAM_REFRESH_ENV,
      fallbackErrorDetail: `git fetch ${input.remoteName} failed`,
    };
    const failure = (fetchArgs: ReadonlyArray<string>, result: GitVcsDriver.ExecuteGitResult) =>
      failureOf?.(fetchArgs, result) ??
      new GitCommandError({
        ...gitCommandContext({
          operation: "GitVcsDriver.fetchRemote",
          cwd: input.cwd,
          args: fetchArgs,
        }),
        detail: fetchFailureDetail(result.stderr) ?? options.fallbackErrorDetail,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    // Another fetch in the same repository, such as the background status
    // poll, can win the race for a remote-tracking ref. The loser fails, but
    // the ref is free again by the time a rerun needs it, so retry once.
    const runFetch = (fetchArgs: readonly string[]) => {
      const run = executeGitWithStableDiagnostics(
        "GitVcsDriver.fetchRemote",
        input.cwd,
        fetchArgs,
        {
          ...options,
          allowNonZeroExit: true,
        },
      );
      return run.pipe(
        Effect.filterOrElse(
          (result) => !(result.exitCode !== 0 && isRefLockFailure(result.stderr)),
          (_result) => run,
        ),
      );
    };
    const fetchAll = runFetch(args).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0 ? Effect.void : Effect.fail(failure(args, result)),
      ),
    );
    if (input.refName === undefined) {
      return yield* fetchAll.pipe(Effect.as(true));
    }
    const branch =
      parseRemoteRefWithRemoteNames(input.refName, [input.remoteName])?.branchName ?? input.refName;
    const scopedArgs = [
      "fetch",
      "--quiet",
      "--no-tags",
      "--",
      input.remoteName,
      `+refs/heads/${branch}:refs/remotes/${input.remoteName}/${branch}`,
    ];
    const result = yield* runFetch(scopedArgs);
    if (result.exitCode === 0) return true;
    if (
      result.stderr
        .split(LINE_BREAK)
        .includes(`fatal: couldn't find remote ref refs/heads/${branch}`)
    ) {
      return false;
    }
    return yield* failure(scopedArgs, result);
  });

  const resolveRemoteTrackingCommit: GitVcsDriver.GitVcsDriver["Service"]["resolveRemoteTrackingCommit"] =
    Effect.fn("resolveRemoteTrackingCommit")(function* (input) {
      const remoteNames = yield* listRemoteNames(input.cwd);
      const parsedRemoteRef = parseRemoteRefWithRemoteNames(
        input.refName,
        remoteNames.toSorted((left, right) => right.length - left.length),
      );
      const remoteRefName =
        parsedRemoteRef?.remoteRef ?? `${input.fallbackRemoteName}/${input.refName}`;
      const commitSha = yield* runGitStdout("GitVcsDriver.resolveRemoteTrackingCommit", input.cwd, [
        "rev-parse",
        "--verify",
        `refs/remotes/${remoteRefName}^{commit}`,
      ]).pipe(Effect.map((stdout) => stdout.trim()));

      return { commitSha, remoteRefName };
    });

  const resolveWorktreeBaseRemote: GitVcsDriver.GitVcsDriver["Service"]["resolveWorktreeBaseRemote"] =
    Effect.fn("resolveWorktreeBaseRemote")(function* (input) {
      const remoteNames = (yield* listRemoteNames(input.cwd)).toSorted(
        (left, right) => right.length - left.length,
      );
      // Upstream atoms read config even before the tracking ref has been fetched.
      // Match the exact local ref: for-each-ref also returns its descendants.
      const localBranch = yield* runGitStdout("GitVcsDriver.resolveWorktreeBaseRemote", input.cwd, [
        "for-each-ref",
        "--format=%(refname)\t%(upstream:remotename)\t%(upstream:remoteref)",
        `refs/heads/${input.refName}`,
      ]).pipe(
        Effect.map((stdout) =>
          stdout
            .split("\n")
            .map((line) => line.split("\t"))
            .find(([refName]) => refName === `refs/heads/${input.refName}`),
        ),
      );
      let target: { remoteName: string; branchName: string } | null;
      if (localBranch) {
        // A remote of "." tracks another local branch; it is not a remote name.
        const [, remoteName = "", merge = ""] = localBranch;
        target =
          remoteNames.includes(remoteName) && merge.startsWith("refs/heads/")
            ? { remoteName, branchName: merge.slice("refs/heads/".length) }
            : null;
      } else {
        target = parseRemoteRefWithRemoteNames(input.refName, remoteNames);
      }
      const { remoteName, branchName } = target ?? {
        remoteName: "origin",
        branchName: input.refName,
      };
      return remoteNames.includes(remoteName) ? { remoteName, branchName } : null;
    });

  const fetchWorktreeBaseCommit: GitVcsDriver.GitVcsDriver["Service"]["fetchWorktreeBaseCommit"] =
    Effect.fn("fetchWorktreeBaseCommit")(function* (input) {
      const target = input.remote ?? (yield* resolveWorktreeBaseRemote(input));
      if (target === null) return null;
      const { remoteName, branchName } = target;
      const remoteRefName = `${remoteName}/${branchName}`;
      const withFetchDiagnostics = (
        args: ReadonlyArray<string>,
        result: GitVcsDriver.ExecuteGitResult,
      ) => {
        const stderr = redactSecrets(result.stderr).trim();
        return new GitCommandError({
          ...gitCommandContext({
            operation: "GitVcsDriver.fetchWorktreeBaseCommit",
            cwd: input.cwd,
            args,
          }),
          detail: [
            fetchFailureDetail(result.stderr) ?? "git fetch failed",
            ...(stderr.length === 0 ? [] : [`Git stderr:\n${stderr}`]),
            `Command: ${redactSecrets(["git", ...args].join(" "))}`,
          ].join("\n"),
          ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
          stdoutLength: result.stdout.length,
          stderrLength: result.stderr.length,
        });
      };
      // A missing remote branch can leave a stale tracking ref; never resolve it.
      if (
        !(yield* fetchRemote(
          { cwd: input.cwd, remoteName, refName: remoteRefName },
          withFetchDiagnostics,
        ))
      ) {
        return null;
      }
      const resolved = yield* executeGit(
        "GitVcsDriver.fetchWorktreeBaseCommit",
        input.cwd,
        ["rev-parse", "--verify", "--quiet", `refs/remotes/${remoteRefName}^{commit}`],
        { allowNonZeroExit: true },
      );
      return resolved.exitCode === 0 ? { commitSha: resolved.stdout.trim(), remoteRefName } : null;
    });

  /** The commits `trackingRef` points to and, from its reflog, pointed to before. */
  const readRemoteHeads = (cwd: string, trackingRef: string) =>
    Effect.forEach(
      [
        ["rev-parse", "--verify", "--quiet", trackingRef],
        ["log", "--walk-reflogs", "--format=%H", "--max-count=200", trackingRef, "--"],
      ],
      (args) => runGitStdout("GitVcsDriver.readRemoteHeads", cwd, args, true),
    ).pipe(Effect.map((outputs) => outputs.join("\n").split("\n").filter(Boolean)));

  /**
   * Moves an existing branch to `target` only when nothing is lost: each of its commits is in
   * `target`, was on the remote or is on another local branch. A force-pushed head still
   * refreshes; unpushed work stays.
   */
  const moveBranchToRemoteHead = Effect.fn("moveBranchToRemoteHead")(function* (
    cwd: string,
    branch: string,
    target: string,
    remoteHeads: ReadonlyArray<string>,
  ) {
    const onlyLocal = yield* runGitStdout("GitVcsDriver.moveBranchToRemoteHead.unpushed", cwd, [
      "rev-list",
      "--max-count=1",
      "--ignore-missing",
      `refs/heads/${branch}`,
      "--not",
      `--exclude=${branch}`,
      "--branches",
      target,
      ...new Set(remoteHeads),
    ]);
    if (onlyLocal.trim() !== "") {
      return yield* new GitCommandError({
        operation: GitVcsDriver.KEEP_LOCAL_COMMITS_OPERATION,
        command: "git branch --force",
        cwd,
        detail: `Local branch ${branch} has commits that are not on the remote, so it was left unchanged. Push them, keep them on another branch, or delete ${branch} if you do not need them, then try again.`,
      });
    }
    yield* runGit(
      "GitVcsDriver.moveBranchToRemoteHead",
      cwd,
      ["branch", "--force", "--", branch, target],
      { writesSharedConfig: true },
    );
  });

  const fetchRemoteBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRemoteBranch"] = Effect.fn(
    "fetchRemoteBranch",
  )(function* (input) {
    const trackingRef = `refs/remotes/${input.remoteName}/${input.remoteBranch}`;
    // Read before the fetch too: a repository may keep no reflog.
    const headsBeforeFetch = yield* readRemoteHeads(input.cwd, trackingRef);
    yield* runGit("GitVcsDriver.fetchRemoteBranch.fetch", input.cwd, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--",
      input.remoteName,
      `+refs/heads/${input.remoteBranch}:refs/remotes/${input.remoteName}/${input.remoteBranch}`,
    ]);

    const localBranchAlreadyExists = yield* branchExists(input.cwd, input.localBranch);
    const targetRef = `${input.remoteName}/${input.remoteBranch}`;
    if (!localBranchAlreadyExists) {
      return yield* createBranchAt(
        "GitVcsDriver.fetchRemoteBranch.materialize",
        { cwd: input.cwd, branch: input.localBranch, startPoint: targetRef },
        "git branch create failed",
      );
    }
    yield* moveBranchToRemoteHead(input.cwd, input.localBranch, targetRef, headsBeforeFetch);
  });

  const fetchRemoteTrackingBranch: GitVcsDriver.GitVcsDriver["Service"]["fetchRemoteTrackingBranch"] =
    Effect.fn("fetchRemoteTrackingBranch")(function* (input) {
      yield* runGit("GitVcsDriver.fetchRemoteTrackingBranch", input.cwd, [
        "fetch",
        "--quiet",
        "--no-tags",
        "--",
        input.remoteName,
        `+refs/heads/${input.remoteBranch}:refs/remotes/${input.remoteName}/${input.remoteBranch}`,
      ]);
    });

  const setBranchUpstream: GitVcsDriver.GitVcsDriver["Service"]["setBranchUpstream"] = (input) =>
    executeGitWithStableDiagnostics(
      "GitVcsDriver.setBranchUpstream",
      input.cwd,
      [
        "branch",
        "--set-upstream-to",
        `${input.remoteName}/${input.remoteBranch}`,
        "--",
        input.branch,
      ],
      { writesSharedConfig: true },
    ).pipe(retryWhileConfigLocked, Effect.asVoid);

  /**
   * Unlinks links under `target` without following them and removes the
   * directories that leaves empty. Returns false when anything else remains.
   */
  // Recursive filesystem traversal can visit many entries; removeWorktree owns the operation span.
  const removeLeftoverLinks = Effect.fnUntraced(function* (
    target: string,
  ): Effect.fn.Return<boolean, PlatformError.PlatformError | Cause.UnknownError> {
    if (Option.isSome(yield* fileSystem.readLink(target).pipe(Effect.option))) {
      yield* fileSystem.remove(target);
      return true;
    }
    if ((yield* fileSystem.stat(target)).type !== "Directory") return false;
    let empty = true;
    for (const name of yield* fileSystem.readDirectory(target)) {
      if (!(yield* removeLeftoverLinks(path.join(target, name)))) empty = false;
    }
    // Only an empty directory goes, so files written since the listing stay.
    return empty && (yield* removeEmptyDirectory(target));
  });

  const removeWorktree: GitVcsDriver.GitVcsDriver["Service"]["removeWorktree"] = Effect.fn(
    "removeWorktree",
  )(function* (input) {
    // Git also matches a worktree by its short name, which can name a different
    // folder than this path. Resolving it once keeps Git, the Windows deletion
    // in removeLinkedWorktree, and the leftover cleanup below on one directory.
    const target = path.resolve(input.cwd, input.path);
    const result = yield* removeLinkedWorktree({
      operation: "GitVcsDriver.removeWorktree",
      cwd: input.cwd,
      worktreePath: target,
      force: input.force === true,
      execute,
      run: (args) =>
        executeGitWithStableDiagnostics("GitVcsDriver.removeWorktree", input.cwd, args, {
          timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
          allowNonZeroExit: true,
        }).pipe(Effect.map((result) => ({ ...result, args }))),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (result.exitCode === 0) {
      // Git for Windows reports success without removing NTFS junctions or their parent directories.
      // Log leftover cleanup failures: Git already unregistered the worktree, so removal cannot be retried.
      if (yield* fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false))) {
        const removed = yield* removeLeftoverLinks(target).pipe(
          Effect.catch((error) =>
            Effect.logWarning("GitVcsDriver.removeWorktree: failed to delete leftover links", {
              path: target,
              error,
            }).pipe(Effect.as(true)),
          ),
        );
        if (!removed) {
          yield* Effect.logWarning(
            "GitVcsDriver.removeWorktree: kept files written after git removed the worktree",
            { path: target },
          );
        }
      }
      return;
    }
    // Threads share paths and outside Git can remove worktrees; already-gone removals are no-ops.
    const alreadyGone =
      isMissingWorktreeStderr(result.stderr) &&
      !(yield* fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false)));
    if (alreadyGone) {
      yield* pruneWorktrees({ cwd: input.cwd });
      return;
    }
    yield* Effect.logWarning(
      `GitVcsDriver.removeWorktree: git worktree remove exited with code ${result.exitCode} for ${input.path} (stderr length ${result.stderr.length}).`,
    );
    return yield* new GitCommandError({
      ...gitCommandContext({
        operation: "GitVcsDriver.removeWorktree",
        cwd: input.cwd,
        args: result.args,
      }),
      detail: "git worktree remove failed",
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      stdoutLength: result.stdout.length,
      stderrLength: result.stderr.length,
    });
  });

  const pruneWorktrees: GitVcsDriver.GitVcsDriver["Service"]["pruneWorktrees"] = Effect.fn(
    "pruneWorktrees",
  )(function* (input) {
    yield* executeGit("GitVcsDriver.pruneWorktrees", input.cwd, ["worktree", "prune"], {
      timeoutMs: 15_000,
      fallbackErrorDetail: "git worktree prune failed",
    });
  });

  const deleteLocalBranch: GitVcsDriver.GitVcsDriver["Service"]["deleteLocalBranch"] = Effect.fn(
    "deleteLocalBranch",
  )(function* (input) {
    yield* executeGit(
      "GitVcsDriver.deleteLocalBranch",
      input.cwd,
      ["branch", input.force === true ? "-D" : "-d", "--", input.refName],
      {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch delete failed",
        // Under contention Git deletes the ref but keeps its config section.
        writesSharedConfig: true,
      },
    );
  });

  const renameBranch: GitVcsDriver.GitVcsDriver["Service"]["renameBranch"] = Effect.fn(
    "renameBranch",
  )(function* (input) {
    if (input.oldBranch === input.newBranch) {
      return { branch: input.newBranch };
    }
    const targetBranch = input.exactName
      ? input.newBranch
      : yield* resolveAvailableBranchName(input.cwd, input.newBranch);

    yield* executeGit(
      "GitVcsDriver.renameBranch",
      input.cwd,
      ["branch", "-m", "--", input.oldBranch, targetBranch],
      {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch rename failed",
        writesSharedConfig: true,
      },
    );

    return { branch: targetBranch };
  });

  const switchRef: GitVcsDriver.GitVcsDriver["Service"]["switchRef"] = Effect.fn("switchRef")(
    function* (input) {
      const [localInputExists, remoteExists] = yield* Effect.all(
        [
          executeGit(
            "GitVcsDriver.switchRef.localInputExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/heads/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
          executeGit(
            "GitVcsDriver.switchRef.remoteExists",
            input.cwd,
            ["show-ref", "--verify", "--quiet", `refs/remotes/${input.refName}`],
            {
              timeoutMs: 5_000,
              allowNonZeroExit: true,
            },
          ).pipe(Effect.map((result) => result.exitCode === 0)),
        ],
        { concurrency: "unbounded" },
      );

      const localTrackingBranch =
        remoteExists && !localInputExists
          ? yield* executeGit(
              "GitVcsDriver.switchRef.localTrackingBranch",
              input.cwd,
              ["for-each-ref", "--format=%(refname:short)\t%(upstream:short)", "refs/heads"],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(
              Effect.map((result) =>
                result.exitCode === 0
                  ? parseTrackingBranchByUpstreamRef(result.stdout, input.refName)
                  : null,
              ),
            )
          : null;

      const localTrackedBranchCandidate = deriveLocalBranchNameFromRemoteRef(input.refName);
      const localTrackedBranchTargetExists =
        remoteExists && !localInputExists && !localTrackingBranch && localTrackedBranchCandidate
          ? yield* executeGit(
              "GitVcsDriver.switchRef.localTrackedBranchTargetExists",
              input.cwd,
              ["show-ref", "--verify", "--quiet", `refs/heads/${localTrackedBranchCandidate}`],
              {
                timeoutMs: 5_000,
                allowNonZeroExit: true,
              },
            ).pipe(Effect.map((result) => result.exitCode === 0))
          : false;

      const checkoutArgs = localInputExists
        ? ["checkout", input.refName]
        : remoteExists && !localTrackingBranch && localTrackedBranchTargetExists
          ? ["checkout", input.refName]
          : remoteExists && !localTrackingBranch
            ? ["checkout", "--track", input.refName]
            : remoteExists && localTrackingBranch
              ? ["checkout", localTrackingBranch]
              : ["checkout", input.refName];

      yield* refuseOptionLikeRefName("GitVcsDriver.switchRef", input.cwd, checkoutArgs.at(-1));

      // A stale ref must not turn into a path checkout that discards local edits.
      yield* executeGitWithStableDiagnostics(
        "GitVcsDriver.switchRef.checkout",
        input.cwd,
        [...checkoutArgs, "--"],
        {
          timeoutMs: 10_000,
          fallbackErrorDetail: "git checkout failed",
          // Checking out a remote branch creates a local one that tracks it.
          writesSharedConfig: !localInputExists,
        },
      );

      const refName = yield* runGitStdout("GitVcsDriver.switchRef.currentBranch", input.cwd, [
        "branch",
        "--show-current",
      ]).pipe(Effect.map((stdout) => stdout.trim() || null));

      return { refName };
    },
  );

  const createRef: GitVcsDriver.GitVcsDriver["Service"]["createRef"] = Effect.fn("createRef")(
    function* (input) {
      yield* executeGit("GitVcsDriver.createRef", input.cwd, ["branch", "--", input.refName], {
        timeoutMs: 10_000,
        fallbackErrorDetail: "git branch create failed",
        // `branch.autoSetupMerge=always` records HEAD's branch as the upstream.
        writesSharedConfig: true,
      });
      if (input.switchRef) {
        yield* switchRef({ cwd: input.cwd, refName: input.refName });
      }

      return { refName: input.refName };
    },
  );

  const initRepo: GitVcsDriver.GitVcsDriver["Service"]["initRepo"] = (input) =>
    executeGit("GitVcsDriver.initRepo", input.cwd, ["init"], {
      timeoutMs: 10_000,
      fallbackErrorDetail: "git init failed",
    }).pipe(Effect.asVoid);

  const listLocalBranchNames: GitVcsDriver.GitVcsDriver["Service"]["listLocalBranchNames"] = (
    cwd,
  ) =>
    runGitStdout("GitVcsDriver.listLocalBranchNames", cwd, [
      "branch",
      "--list",
      "--no-column",
      "--format=%(refname:lstrip=2)",
    ]).pipe(
      Effect.map((stdout) => {
        const branchNames: Array<string> = [];
        for (const line of stdout.split("\n")) {
          const branchName = line.trim();
          if (branchName.length > 0) {
            branchNames.push(branchName);
          }
        }
        return branchNames;
      }),
    );

  const listWorktrees: GitVcsDriver.GitVcsDriver["Service"]["listWorktrees"] = (cwd) =>
    executeWorktreeList("GitVcsDriver.listWorktrees", cwd, []).pipe(
      Effect.map(({ stdout }) => {
        const worktrees = stdout.split("\0\0").flatMap((record, index) => {
          const fields = record.split("\0").filter((field) => field.length > 0);
          const worktreeField = fields.find((field) => field.startsWith("worktree "));
          if (worktreeField === undefined) return [];
          const headField = fields.find((field) => field.startsWith("HEAD "));
          const branchField = fields.find((field) => field.startsWith("branch "));
          const lockedField = fields.find(
            (field) => field === "locked" || field.startsWith("locked "),
          );
          const prunableField = fields.find(
            (field) => field === "prunable" || field.startsWith("prunable "),
          );
          const branchRef = branchField?.slice("branch ".length).trim();
          return [
            {
              path: path.resolve(cwd, worktreeField.slice("worktree ".length)),
              refName:
                branchRef === undefined
                  ? null
                  : branchRef.startsWith("refs/heads/")
                    ? branchRef.slice("refs/heads/".length)
                    : branchRef,
              headSha: headField?.slice("HEAD ".length).trim() ?? null,
              isMain: index === 0,
              isBare: fields.includes("bare"),
              isDetached: fields.includes("detached"),
              ...(lockedField === undefined
                ? {}
                : {
                    locked:
                      lockedField === "locked" ? "" : lockedField.slice("locked ".length).trim(),
                  }),
              ...(prunableField === undefined
                ? {}
                : {
                    prunable:
                      prunableField === "prunable"
                        ? ""
                        : prunableField.slice("prunable ".length).trim(),
                  }),
            },
          ];
        });
        return { worktrees };
      }),
    );

  const STASH_REF_PATTERN = STASH_REFERENCE;
  const assertStashRef = (operation: string, cwd: string, ref: string) =>
    STASH_REF_PATTERN.test(ref)
      ? Effect.void
      : Effect.fail(
          new GitCommandError({
            operation,
            command: "git stash",
            cwd,
            detail: `The stash ref '${ref}' is not in the form stash@{N}.`,
          }),
        );

  const listStashes: GitVcsDriver.GitVcsDriver["Service"]["listStashes"] = (cwd) =>
    runGitStdout("GitVcsDriver.listStashes", cwd, [
      "stash",
      "list",
      "--format=%gd%x1f%H%x1f%gs%x1f%ct",
    ]).pipe(
      Effect.map((stdout) => ({
        stashes: stdout
          .split(LINE_BREAK)
          .filter((line) => line.length > 0)
          .flatMap((line) => {
            const [ref, commit, message, seconds] = line.split("\x1f");
            if (ref === undefined || !STASH_REF_PATTERN.test(ref.trim())) return [];
            const timestamp = Number.parseInt(seconds ?? "", 10);
            return [
              {
                ref: ref.trim(),
                ...(commit ? { commit } : {}),
                message: message ?? "",
                createdAt: Number.isFinite(timestamp)
                  ? DateTime.formatIso(DateTime.makeUnsafe(timestamp * 1_000))
                  : null,
              },
            ];
          }),
      })),
    );

  const pushStash: GitVcsDriver.GitVcsDriver["Service"]["pushStash"] = Effect.fn("pushStash")(
    function* (cwd, message) {
      const operation = "GitVcsDriver.pushStash";
      const trimmed = message?.trim() ?? "";
      const result = yield* executeGit(
        operation,
        cwd,
        ["stash", "push", ...(trimmed.length > 0 ? ["-m", trimmed] : [])],
        { fallbackErrorDetail: "git stash push failed" },
      );
      const created = !CREATED_PATTERN.test(`${result.stdout}\n${result.stderr}`);
      return { created };
    },
  );

  /** A `stash@{N}` is a position: any push or drop since it was listed moves it. */
  const currentStashRef = Effect.fn("currentStashRef")(function* (
    operation: string,
    cwd: string,
    ref: string,
    commit: string | undefined,
  ) {
    yield* assertStashRef(operation, cwd, ref);
    if (commit === undefined) return ref;
    const entry = (yield* listStashes(cwd)).stashes.find((stash) => stash.commit === commit);
    if (entry !== undefined) return entry.ref;
    return yield* new GitCommandError({
      operation,
      command: "git stash",
      cwd,
      detail: "That stash is no longer there: it was popped or dropped since the list was read.",
    });
  });

  const popStash: GitVcsDriver.GitVcsDriver["Service"]["popStash"] = (cwd, ref, commit) =>
    currentStashRef("GitVcsDriver.popStash", cwd, ref, commit).pipe(
      Effect.flatMap((current) =>
        executeGit("GitVcsDriver.popStash", cwd, ["stash", "pop", current], {
          fallbackErrorDetail: "git stash pop failed",
        }),
      ),
      Effect.asVoid,
    );

  const dropStash: GitVcsDriver.GitVcsDriver["Service"]["dropStash"] = (cwd, ref, commit) =>
    currentStashRef("GitVcsDriver.dropStash", cwd, ref, commit).pipe(
      Effect.flatMap((current) =>
        executeGit("GitVcsDriver.dropStash", cwd, ["stash", "drop", current], {
          fallbackErrorDetail: "git stash drop failed",
        }),
      ),
      Effect.asVoid,
    );

  const listWorktreePaths: GitVcsDriver.GitVcsDriver["Service"]["listWorktreePaths"] = (cwd) =>
    executeWorktreeList("GitVcsDriver.listWorktreePaths", cwd, []).pipe(
      // A `prunable` record's directory is gone; another checkout may now sit there.
      Effect.map(({ stdout }) =>
        stdout.split("\0\0").flatMap((record) => {
          const fields = record.split("\0");
          const worktree = fields.find((field) => field.startsWith("worktree "));
          return worktree === undefined || fields.some((field) => field.startsWith("prunable"))
            ? []
            : [path.resolve(cwd, worktree.slice("worktree ".length))];
        }),
      ),
    );

  const withListRefsInvalidation = <A, E>(
    cwd: string,
    effect: Effect.Effect<A, E>,
  ): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.ensuring(
        Effect.all([
          invalidateListRefsSnapshot(cwd).pipe(Effect.ignore),
          invalidateStatusStaticCaches(cwd).pipe(Effect.ignore),
        ]),
      ),
    );
  const invalidateWorktreeCreationCaches = Effect.fn(
    "GitVcsDriverCore.invalidateWorktreeCreationCaches",
  )(function* (cwd: string) {
    let gitCommonDir = yield* readGitCommonDir(cwd).pipe(
      Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
    );
    if (gitCommonDir === null) {
      gitCommonDir = yield* Cache.getOption(
        repositoryPathsCache,
        normalizeRepositoryPathsCacheKey(cwd),
      ).pipe(
        Effect.map((cached) => Option.getOrNull(cached)?.gitCommonDir ?? null),
        Effect.orElseSucceed(() => null),
      );
    }
    yield* Effect.all([
      invalidateListRefsSnapshot(cwd, gitCommonDir).pipe(Effect.ignore),
      invalidateStatusStaticCaches(cwd, gitCommonDir).pipe(Effect.ignore),
    ]);
  });
  const initRepoWithListRefsInvalidation: GitVcsDriver.GitVcsDriver["Service"]["initRepo"] = (
    input,
  ) =>
    initRepo(input).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const cacheKey = normalizeRepositoryPathsCacheKey(input.cwd);
          yield* Cache.invalidate(repositoryPathsRefreshCache, cacheKey);
          yield* Cache.invalidate(repositoryPathsCache, cacheKey);
          yield* invalidateListRefsSnapshot(input.cwd).pipe(Effect.ignore);
        }),
      ),
    );

  // Forwarders retain the underlying Git operation spans.
  return GitVcsDriver.GitVcsDriver.of({
    execute,
    status,
    statusDetails,
    statusDetailsLocal,
    statusDetailsRemote,
    prepareCommitContext,
    commit: Effect.fnUntraced(function* (cwd, subject, body, options) {
      return yield* withListRefsInvalidation(cwd, commit(cwd, subject, body, options));
    }),
    stageFiles: Effect.fnUntraced(function* (cwd, filePaths) {
      return yield* withListRefsInvalidation(cwd, stageFiles(cwd, filePaths));
    }),
    unstageFiles: Effect.fnUntraced(function* (cwd, filePaths) {
      return yield* withListRefsInvalidation(cwd, unstageFiles(cwd, filePaths));
    }),
    discardFiles: Effect.fnUntraced(function* (cwd, files) {
      return yield* withListRefsInvalidation(cwd, discardFiles(cwd, files));
    }),
    amendCommit: Effect.fnUntraced(function* (cwd, message) {
      return yield* withListRefsInvalidation(cwd, amendCommit(cwd, message));
    }),
    fetchCurrentBranch: Effect.fnUntraced(function* (cwd) {
      return yield* withListRefsInvalidation(cwd, fetchCurrentBranch(cwd));
    }),
    pushCurrentBranch: Effect.fnUntraced(function* (cwd, fallbackBranch, options) {
      return yield* withListRefsInvalidation(cwd, pushCurrentBranch(cwd, fallbackBranch, options));
    }),
    pullCurrentBranch: Effect.fnUntraced(function* (cwd) {
      return yield* withListRefsInvalidation(cwd, pullCurrentBranch(cwd));
    }),
    readRangeContext,
    getReviewBranchCommits,
    getReviewDiffPreview,
    getReviewDiffFileContents,
    readConfigValue,
    readConfigSnapshot,
    readBranchBase,
    resolveBaseBranch: resolveBaseBranchRef,
    resolveBranchName,
    listRefs,
    createWorktree: Effect.fnUntraced(function* (input, options) {
      return yield* createWorktree(input, options).pipe(
        Effect.ensuring(invalidateWorktreeCreationCaches(input.cwd)),
      );
    }),
    fetchRefIntoBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetchRefIntoBranch(input));
    }),
    fetchRefCommit,
    resolveCommit,
    refreshCheckedOutBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, refreshCheckedOutBranch(input));
    }),
    ensureRemote: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, ensureRemote(input));
    }),
    resolvePrimaryRemoteName,
    resolveDefaultBranchName,
    fetchRemote: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(
        input.cwd,
        fetchRemote(input).pipe(
          Effect.flatMap((fetched) =>
            fetched
              ? Effect.void
              : fetchRemote({ cwd: input.cwd, remoteName: input.remoteName }).pipe(Effect.asVoid),
          ),
        ),
      );
    }),
    remoteExists,
    remoteBranchExists,
    resolveRemoteTrackingCommit,
    resolveWorktreeBaseRemote,
    fetchWorktreeBaseCommit: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetchWorktreeBaseCommit(input));
    }),
    fetchRemoteBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetchRemoteBranch(input));
    }),
    fetchRemoteTrackingBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, fetchRemoteTrackingBranch(input));
    }),
    setBranchUpstream: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, setBranchUpstream(input));
    }),
    createBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, createBranch(input));
    }),
    writeConfigValue,
    removeWorktree: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, removeWorktree(input));
    }),
    pruneWorktrees: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, pruneWorktrees(input));
    }),
    deleteLocalBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, deleteLocalBranch(input));
    }),
    renameBranch: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, renameBranch(input));
    }),
    createRef: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, createRef(input));
    }),
    switchRef: Effect.fnUntraced(function* (input) {
      return yield* withListRefsInvalidation(input.cwd, switchRef(input));
    }),
    initRepo: initRepoWithListRefsInvalidation,
    listLocalBranchNames,
    listWorktrees: Effect.fnUntraced(function* (cwd) {
      return yield* listWorktrees(cwd);
    }),
    listWorktreePaths,
    listStashes: Effect.fnUntraced(function* (cwd) {
      return yield* listStashes(cwd);
    }),
    pushStash: Effect.fnUntraced(function* (cwd, message) {
      return yield* withListRefsInvalidation(cwd, pushStash(cwd, message));
    }),
    popStash: Effect.fnUntraced(function* (cwd, ref, commit) {
      return yield* withListRefsInvalidation(cwd, popStash(cwd, ref, commit));
    }),
    dropStash: Effect.fnUntraced(function* (cwd, ref, commit) {
      return yield* withListRefsInvalidation(cwd, dropStash(cwd, ref, commit));
    }),
  });
});
