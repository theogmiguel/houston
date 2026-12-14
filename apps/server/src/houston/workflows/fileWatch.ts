// @effect-diagnostics nodeBuiltinImport:off - a path is judged by its real location, and a folder is watched by the native watcher.
// A wait on a file: what it keeps for the engine, when it has got where it wanted, how a path is
// held to the registered projects, and the stream of a path's states from the file system.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { WorkflowHoustonError } from "./houstonServices.ts";

export const FILE_UNTIL = ["changed", "exists", "removed"] as const;
export type FileUntil = (typeof FILE_UNTIL)[number];

/**
 * Events of one save arrive in a burst: an editor or a build writes a temporary file, renames it
 * and sets its times within a few tens of milliseconds. Looking once after the burst, not on each
 * event, keeps a wait from reading a file halfway through. 100 ms is longer than those bursts and
 * far below anything a person waiting on a file would notice.
 */
export const FILE_EVENT_DEBOUNCE = Duration.millis(100);

/** What a wait on a file keeps for the engine to look at. */
export interface FileWatch {
  readonly kind: "fs";
  readonly until: FileUntil;
  /** Absolute, with symbolic links in its existing part resolved, and inside a project. */
  readonly path: string;
  /** The file as it was when the wait opened, read from the file system, which `changed` is measured against. */
  readonly baseline: FileState;
}

/** A file at one moment. */
export interface FileState {
  readonly exists: boolean;
  /** When it was last written, as epoch milliseconds; null when it does not exist. */
  readonly modifiedMs: number | null;
}

/** What a file wait gives back. */
export const FileReached = Schema.Struct({
  until: Schema.Literals(FILE_UNTIL),
  path: Schema.String,
  exists: Schema.Boolean,
  /** When the file was last written, ISO; null when it does not exist. */
  modifiedAt: Schema.NullOr(Schema.String),
});
export type FileReached = typeof FileReached.Type;

/**
 * Whether the file has got where the wait wanted it. `changed` is a file written (or created) since
 * the wait opened: its recorded time differs from the one the file had then, both read from the
 * same file system, so a change while the server was down still counts and a clock that differs
 * from the server's does not matter; a file that was removed is `removed`, not `changed`.
 */
export const fileReached = (
  watch: Pick<FileWatch, "until" | "baseline">,
  state: FileState,
): boolean => {
  switch (watch.until) {
    case "exists":
      return state.exists;
    case "removed":
      return !state.exists;
    case "changed":
      return (
        state.exists &&
        state.modifiedMs !== null &&
        (!watch.baseline.exists || state.modifiedMs !== watch.baseline.modifiedMs)
      );
  }
};

export const fileReachedOf = (watch: FileWatch, state: FileState): FileReached => ({
  until: watch.until,
  path: watch.path,
  exists: state.exists,
  modifiedAt:
    state.modifiedMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(state.modifiedMs)),
});

const isInside = (root: string, target: string): boolean => {
  const relative = NodePath.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
};

const realpathOrNull = (path: string) =>
  Effect.promise(() => NodeFS.promises.realpath(path).catch(() => null));

/** The part of `path` that exists, with its links resolved, and the part below it that does not. */
const resolveExisting = Effect.fnUntraced(function* (path: string) {
  let head = path;
  const rest: Array<string> = [];
  for (;;) {
    const real = yield* realpathOrNull(head);
    if (real !== null) return NodePath.join(real, ...rest.toReversed());
    const parent = NodePath.dirname(head);
    if (parent === head) return path;
    rest.push(NodePath.basename(head));
    head = parent;
  }
});

/**
 * The path a wait may watch: absolute, and after resolving `..` and symbolic links inside one of
 * the folders of the registered projects or of a worktree Houston manages for one. A path anywhere else is refused, so a workflow file
 * that was approved for one project cannot be made to watch another part of the machine.
 */
export const resolveWatchable = Effect.fn("FileWatch.resolveWatchable")(function* (
  roots: ReadonlyArray<string>,
  input: string,
  /** Whether the target is in a checkout Houston manages for a registered project, beside its folder. */
  inManagedCheckout?: (target: string) => Effect.Effect<boolean, WorkflowHoustonError>,
) {
  if (typeof input !== "string" || !NodePath.isAbsolute(input)) {
    return yield* new WorkflowHoustonError({
      reason: `A file wait needs an absolute path inside a project registered in Houston, not ${String(input)}.`,
    });
  }
  const target = yield* resolveExisting(NodePath.resolve(input));
  for (const root of roots) {
    const real = yield* resolveExisting(NodePath.resolve(root));
    if (isInside(real, target)) return target;
  }
  if (inManagedCheckout !== undefined && (yield* inManagedCheckout(target))) return target;
  return yield* new WorkflowHoustonError({
    reason: `A file wait cannot watch ${input}: it is outside every project registered in Houston (${roots.length === 0 ? "none is registered" : roots.join(", ")}) and every worktree Houston made for one. Watch a path inside a project or one of its worktrees.`,
  });
});

/** The file as the file system has it now. */
export const readFileState = (path: string) =>
  Effect.promise((): Promise<FileState> =>
    NodeFS.promises.stat(path).then(
      (stat) => ({ exists: true, modifiedMs: stat.mtimeMs }),
      () => ({ exists: false, modifiedMs: null }),
    ),
  );

/** The closest folder above `path`, or `path` itself when it is one, that exists. */
const nearestFolder = Effect.fnUntraced(function* (path: string) {
  let head = path;
  for (;;) {
    const stat = yield* Effect.promise(() => NodeFS.promises.stat(head).catch(() => null));
    if (stat?.isDirectory()) return head;
    const parent = NodePath.dirname(head);
    if (parent === head) return head;
    head = parent;
  }
});

/** What `fileStates` leans on, so a test can stand in for the native watcher. */
export interface FileSource {
  readonly watch?: typeof NodeFS.watch;
  /**
   * The path as it resolves now, or why it may no longer be watched. Asked before every look, so a
   * link swapped to point elsewhere, or a project that was removed, ends the stream instead of
   * having the file outside the projects read.
   */
  readonly resolve?: (path: string) => Effect.Effect<string, WorkflowHoustonError>;
}

/**
 * The file's state now, then again after each burst of changes beside it. The folder watched is
 * the file's own, or the closest one that exists while the file's folder does not, and watching
 * moves down as the missing folders appear. The watcher is opened before the file is looked at,
 * so a change in between is not lost. A watcher that reports an error is closed and opened again
 * at the next look, even when the folder is the same, and a failure to open one (the system's
 * limit of watchers, a folder that went away) fails the stream with the reason.
 */
// oxlint-disable-next-line houston/require-traced-definition -- it returns a stream fed by the native watcher; there is no single operation to span
export const fileStates = (
  path: string,
  source: FileSource = {},
): Stream.Stream<FileState, WorkflowHoustonError> =>
  Stream.callback<FileState, WorkflowHoustonError>((queue) =>
    Effect.gen(function* () {
      const watchFolder = source.watch ?? NodeFS.watch;
      const confirm = Effect.fnUntraced(function* () {
        if (source.resolve === undefined) return;
        const now = yield* source.resolve(path);
        if (now !== path) {
          return yield* new WorkflowHoustonError({
            reason: `The watched path ${path} now resolves to ${now}: a link on it changed since the wait opened. Open the wait again for the new path.`,
          });
        }
      });
      const pokes = yield* Queue.unbounded<void>();
      let anchor = "";
      let watcher: NodeFS.FSWatcher | undefined;
      // Set by a watcher's own error: whatever it was watching is no longer reported.
      let dead = false;
      const open = Effect.fnUntraced(function* () {
        const next = yield* nearestFolder(NodePath.dirname(path));
        if (next === anchor && watcher !== undefined && !dead) return;
        watcher?.close();
        watcher = undefined;
        dead = false;
        anchor = next;
        yield* Effect.try({
          try: () => {
            const opened = watchFolder(anchor, { persistent: false }, () => {
              Queue.offerUnsafe(pokes, undefined);
            });
            opened.on("error", () => {
              dead = true;
              Queue.offerUnsafe(pokes, undefined);
            });
            watcher = opened;
          },
          catch: (cause) =>
            new WorkflowHoustonError({
              reason: `Could not watch ${anchor} for ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => watcher?.close()));
      yield* confirm();
      yield* open();
      yield* Queue.offer(queue, yield* readFileState(path));
      yield* Effect.forever(
        Effect.gen(function* () {
          yield* Queue.take(pokes);
          yield* Effect.sleep(FILE_EVENT_DEBOUNCE);
          yield* Queue.clear(pokes);
          yield* confirm();
          yield* open();
          yield* Queue.offer(queue, yield* readFileState(path));
        }),
      ).pipe(Effect.catch((error) => Queue.fail(queue, error)), Effect.forkScoped);
    }),
  );
