// A probe speaks JSON-RPC to a user's MCP server; schema decoding would reject foreign payloads.
// A stdio probe owns a killable child and its own deadline outside the Effect runtime, and the
// HTTP probe posts to the URL the user configured rather than to Houston.
// @effect-diagnostics preferSchemaOverJson:off nodeBuiltinImport:off globalTimers:off globalFetchInEffect:off - A stdio probe owns a killable child and its deadline; the HTTP probe is an outside MCP client to the user's own server.
import * as NodeChildProcess from "node:child_process";

import { discardResponseBody, responsePayloads } from "@houston-app/shared/mcpResponsePayloads";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

/** The revision Houston's own MCP client speaks; servers negotiate down from it. */
const MCP_PROTOCOL_VERSION = "2025-06-18";

/**
 * A cold `npx` install can take many seconds before the server answers. Fifteen seconds is a
 * guess to be measured on the testbed; a slower server shows a timeout the user can retry.
 */
export const PROBE_TIMEOUT_MS = 15_000;

/**
 * One row per tool. Real servers list tens, so this is far above normal; crossing it means the
 * server is misbehaving and the reply names the limit instead of growing without bound.
 */
export const MAX_PROBE_TOOLS = 500;

/** Tool descriptions are untrusted text rendered in Settings; cap what one may push on the wire. */
export const MAX_TOOL_DESCRIPTION_CHARS = 2_048;

/** Tool names prefix every call and are shown too; a long one is still only so useful to a row. */
export const MAX_TOOL_NAME_CHARS = 256;

/** Enough stderr to show a stack or auth failure, bounded so a chatty server cannot flood the wire. */
export const MAX_STDERR_TAIL_BYTES = 8_192;

export interface RawMcpTool {
  readonly name: string;
  readonly description: string;
}

export type ClientOutcome =
  | { readonly ok: true; readonly tools: ReadonlyArray<RawMcpTool>; readonly toolCount: number }
  | {
      readonly ok: false;
      readonly reason: "needs-sign-in" | "failed" | "timeout";
      readonly message?: string;
      readonly stderrTail?: string;
    };

const TRAILING_CR = /\r$/u;

const describeCause = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** The environment a probe child gets: the platform's basics plus what the server config sets. */
export function probeEnvironment(
  platform: NodeJS.Platform,
  base: NodeJS.ProcessEnv,
  serverEnv: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  // Houston's own credentials live in other variables, never in these; a child that needs one
  // of them must set it in its server config.
  const allowed =
    platform === "win32"
      ? // npm and npx keep their cache and global prefix under APPDATA and LOCALAPPDATA.
        [
          "PATH",
          "HOME",
          "USERPROFILE",
          "SystemRoot",
          "TEMP",
          "TMP",
          "PATHEXT",
          "COMSPEC",
          "APPDATA",
          "LOCALAPPDATA",
        ]
      : ["PATH", "HOME"];
  const environment: NodeJS.ProcessEnv = {};
  for (const name of allowed) {
    const value = base[name];
    if (value !== undefined) environment[name] = value;
  }
  return { ...environment, ...serverEnv };
}

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

const asEnvelope = (value: unknown): JsonRpcEnvelope | null =>
  typeof value === "object" && value !== null ? (value as JsonRpcEnvelope) : null;

function readTools(result: unknown): {
  readonly tools: ReadonlyArray<RawMcpTool>;
  readonly nextCursor?: string;
} {
  const record =
    typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  const raw = Array.isArray(record.tools) ? record.tools : [];
  const tools: RawMcpTool[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const tool = entry as { readonly name?: unknown; readonly description?: unknown };
    if (typeof tool.name !== "string" || tool.name.trim().length === 0) continue;
    const description = typeof tool.description === "string" ? tool.description : "";
    tools.push({
      name:
        tool.name.length > MAX_TOOL_NAME_CHARS
          ? tool.name.slice(0, MAX_TOOL_NAME_CHARS)
          : tool.name,
      description:
        description.length > MAX_TOOL_DESCRIPTION_CHARS
          ? description.slice(0, MAX_TOOL_DESCRIPTION_CHARS)
          : description,
    });
  }
  const nextCursor = typeof record.nextCursor === "string" ? record.nextCursor : undefined;
  return nextCursor === undefined ? { tools } : { tools, nextCursor };
}

export interface StdioProbeInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly shell: boolean;
  readonly timeoutMs: number;
}

/**
 * Spawns the command, runs `initialize` and `tools/list` over stdin/stdout, then kills it. The
 * child gets only the environment its config sets, so no Houston credential reaches it.
 */
export const probeStdioTransport = Effect.fn("AgentToolsProbe.probeStdioTransport")(function* (
  input: StdioProbeInput,
) {
  return yield* Effect.tryPromise({
    try: (signal) => runStdio(input, signal),
    catch: (cause) => ({ _tag: "StdioProbeError" as const, cause }),
  }).pipe(Effect.catch((error) => Effect.succeed(failedFromCause(error.cause))));
});

function failedFromCause(cause: unknown): ClientOutcome {
  return { ok: false, reason: "failed", message: `Probe failed: ${describeCause(cause)}` };
}

function runStdio(input: StdioProbeInput, signal: AbortSignal): Promise<ClientOutcome> {
  return new Promise<ClientOutcome>((resolve) => {
    let settled = false;
    let stderr = Buffer.alloc(0);
    let stdoutBuffer = "";
    let exited = false;
    const pending = new Map<number, (envelope: JsonRpcEnvelope) => void>();
    let nextId = 0;

    const child = NodeChildProcess.spawn(input.command, [...input.args], {
      env: input.environment,
      shell: input.shell,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const kill = () => {
      if (exited) return;
      child.kill("SIGTERM");
      const hardKill = setTimeout(() => {
        if (!exited) child.kill("SIGKILL");
      }, 250);
      hardKill.unref();
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      kill();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };

    const finish = (outcome: ClientOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const fail = (reason: "failed" | "timeout", message: string) =>
      finish({
        ok: false,
        reason,
        message,
        ...(stderr.length === 0 ? {} : { stderrTail: stderr.toString("utf8") }),
      });

    const onAbort = () => finish({ ok: false, reason: "failed", message: "Probe was cancelled." });

    const timer = setTimeout(
      () => fail("timeout", `Probe did not finish within ${input.timeoutMs} ms.`),
      input.timeoutMs,
    );
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });

    const send = (message: unknown) => {
      if (settled) return;
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch (cause) {
        fail("failed", `Could not write to the MCP server: ${describeCause(cause)}`);
      }
    };

    const request = (method: string, params: unknown) =>
      new Promise<JsonRpcEnvelope>((resolveRequest) => {
        const id = nextId++;
        pending.set(id, resolveRequest);
        send({ jsonrpc: "2.0", id, method, params });
      });

    const handleEnvelope = (envelope: JsonRpcEnvelope) => {
      const id = typeof envelope.id === "number" ? envelope.id : undefined;
      if (id === undefined) return;
      const resolver = pending.get(id);
      if (resolver === undefined) return;
      pending.delete(id);
      resolver(envelope);
    };

    const handleLine = (line: string) => {
      if (line.trim().length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const envelope = asEnvelope(entry);
          if (envelope !== null) handleEnvelope(envelope);
        }
        return;
      }
      const envelope = asEnvelope(parsed);
      if (envelope !== null) handleEnvelope(envelope);
    };

    child.stdout.setEncoding("utf8");
    // A kill can surface EPIPE on stdin after the response was read; the outcome already settled.
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let index = stdoutBuffer.indexOf("\n");
      while (index >= 0) {
        const line = stdoutBuffer.slice(0, index).replace(TRAILING_CR, "");
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        handleLine(line);
        index = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = Buffer.concat([stderr, chunk]);
      if (stderr.length > MAX_STDERR_TAIL_BYTES) {
        stderr = stderr.subarray(stderr.length - MAX_STDERR_TAIL_BYTES);
      }
    });
    child.on("error", (cause) => {
      exited = true;
      fail("failed", `Could not start "${input.command}": ${describeCause(cause)}`);
    });
    child.on("exit", () => {
      exited = true;
    });
    // `close` follows the stdio streams, so the stderr tail is complete when the server dies.
    child.on("close", (code, exitSignal) => {
      if (settled) return;
      const how = exitSignal === null ? `exit code ${code ?? "unknown"}` : `signal ${exitSignal}`;
      fail("failed", `MCP server "${input.command}" stopped (${how}) before answering.`);
    });

    void (async () => {
      const initialized = await request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "houston-probe", version: "0.0.0" },
      });
      if (settled) return;
      if (initialized.error !== undefined) {
        fail("failed", `MCP initialize failed: ${JSON.stringify(initialized.error)}`);
        return;
      }
      send({ jsonrpc: "2.0", method: "notifications/initialized" });

      const tools: RawMcpTool[] = [];
      let toolCount = 0;
      let cursor: string | undefined;
      do {
        const listed = await request("tools/list", cursor === undefined ? {} : { cursor });
        if (settled) return;
        if (listed.error !== undefined) {
          fail("failed", `MCP tools/list failed: ${JSON.stringify(listed.error)}`);
          return;
        }
        const page = readTools(listed.result);
        for (const tool of page.tools) {
          toolCount += 1;
          if (tools.length < MAX_PROBE_TOOLS) tools.push(tool);
        }
        cursor = page.nextCursor;
      } while (cursor !== undefined && toolCount <= MAX_PROBE_TOOLS);

      finish({ ok: true, tools, toolCount });
    })().catch((cause) => fail("failed", `Probe failed: ${describeCause(cause)}`));
  });
}

interface HttpProbeFailure {
  readonly _tag: "HttpProbeFailure";
  readonly reason: "needs-sign-in" | "failed";
  readonly message: string;
}

const httpFailure = (reason: HttpProbeFailure["reason"], message: string): HttpProbeFailure => ({
  _tag: "HttpProbeFailure",
  reason,
  message,
});

export interface HttpProbeInput {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

/**
 * Streamable HTTP `initialize` and `tools/list`. A 401 is the server asking for a sign-in, which
 * Houston reports as `needs-sign-in` rather than a failure.
 */
export const probeHttpTransport = Effect.fn("AgentToolsProbe.probeHttpTransport")(function* (
  input: HttpProbeInput,
) {
  const fetchImplementation = fetch;
  return yield* Effect.gen(function* () {
    const exchange = Effect.gen(function* () {
      let sessionId: string | null = null;
      let protocolVersion: string | null = null;
      let nextId = 0;

      const headers = () => ({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...input.headers,
        ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
        ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
      });

      const send = Effect.fn("AgentToolsProbe.send")(function* (message: unknown) {
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetchImplementation(input.url, {
              method: "POST",
              headers: headers(),
              body: JSON.stringify(message),
              // A redirect would carry the configured headers to a URL the user did not choose.
              redirect: "manual",
              signal,
            }),
          catch: (cause) =>
            httpFailure("failed", `Could not reach ${input.url}: ${describeCause(cause)}`),
        });
        if (response.status === 401) {
          // Only a Bearer challenge means Houston could sign in; any other 401 has no
          // authorization flow for it to run, so it stays an ordinary failure.
          const challenge = response.headers.get("www-authenticate") ?? "";
          yield* discardResponseBody(response);
          return yield* Effect.fail(
            challenge.trim().toLowerCase().startsWith("bearer")
              ? httpFailure("needs-sign-in", `${input.url} asked for a sign-in (HTTP 401).`)
              : httpFailure("failed", `${input.url} responded with HTTP 401.`),
          );
        }
        if (!response.ok) {
          yield* discardResponseBody(response);
          return yield* Effect.fail(
            httpFailure("failed", `${input.url} responded with HTTP ${response.status}.`),
          );
        }
        sessionId = response.headers.get("mcp-session-id") ?? sessionId;
        const payloads = yield* Stream.runCollect(
          responsePayloads(response, (cause) =>
            httpFailure("failed", `Could not read ${input.url}: ${describeCause(cause)}`),
          ),
        );
        for (const payload of payloads) {
          const result = asEnvelope(payload)?.result;
          const version =
            typeof result === "object" && result !== null
              ? (result as { readonly protocolVersion?: unknown }).protocolVersion
              : undefined;
          if (typeof version === "string" && version.length > 0) protocolVersion = version;
        }
        return payloads;
      });

      const request = Effect.fn("AgentToolsProbe.request")(function* (
        method: string,
        params: unknown,
      ) {
        const id = `houston-probe-${nextId++}`;
        const payloads = yield* send({ jsonrpc: "2.0", id, method, params });
        const envelope = asEnvelope(payloads.find((entry) => asEnvelope(entry)?.id === id));
        if (envelope === null || envelope.error !== undefined) {
          return yield* Effect.fail(
            httpFailure(
              "failed",
              envelope === null
                ? `${input.url} did not answer ${method}.`
                : `MCP ${method} failed: ${JSON.stringify(envelope.error)}`,
            ),
          );
        }
        return envelope;
      });

      yield* request("initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "houston-probe", version: "0.0.0" },
      });
      yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });

      const tools: RawMcpTool[] = [];
      let toolCount = 0;
      let cursor: string | undefined;
      do {
        const listed = yield* request("tools/list", cursor === undefined ? {} : { cursor });
        const page = readTools(listed.result);
        for (const tool of page.tools) {
          toolCount += 1;
          if (tools.length < MAX_PROBE_TOOLS) tools.push(tool);
        }
        cursor = page.nextCursor;
      } while (cursor !== undefined && toolCount <= MAX_PROBE_TOOLS);

      return { ok: true, tools, toolCount } as const;
    }).pipe(
      Effect.catch((failure: HttpProbeFailure) =>
        Effect.succeed<ClientOutcome>({
          ok: false,
          reason: failure.reason,
          message: failure.message,
        }),
      ),
    );

    const timed = yield* exchange.pipe(Effect.timeoutOption(Duration.millis(input.timeoutMs)));
    if (Option.isNone(timed)) {
      return {
        ok: false,
        reason: "timeout",
        message: `Probe did not finish within ${input.timeoutMs} ms.`,
      } satisfies ClientOutcome;
    }
    return timed.value;
  });
});
