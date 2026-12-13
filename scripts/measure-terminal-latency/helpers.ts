// @effect-diagnostics nodeBuiltinImport:off -- Plain Node script helpers.
/**
 * Pure helpers behind `scripts/measure-terminal-latency.ts`: canvas cell diffs, FIFO echo
 * accounting, the per-program line reset, the load-source bound and segment merging.
 * The harness imports them at run time and `scripts/measure-terminal-latency.test.mjs`
 * covers them in CI's script-tests step; no timing assertion lives here.
 */

import { summarize } from "../../apps/server/scripts/db-load/stats.ts";
import * as NodePath from "node:path";

// A terminal group holds at most MAX_TERMINALS_PER_GROUP panes including the measured one
// (apps/web/src/types.ts), so at most three further splits can exist beside it.
export const MAX_TERMINALS_PER_GROUP = 4;
export const MAX_LOAD_SPLITS = MAX_TERMINALS_PER_GROUP - 1;
export const DEFAULT_LOAD_SPLITS = MAX_LOAD_SPLITS;
export const LOAD_INTERVAL_MS = 10;

// Two-cell canvas diff

export interface WatchedCell {
  readonly x: number;
  readonly y: number;
}

/** Whether two reads of the same canvas rectangle differ in any channel. */
export function cellChanged(before: Uint8ClampedArray, after: Uint8ClampedArray): boolean {
  if (before.length !== after.length) return true;
  for (let index = 0; index < before.length; index += 1) {
    if (before[index] !== after[index]) return true;
  }
  return false;
}

/** Per watched cell, whether it changed between the two reads. */
export function changedWatchedCells(
  before: ReadonlyArray<Uint8ClampedArray>,
  after: ReadonlyArray<Uint8ClampedArray>,
): ReadonlyArray<boolean> {
  return before.map((pixels, index) =>
    cellChanged(pixels, after[index] ?? new Uint8ClampedArray(0)),
  );
}

/**
 * Paint is the first frame where the pre-keystroke cursor cell and the cell to its right
 * both changed: the echoed glyph replaced the cursor and the cursor moved onto the next
 * cell. One changed cell alone is not paint - a blinking or hidden cursor toggles only
 * the cursor cell, with no echo at all.
 */
export function bothWatchedCellsChanged(
  before: ReadonlyArray<Uint8ClampedArray>,
  after: ReadonlyArray<Uint8ClampedArray>,
): boolean {
  if (before.length < 2 || after.length < 2) return false;
  return changedWatchedCells(before, after).every(Boolean);
}

// FIFO echo accounting

export interface PendingEcho {
  readonly seq: number;
  readonly text: string;
}

export interface EchoAccounting {
  readonly completed: ReadonlyArray<number>;
  readonly pending: ReadonlyArray<PendingEcho>;
}

/**
 * Consumes an echoed output chunk against the keystrokes still awaiting their echo, in
 * the order they were written. A multi-character chunk can complete several keystrokes;
 * a chunk longer than every pending write keeps the unmatched tail rather than dropping
 * it silently.
 */
export function consumeEcho(pending: ReadonlyArray<PendingEcho>, chunk: string): EchoAccounting {
  const completed: number[] = [];
  const queue = pending.map((entry) => ({ ...entry }));
  let offset = 0;
  while (offset < chunk.length) {
    const head = queue[0];
    if (head === undefined) break;
    const take = Math.min(head.text.length, chunk.length - offset);
    const expected = head.text.slice(0, take);
    const received = chunk.slice(offset, offset + take);
    if (expected !== received) {
      // A mismatch means the echo stream no longer lines up with the write stream: give
      // up on this chunk so the caller can report an accounting failure instead of
      // attributing later bytes to the wrong keystroke.
      return { completed, pending: queue };
    }
    offset += take;
    const rest = head.text.slice(take);
    if (rest.length === 0) {
      completed.push(head.seq);
      queue.shift();
    } else {
      queue[0] = { seq: head.seq, text: rest };
    }
  }
  return { completed, pending: queue };
}

// Per-program line reset

export type ResetProgram = "echo" | "bash" | "powershell";

export interface LineReset {
  /** CDP `Input.dispatchKeyEvent` key value. */
  readonly key: string;
  readonly control: boolean;
  /** The column to wait for; `prompt` means the column recorded when the line began. */
  readonly waitColumn: number | "prompt";
  readonly description: string;
}

/**
 * The reset that clears the line back to where the next measured character starts.
 * The echo program answers its control byte with `\r\x1b[K` and the cursor returns to
 * column 0; a shell prompt occupies columns, so the wait target there is the column the
 * cursor had at the prompt, never an assumed 0.
 */
export function lineResetFor(program: ResetProgram): LineReset {
  switch (program) {
    case "echo":
      return {
        key: "u",
        control: true,
        waitColumn: 0,
        description: "Ctrl+U: the echo program answers with CR, erase-line and column 0",
      };
    case "bash":
      return {
        key: "u",
        control: true,
        waitColumn: "prompt",
        description: "Ctrl+U clears the bash line back to the prompt",
      };
    case "powershell":
      return {
        key: "Escape",
        control: false,
        waitColumn: "prompt",
        description: "Escape clears the PowerShell/PSReadLine line back to the prompt",
      };
  }
}

/** The reset program for a default shell, or undefined (the caller refuses by name). */
export function resetProgramForDefaultShell(shell: string): ResetProgram | undefined {
  const name = shell
    .trim()
    .split(/[\\/]/u)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.exe$/u, "");
  if (name === "bash") return "bash";
  if (name === "pwsh" || name === "powershell") return "powershell";
  return undefined;
}

// Load source

export type LoadThreads =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string };

/**
 * `--load-threads` is bounded by the terminal group cap, not by a tunable: 4 panes per
 * group including the measured one leaves 3 load splits. A larger request refuses by
 * name before anything starts.
 */
export function parseLoadThreads(raw: string | undefined): LoadThreads {
  if (raw === undefined) return { ok: true, value: DEFAULT_LOAD_SPLITS };
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      message: `--load-threads expects a positive whole number, got "${raw}"`,
    };
  }
  if (value > MAX_LOAD_SPLITS) {
    return {
      ok: false,
      message:
        `--load-threads ${value} is above the limit: at most ${MAX_LOAD_SPLITS} load splits ` +
        `(a terminal group holds ${MAX_TERMINALS_PER_GROUP} panes including the measured one, ` +
        `MAX_TERMINALS_PER_GROUP = ${MAX_TERMINALS_PER_GROUP})`,
    };
  }
  return { ok: true, value };
}

export interface LoadInvocation {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
}

/**
 * One fixed Node program on both platforms, with the harness's own Node binary: a
 * per-platform shell loop would measure PowerShell against bash, not Houston.
 */
export function loadProgramInvocation(input: {
  readonly nodePath: string;
  readonly scriptPath: string;
  readonly intervalMs?: number;
  readonly summaryPath: string;
}): LoadInvocation {
  return {
    executable: input.nodePath,
    args: [
      input.scriptPath,
      "--interval-ms",
      String(input.intervalMs ?? LOAD_INTERVAL_MS),
      "--summary",
      input.summaryPath,
    ],
  };
}

// Summaries (apps/server/scripts/db-load/stats.ts owns the percentiles)

export interface LatencySummary {
  readonly n: number;
  readonly misses: number;
  readonly p50: number;
  readonly p95: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function summarizeLatency(samples: ReadonlyArray<number>, misses: number): LatencySummary {
  const summary = summarize(samples);
  return { n: summary.n, misses, p50: round(summary.p50), p95: round(summary.p95) };
}

export function meanOf(values: ReadonlyArray<number>): number | undefined {
  if (values.length === 0) return undefined;
  return round(values.reduce((total, value) => total + value, 0) / values.length);
}

// Segment merging

export type ProbeSource = "renderer" | "server";

export type ProbeStage =
  | "keydown-encode"
  | "onData"
  | "write"
  | "render-frame"
  | "write-accepted"
  | "output-chunk";

export interface ProbeStamp {
  readonly source: ProbeSource;
  readonly stage: ProbeStage;
  readonly seq: number;
  readonly epochMs: number;
}

export interface PaintStamp {
  readonly seq: number;
  readonly epochMs: number;
}

export interface SegmentRow {
  readonly seq: number;
  readonly keydownToWriteAcceptedMs: number | null;
  readonly writeAcceptedToOutputMs: number | null;
  readonly outputToCoreWriteMs: number | null;
  readonly coreWriteToPaintMs: number | null;
}

export interface SegmentMerge {
  readonly rows: ReadonlyArray<SegmentRow>;
  /** Keystrokes missing at least one stamp: excluded from segment percentiles only. */
  readonly incomplete: number;
  /** Named, never dropped: a later stage stamped before an earlier one. */
  readonly outOfOrder: ReadonlyArray<string>;
}

export interface KeyStamp {
  readonly seq: number;
  readonly epochMs: number;
}

export interface Pairing {
  readonly paired: ReadonlyArray<ProbeStamp>;
  readonly unpaired: ReadonlyArray<ProbeStamp>;
}

/**
 * Pairs server stamps (which cannot know a keystroke's sequence number) with the
 * keystroke whose keydown precedes them, in FIFO order. A stamp before every unpaired
 * key, beyond the window, or with no key left is returned unpaired so the report can name
 * it rather than attribute it to the wrong keystroke.
 */
export function pairServerStamps(
  stamps: ReadonlyArray<ProbeStamp>,
  keys: ReadonlyArray<KeyStamp>,
  windowMs = 1000,
): Pairing {
  const paired: ProbeStamp[] = [];
  const unpaired: ProbeStamp[] = [];
  const used = new Set<number>();
  for (const stamp of stamps) {
    const key = keys.find(
      (candidate) =>
        !used.has(candidate.seq) &&
        candidate.epochMs <= stamp.epochMs &&
        stamp.epochMs - candidate.epochMs <= windowMs,
    );
    if (key === undefined) {
      unpaired.push(stamp);
      continue;
    }
    used.add(key.seq);
    paired.push({ ...stamp, seq: key.seq });
  }
  return { paired, unpaired };
}

const uniqueStage = (
  stamps: ReadonlyArray<ProbeStamp>,
  stage: ProbeStage,
): ProbeStamp | undefined => {
  const matching = stamps.filter((stamp) => stamp.stage === stage);
  return matching.length === 1 ? matching[0] : undefined;
};

/**
 * Builds one row per keystroke that has any stamp. The four segments are
 * keydown -> server write acceptance, acceptance -> first echoed chunk,
 * echoed chunk -> renderer core write, core write -> paint. A row missing any of
 * the eight stamps is counted incomplete and its missing segments are null.
 */
export function mergeSegmentStamps(
  stamps: ReadonlyArray<ProbeStamp>,
  paints: ReadonlyArray<PaintStamp>,
): SegmentMerge {
  const seqs = [
    ...new Set([...stamps.map((stamp) => stamp.seq), ...paints.map((paint) => paint.seq)]),
  ].toSorted((left, right) => left - right);
  const rows: SegmentRow[] = [];
  const outOfOrder: string[] = [];
  let incomplete = 0;
  for (const seq of seqs) {
    const own = stamps.filter((stamp) => stamp.seq === seq);
    const keydown = uniqueStage(own, "keydown-encode");
    const accepted = uniqueStage(own, "write-accepted");
    const output = uniqueStage(own, "output-chunk");
    const coreWrite = uniqueStage(own, "write");
    const paint = paints.find((entry) => entry.seq === seq);
    const ordered = [keydown, accepted, output, coreWrite] as const;
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      if (previous !== undefined && current !== undefined && current.epochMs < previous.epochMs) {
        outOfOrder.push(
          `${current.source}:${current.stage} seq ${seq} at ${current.epochMs.toFixed(2)} ` +
            `is before ${previous.source}:${previous.stage} at ${previous.epochMs.toFixed(2)}`,
        );
      }
    }
    if (paint !== undefined && coreWrite !== undefined && paint.epochMs < coreWrite.epochMs) {
      outOfOrder.push(
        `renderer:paint seq ${seq} at ${paint.epochMs.toFixed(2)} is before ` +
          `renderer:write at ${coreWrite.epochMs.toFixed(2)}`,
      );
    }
    const complete =
      keydown !== undefined &&
      accepted !== undefined &&
      output !== undefined &&
      coreWrite !== undefined &&
      paint !== undefined;
    if (!complete) incomplete += 1;
    const span = (from: { epochMs: number } | undefined, to: { epochMs: number } | undefined) =>
      from === undefined || to === undefined ? null : round(to.epochMs - from.epochMs);
    rows.push({
      seq,
      keydownToWriteAcceptedMs: span(keydown, accepted),
      writeAcceptedToOutputMs: span(accepted, output),
      outputToCoreWriteMs: span(output, coreWrite),
      coreWriteToPaintMs: span(coreWrite, paint),
    });
  }
  return { rows, incomplete, outOfOrder };
}

/** Mean interval between consecutive rAF timestamps; undefined below two frames. */
export function meanFrameInterval(frames: ReadonlyArray<number>): number | undefined {
  if (frames.length < 2) return undefined;
  const intervals = frames.slice(1).map((stamp, index) => stamp - frames[index]!);
  return meanOf(intervals);
}

// Refusals (the harness starts nothing when one of these returns a message)

/** Whether `child` is `parent` or below it, after resolving both. */
export function pathInside(parent: string, child: string): boolean {
  const relative = NodePath.relative(NodePath.resolve(parent), NodePath.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

/**
 * The throwaway root must never be the installed channel: a run that points HOUSTON_HOME at
 * `~/.houston` (or below it) would start a development server against the release state.
 */
export function rootRefusal(root: string, houstonHome: string): string | undefined {
  if (!pathInside(houstonHome, root)) return undefined;
  return (
    `the run root ${root} resolves inside ${houstonHome} (the installed channel); ` +
    `use a throwaway directory outside it`
  );
}

/**
 * Desktop mode on Linux reaches Chromium's OSCrypt and the host keychain through the
 * session bus, so it runs only under scripts/with-test-keyring.sh. Windows has no Secret
 * Service; its named equivalent is the temporary USERPROFILE/APPDATA/LOCALAPPDATA profile.
 */
export function keyringRefusal(input: {
  readonly platform: string;
  readonly testKeyring: boolean;
  readonly busAddress: boolean;
}): string | undefined {
  if (input.platform !== "linux") return undefined;
  if (input.testKeyring && input.busAddress) return undefined;
  return (
    "the Linux desktop run needs a throwaway keyring and bus: run it under " +
    "scripts/with-test-keyring.sh (the host keyring is never touched)"
  );
}

export type ShellFlag =
  | { readonly ok: true; readonly value: "echo" | "default" }
  | { readonly ok: false; readonly message: string };

export function parseShellFlag(raw: string | undefined): ShellFlag {
  if (raw === undefined) return { ok: true, value: "echo" };
  if (raw === "default") return { ok: true, value: "default" };
  return {
    ok: false,
    message: `--shell expects "default" (the platform shell beside the echo headline), got "${raw}"`,
  };
}
