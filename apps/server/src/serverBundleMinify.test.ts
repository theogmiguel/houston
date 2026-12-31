// @effect-diagnostics nodeBuiltinImport:off - bundles a temp fixture with vite-plus/pack and runs Node on it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterEach, describe, expect, it } from "vite-plus/test";
import { build as packBuild } from "vite-plus/pack";

import serverConfig from "../vite.config.ts";

const REPO_ROOT = NodeURL.fileURLToPath(new URL("../../..", import.meta.url));
const SERVER_DIR = NodePath.join(REPO_ROOT, "apps/server");
const SSH_TUNNEL_ENTRY = NodePath.join(REPO_ROOT, "packages/ssh/src/tunnel.ts");
const NON_ASCII = /[\u{80}-\u{10ffff}]/u;

const tempDirs: Array<string> = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function extractRemoteNodeCheckScript(envScript: string): string {
  const match = envScript.match(
    /node - "\$HOUSTON_NODE_ENGINE_RANGE" <<'NODE'\r?\n([\s\S]*?)\r?\nNODE/,
  );
  if (!match || match[1] === undefined) {
    throw new Error("Could not find embedded Node engine check script in buildRemoteNodeEnvScript");
  }
  return match[1];
}

function runRemoteNodeCheck(script: string, version: string, range: string) {
  const prelude = `Object.defineProperty(process.versions, "node", { value: ${JSON.stringify(version)}, configurable: true });\n`;
  return NodeChildProcess.spawnSync(process.execPath, ["-", range], {
    input: `${prelude}${script}`,
    encoding: "utf8",
  });
}

describe("server bundle minification", () => {
  it("minifies with ASCII-only output and preserves function names in Error stacks and Effect.fn logs", async () => {
    const dir = makeTempDir("houston-minify-names-");
    const entryFile = NodePath.join(dir, "fixture.ts");
    const outDir = NodePath.join(dir, "out");
    NodeFS.writeFileSync(
      entryFile,
      [
        'import * as Cause from "effect/Cause";',
        'import * as Effect from "effect/Effect";',
        'import * as Logger from "effect/Logger";',
        'export const nonAsciiGreeting = "caf\\u00e9 \\u2014 \\u{1F680}";',
        "export function explodeFromNamedServerFunction(input: number) {",
        "  const verboseLocalVariableName = input + 1;",
        '  throw new Error("named failure " + verboseLocalVariableName);',
        "}",
        'export const runLoggedEffectFn = Effect.fn("server.testSpan")(function* explodeInsideEffectFn(input: number) {',
        "  const verboseInnerVariableName = input * 2;",
        '  return yield* Effect.die(new Error("effect failure " + verboseInnerVariableName));',
        "});",
        "export async function captureEffectFnErrorLog() {",
        "  const entries: Array<string> = [];",
        "  const captureLogger = Logger.make(({ message, cause }) => {",
        "    entries.push(`${String(message)} | ${Cause.pretty(cause)}`);",
        "  });",
        "  await Effect.runPromise(",
        "    runLoggedEffectFn(21).pipe(",
        "      Effect.catchCause((cause) =>",
        '        Effect.logError("server handler failed", cause),',
        "      ),",
        "      Effect.provide(Logger.layer([captureLogger])),",
        "    ),",
        "  );",
        "  return entries;",
        "}",
      ].join("\n"),
    );

    const packConfig = Array.isArray(serverConfig.pack) ? serverConfig.pack[0] : serverConfig.pack;
    expect(packConfig).toBeDefined();
    const serverOutputOptions =
      typeof packConfig?.outputOptions === "object" ? packConfig.outputOptions : {};
    await packBuild({
      cwd: SERVER_DIR,
      entry: { fixture: entryFile },
      outDir,
      format: "esm",
      clean: true,
      dts: false,
      sourcemap: false,
      logLevel: "silent",
      outputOptions: {
        ...serverOutputOptions,
        codeSplitting: false,
      },
      deps: {
        neverBundle: [/^effect(\/|$)/],
      },
    });

    const builtFile = NodePath.join(outDir, "fixture.mjs");
    const builtSource = NodeFS.readFileSync(builtFile, "utf8");
    expect(NON_ASCII.test(builtSource)).toBe(false);
    expect(builtSource).not.toContain("verboseLocalVariableName");
    expect(builtSource).not.toContain("verboseInnerVariableName");

    const built = (await import(NodeURL.pathToFileURL(builtFile).href)) as {
      readonly nonAsciiGreeting: string;
      readonly explodeFromNamedServerFunction: (input: number) => never;
      readonly captureEffectFnErrorLog: () => Promise<Array<string>>;
    };

    expect(built.nonAsciiGreeting).toBe("caf\u00e9 \u2014 \u{1F680}");

    let thrownStack = "";
    try {
      built.explodeFromNamedServerFunction(41);
    } catch (error) {
      thrownStack = error instanceof Error ? (error.stack ?? "") : String(error);
    }
    expect(thrownStack).toContain("explodeFromNamedServerFunction");

    const logs = await built.captureEffectFnErrorLog();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("server.testSpan");
    expect(logs[0]).toContain("explodeInsideEffectFn");
  });

  it("produces a working SSH remote Node engine check script from minified bundle output", async () => {
    const dir = makeTempDir("houston-minify-ssh-");
    const entryFile = NodePath.join(dir, "ssh-entry.ts");
    const outDir = NodePath.join(dir, "out");
    NodeFS.writeFileSync(
      entryFile,
      `export { buildRemoteNodeEnvScript } from ${JSON.stringify(SSH_TUNNEL_ENTRY)};\n`,
    );

    const packConfig = Array.isArray(serverConfig.pack) ? serverConfig.pack[0] : serverConfig.pack;
    expect(packConfig).toBeDefined();
    const serverOutputOptions =
      typeof packConfig?.outputOptions === "object" ? packConfig.outputOptions : {};
    await packBuild({
      cwd: SERVER_DIR,
      entry: { sshEntry: entryFile },
      outDir,
      format: "esm",
      clean: true,
      dts: false,
      sourcemap: false,
      logLevel: "silent",
      outputOptions: {
        ...serverOutputOptions,
        codeSplitting: false,
      },
      deps: {
        neverBundle: [/^effect(\/|$)/, /^@effect\//],
      },
    });

    const builtFile = NodePath.join(outDir, "sshEntry.mjs");
    const builtSource = NodeFS.readFileSync(builtFile, "utf8");
    expect(NON_ASCII.test(builtSource)).toBe(false);
    const built = (await import(NodeURL.pathToFileURL(builtFile).href)) as {
      readonly buildRemoteNodeEnvScript: (input?: { readonly nodeEngineRange?: string }) => string;
    };

    const envScript = built.buildRemoteNodeEnvScript({ nodeEngineRange: ">=20.19" });
    const checkScript = extractRemoteNodeCheckScript(envScript);

    const passing = runRemoteNodeCheck(checkScript, "v20.19.0", ">=20.19");
    expect(passing.status).toBe(0);
    expect(passing.stderr).toBe("");

    const failing = runRemoteNodeCheck(checkScript, "v18.0.0", ">=20.19");
    expect(failing.status).toBe(1);
    expect(failing.stderr).toBe("Remote node v18.0.0 does not satisfy required range >=20.19.\n");
  });
});
