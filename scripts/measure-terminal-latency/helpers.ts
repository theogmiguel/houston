// @effect-diagnostics nodeBuiltinImport:off -- Plain Node script helpers.
/**
 * Pure helpers behind `scripts/measure-terminal-latency.ts`, covered by
 * `scripts/measure-terminal-latency.test.mjs` in CI's script-tests step: shell commands,
 * refusals, line resets, load bounds, flag parsing and segment merging. No timing
 * assertion lives here.
 */

import { summarize } from "../../apps/server/scripts/db-load/stats.ts";
import * as NodePath from "node:path";

// A terminal group holds at most MAX_TERMINALS_PER_GROUP panes including the measured one
// (apps/web/src/types.ts), so at most three further splits can exist beside it.
export const MAX_TERMINALS_PER_GROUP = 4;
export const MAX_LOAD_SPLITS = MAX_TERMINALS_PER_GROUP - 1;
export const DEFAULT_LOAD_SPLITS = MAX_LOAD_SPLITS;
export const LOAD_INTERVAL_MS = 10;

// Key phase

/**
 * Recorded with every report: the same seed reproduces the same sequence of key delays,
 * so a run can be replayed instead of only trusted.
 */
export const KEY_PHASE_SEED = 960;

/** Deterministic PRNG (mulberry32): a small, dependency-free generator for key delays. */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value = (value + Math.imul(value ^ (value >>> 7), value | 61)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The wait before a measured key, as a random phase inside one frame period. Sending the
 * key right after a poll locks it to the frame clock and samples one point of the vsync
 * phase; a random phase samples the whole period instead.
 */
export function keyPhaseDelayMs(random: () => number, frameMs: number): number {
  const frame = Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 1000 / 60;
  return random() * frame;
}

// The command typed into a drawer terminal

/**
 * One word for the drawer's shell: PowerShell needs its own quoting, not POSIX'.
 * PowerShell expands `$` and backticks inside double quotes; a single-quoted string is
 * literal, with an embedded `'` written as `''`.
 */
export function shellQuote(platform: string, value: string): string {
  if (platform === "win32") return `'${value.replaceAll("'", "''")}'`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The line typed into a drawer terminal. The drawer's default shell on Windows is
 * `pwsh.exe`, and PowerShell parses a leading quoted string as an expression - the next
 * quoted word is then a parse error - so a Windows command starts with the call operator.
 */
export function shellCommand(input: {
  readonly platform: string;
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
}): string {
  const words = [input.executable, ...input.args]
    .map((value) => shellQuote(input.platform, value))
    .join(" ");
  return input.platform === "win32" ? `& ${words}` : words;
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
  /** Renderer stamps only: the surface that produced it, so load splits cannot land on measured keys. */
  readonly surfaceId?: number;
}

export interface PaintStamp {
  readonly seq: number;
  /** The frame's begin timestamp, not when the echo necessarily arrived. */
  readonly epochMs: number;
  /** When the read task ran: an upper bound for this paint. */
  readonly readEpochMs: number;
}

export interface SegmentRow {
  readonly seq: number;
  readonly keydownToWriteAcceptedMs: number | null;
  readonly writeAcceptedToOutputMs: number | null;
  readonly outputToCoreWriteMs: number | null;
  readonly coreWriteToPaintMs: number | null;
  /** Core write to the read task that saw the paint: an upper bound on the paint segment. */
  readonly coreWriteToPaintUpperBoundMs: number | null;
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
 * Pairs server stamps with the keystroke whose keydown precedes them, FIFO, once per
 * stage: a key's write-accepted and output-chunk stamps are two events, both its own.
 * A stamp before every key, beyond the window, or with no key left is returned unpaired
 * so the report names it rather than attributing it to the wrong keystroke.
 */
export function pairServerStamps(
  stamps: ReadonlyArray<ProbeStamp>,
  keys: ReadonlyArray<KeyStamp>,
  windowMs = 1000,
): Pairing {
  const paired: ProbeStamp[] = [];
  const unpaired: ProbeStamp[] = [];
  const used = new Set<string>();
  for (const stamp of stamps) {
    const key = keys.find(
      (candidate) =>
        !used.has(`${candidate.seq}\u0000${stamp.stage}`) &&
        candidate.epochMs <= stamp.epochMs &&
        stamp.epochMs - candidate.epochMs <= windowMs,
    );
    if (key === undefined) {
      unpaired.push(stamp);
      continue;
    }
    used.add(`${key.seq}\u0000${stamp.stage}`);
    paired.push({ ...stamp, seq: key.seq });
  }
  return { paired, unpaired };
}

/**
 * The filter that keeps only the measured surface's renderer stamps. The surface always
 * registers an id when the sink exists, so a missing one is a bug: accepting every stamp
 * would let a load split's write or frame land on a measured key.
 */
export function measuredSurfaceStampFilter(
  measuredSurfaceId: number | undefined,
): (stamp: ProbeStamp) => boolean {
  if (measuredSurfaceId === undefined) {
    throw new Error(
      "the measured terminal surface has no latencySurfaceId: renderer stamps cannot be " +
        "attributed to it",
    );
  }
  return (stamp) => stamp.surfaceId === measuredSurfaceId;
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
      coreWriteToPaintUpperBoundMs: span(coreWrite, paint && { epochMs: paint.readEpochMs }),
    });
  }
  return { rows, incomplete, outOfOrder };
}

export interface SegmentSummary {
  readonly completeRows: number;
  readonly keydownToWriteAccepted: LatencySummary;
  readonly writeAcceptedToOutput: LatencySummary;
  readonly outputToCoreWrite: LatencySummary;
  readonly coreWriteToPaint: LatencySummary;
  readonly coreWriteToPaintUpperBound: LatencySummary;
}

/**
 * Percentiles per segment column over the complete rows only: a keystroke missing a stamp
 * is excluded from segment percentiles, never from the door 2 total (S2.3).
 */
export function summarizeSegments(merge: SegmentMerge): SegmentSummary {
  const complete = merge.rows.filter(
    (row) =>
      row.keydownToWriteAcceptedMs !== null &&
      row.writeAcceptedToOutputMs !== null &&
      row.outputToCoreWriteMs !== null &&
      row.coreWriteToPaintMs !== null,
  );
  const column = (pick: (row: SegmentRow) => number | null): LatencySummary =>
    summarizeLatency(
      complete.map(pick).filter((value): value is number => value !== null),
      0,
    );
  return {
    completeRows: complete.length,
    keydownToWriteAccepted: column((row) => row.keydownToWriteAcceptedMs),
    writeAcceptedToOutput: column((row) => row.writeAcceptedToOutputMs),
    outputToCoreWrite: column((row) => row.outputToCoreWriteMs),
    coreWriteToPaint: column((row) => row.coreWriteToPaintMs),
    coreWriteToPaintUpperBound: column((row) => row.coreWriteToPaintUpperBoundMs),
  };
}

// Refusals (the harness starts nothing when one of these returns a message)

/**
 * A desktop window needs a display on Linux; Windows has one without these variables.
 * Any other platform is refused by name - the harness is supported on Linux and Windows.
 */
export function displayRefusal(input: {
  readonly platform: string;
  readonly display?: string | undefined;
  readonly waylandDisplay?: string | undefined;
}): string | undefined {
  if (input.platform === "win32") return undefined;
  if (input.platform !== "linux") {
    return `the desktop run is supported on Linux and Windows only, got ${input.platform}`;
  }
  if (input.display || input.waylandDisplay) return undefined;
  return (
    "no DISPLAY or WAYLAND_DISPLAY to open the desktop window on (linux); " +
    "run this on a machine with a display, or use the S3 dispatch workflow"
  );
}

export type FlagValue =
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly message: string };

/** A flag's value, refusing a flag that is last or followed by another flag by name. */
export function flagValue(args: ReadonlyArray<string>, name: string): FlagValue {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return { ok: true, value: undefined };
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    return { ok: false, message: `--${name} expects a value, got "${value ?? ""}"` };
  }
  return { ok: true, value };
}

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
