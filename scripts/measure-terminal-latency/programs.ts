/**
 * The two Node programs written into the run root. Both run under the same Node binary
 * on either platform, so a Windows/Linux difference is Houston's path and the PTY, never
 * a shell's line editor.
 */

/**
 * Raw-mode echo: every input byte is written back. The reset byte (Ctrl+U, 0x15) answers
 * CR + erase-line and leaves the cursor at column 0, which is the line-reset contract the
 * harness waits on.
 */
export function echoProgramSource(): string {
  return `const stdin = process.stdin;
if (stdin.isTTY) stdin.setRawMode(true);
stdin.resume();
stdin.on("data", (chunk) => {
  for (const byte of chunk) {
    if (byte === 0x15) process.stdout.write("\\r\\u001b[K");
    else process.stdout.write(Buffer.from([byte]));
  }
});
`;
}

/**
 * The load source: one line every interval, on a timer, counting its own lines. On
 * SIGINT/SIGTERM it writes the measured count and elapsed time to --summary, so the
 * report carries a measured line rate rather than the configured interval.
 */
export function loadProgramSource(): string {
  return `const NodeFS = require("node:fs");
const args = process.argv.slice(2);
const value = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const intervalMs = Number(value("--interval-ms", 10));
const summaryPath = value("--summary", null);
const startedAt = performance.now();
let lines = 0;
const timer = setInterval(() => {
  lines += 1;
  process.stdout.write("load " + lines + "\\n");
}, intervalMs);
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  clearInterval(timer);
  const elapsedMs = performance.now() - startedAt;
  if (summaryPath) {
    NodeFS.writeFileSync(
      summaryPath,
      JSON.stringify({
        lines,
        elapsedMs,
        intervalMs,
        linesPerSecond: elapsedMs > 0 ? lines / (elapsedMs / 1000) : null,
      }) + "\\n",
    );
  }
  process.exit(0);
};
process.on("SIGINT", finish);
process.on("SIGTERM", finish);
`;
}
