import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId, type WorkflowRun } from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as NetService from "@houston-app/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as HoustonSecrets from "../houston/secrets/HoustonSecrets.ts";
import * as HookTokens from "../houston/workflows/hookTokens.ts";
import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { resolveCliAuthConfig } from "./config.ts";
import { workflowCommand } from "./workflow.ts";

/** The label of each MCP session the CLI opened, in order. */
const sessionLabels: Array<string> = [];

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: (input) =>
        Effect.map(
          DateTime.now,
          (expiresAt) => (
            sessionLabels.push(input.label),
            {
              sessionId: AuthSessionId.make("test-session"),
              token: "synthetic-token",
              expiresAt,
            }
          ),
        ),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const makeRun = (status: WorkflowRun["status"]): WorkflowRun => ({
  runId: "run-1",
  workflow: "review",
  version: 1,
  title: "review pr-1",
  status,
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-20T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  endedAt: ["running", "waiting", "paused"].includes(status) ? null : "2026-11-20T00:00:00.000Z",
});

/** Runs `houston workflow <args>` against a live-looking server whose houston_workflow_run is `call`. */
const runCli = (
  args: ReadonlyArray<string>,
  call: McpBridge.McpToolSession["call"] = () => Effect.die("no tool call expected"),
  env: NodeJS.ProcessEnv = {},
  prepare: (
    baseDir: string,
  ) => Effect.Effect<
    void,
    never,
    | FileSystem.FileSystem
    | Path.Path
    | Digest.Digest
    | NetService.NetService
    | SecureRandom.SecureRandom
  > = () => Effect.void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-workflow-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    yield* prepare(baseDir);
    // The console is kept across the runs of one test, so each run reports what it added.
    const logsBefore = (yield* TestConsole.logLines).length;
    const errorsBefore = (yield* TestConsole.errorLines).length;
    const calls: Array<Readonly<Record<string, unknown>>> = [];
    const tools: Array<string> = [];
    using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
      Effect.succeed({
        call: (tool, input) => {
          calls.push(input);
          tools.push(tool);
          return call(tool, input);
        },
      }),
    );
    const error = yield* Command.runWith(workflowCommand, { version: "0.0.0" })([
      ...args,
      "--base-dir",
      baseDir,
    ]).pipe(
      Effect.flip,
      Effect.orElseSucceed(() => undefined),
    );
    return {
      error,
      calls,
      tools,
      errors: (yield* TestConsole.errorLines).slice(errorsBefore),
      logs: (yield* TestConsole.logLines).slice(logsBefore),
    };
  }).pipe(
    Effect.scoped,
    // Not this process's own: a test run inside an agent's thread would answer as that thread.
    Effect.provideService(HostProcess.Environment, env),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOUSTON_PORT: "3773" } })),
      ),
    ),
  );

/** Answers each action with the run in `status`, as the server does. */
const serving =
  (status: WorkflowRun["status"]): McpBridge.McpToolSession["call"] =>
  () =>
    Effect.succeed({ structuredContent: { run: makeRun(status), steps: [] } });

it.effect("cancel sends --reason, and steers nothing when the run cannot take it", () =>
  Effect.gen(function* () {
    const cancelled = yield* runCli(
      ["cancel", "run-1", "--reason", "superseded"],
      serving("running"),
    );
    assert.deepStrictEqual(cancelled.calls.at(-1), {
      action: "cancel",
      runId: "run-1",
      reason: "superseded",
    });

    for (const [command, status, said] of [
      ["cancel", "completed", "Run run-1 is completed; nothing to cancel."],
      ["resume", "waiting", "Run run-1 is waiting; nothing to resume."],
      ["resume", "cancelled", "Run run-1 is cancelled; nothing to resume."],
    ] as const) {
      const { error, calls, errors } = yield* runCli([command, "run-1"], serving(status));
      assert.isUndefined(error, command);
      assert.deepStrictEqual(
        calls.map((input) => input.action),
        ["read"],
      );
      assert.include(errors, said);
    }
  }),
);

it.effect("list pages with --limit and --before, and says on stderr when more runs follow", () =>
  Effect.gen(function* () {
    const page =
      (more: boolean): McpBridge.McpToolSession["call"] =>
      () =>
        Effect.succeed({ structuredContent: { runs: [makeRun("completed")], more } });
    // Stderr is kept across calls in a test, so the quiet last page goes first.
    const last = yield* runCli(["list", "--limit", "1", "--before", "run-0"], page(false));
    assert.isUndefined(last.error);
    assert.deepStrictEqual(last.calls, [{ action: "list", limit: 1, before: "run-0" }]);
    assert.deepStrictEqual(last.errors, []);

    const first = yield* runCli(["list", "--limit", "1"], page(true));
    assert.deepStrictEqual(first.calls, [{ action: "list", limit: 1 }]);
    assert.include(first.errors, "More runs follow: pass --before run-1 for the next page.");
  }),
);

it.effect("list leaves out runs a workflow skipped, unless asked for them or invoked", () =>
  Effect.gen(function* () {
    const skipped = { ...makeRun("skipped"), runId: "run-s" };
    const invoked = { ...makeRun("skipped"), runId: "run-i", parentRunId: "run-p" };
    const call: McpBridge.McpToolSession["call"] = () =>
      Effect.succeed({ structuredContent: { runs: [skipped, invoked, makeRun("completed")] } });
    const plain = yield* runCli(["list", "--json"], call);
    assert.deepStrictEqual(
      JSON.parse(plain.logs.at(-1) as string).map((run: WorkflowRun) => run.runId),
      ["run-i", "run-1"],
    );
    const every = yield* runCli(["list", "--status", "skipped", "--json"], call);
    assert.lengthOf(JSON.parse(every.logs.at(-1) as string), 3);
    assert.deepInclude(every.calls[0], { action: "list", status: "skipped" });
  }),
);

it.effect("signal names its answer after the calling thread, or says it is the CLI", () =>
  Effect.gen(function* () {
    const delivered = { structuredContent: { delivery: "delivered" } };
    const withThread =
      (title: string | "unreadable"): McpBridge.McpToolSession["call"] =>
      (tool) =>
        tool === "houston_thread_read"
          ? title === "unreadable"
            ? Effect.succeed({
                isError: true,
                content: [{ type: "text", text: "Thread thread-1 was not found." }],
              })
            : Effect.succeed({ structuredContent: { thread: { title: `  ${title}  ` } } })
          : Effect.succeed(delivered);
    const signal = ["signal", '{"choice":"Merge"}', "--run", "run-1", "--wait", "merge"];

    // An agent answering from its thread: the answer is named after the thread's title.
    sessionLabels.length = 0;
    const named = yield* runCli(signal, withThread("Fix login"), {
      HOUSTON_THREAD_ID: "thread-1",
    });
    assert.isUndefined(named.error);
    assert.deepStrictEqual(named.tools, ["houston_thread_read", "houston_workflow_run"]);
    assert.deepStrictEqual(named.calls.at(-1), {
      action: "signal",
      value: { choice: "Merge" },
      runId: "run-1",
      wait: "merge",
    });
    assert.strictEqual(sessionLabels.at(-1), "Fix login");
    assert.include(named.logs, "Delivered.");

    // A thread that cannot be read, a blank title, and no thread at all fall back to the CLI.
    for (const [env, call] of [
      [{ HOUSTON_THREAD_ID: "thread-1" }, withThread("unreadable")],
      [{ HOUSTON_THREAD_ID: "thread-1" }, withThread("   ")],
      [{ HOUSTON_THREAD_ID: "  " }, withThread("Never read")],
      [{}, withThread("Never read")],
    ] as const) {
      sessionLabels.length = 0;
      const fallback = yield* runCli(signal, call, env);
      assert.isUndefined(fallback.error);
      assert.strictEqual(sessionLabels.at(-1), "houston workflow signal", JSON.stringify(env));
    }
    // Without a thread id the thread is not looked up at all.
    const none = yield* runCli(signal, withThread("Never read"), {});
    assert.deepStrictEqual(none.tools, ["houston_workflow_run"]);
  }),
);

it.effect("signal needs a complete address, one way, and a value that is JSON", () =>
  Effect.gen(function* () {
    for (const [args, said] of [
      [["signal", "{}", "--run", "run-1"], "Address a signal with --run and --wait"],
      [["signal", "{}", "--run", "run-1", "--wait", "w", "--channel", "c"], "not both"],
      [["signal", "not json", "--run", "run-1", "--wait", "w"], "The value is not valid JSON."],
    ] as const) {
      const { error, calls, errors } = yield* runCli(args);
      assert.isDefined(error, args.join(" "));
      assert.lengthOf(calls, 0);
      assert.include(errors.join("\n"), said);
    }
  }),
);

/** Makes stdin look like a person's terminal, or like a pipe, until the returned handle is disposed. */
const atTerminal = (interactive: boolean) => {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: interactive, configurable: true });
  return {
    [Symbol.dispose]: () => {
      if (original === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
      else Object.defineProperty(process.stdin, "isTTY", original);
    },
  };
};

it.effect("hooks --reveal refuses an agent's thread and a session without a terminal", () =>
  Effect.gen(function* () {
    const hookId = "workflow-hook:review.inbound";
    const withheld = `/api/hooks/${encodeURIComponent(hookId)}/withheld`;
    const call: McpBridge.McpToolSession["call"] = () =>
      Effect.succeed({
        structuredContent: { hooks: [{ workflow: "review", name: "inbound", path: withheld }] },
      });
    const stored = (baseDir: string) =>
      Effect.gen(function* () {
        const config = yield* resolveCliAuthConfig(
          { baseDir: Option.some(baseDir) },
          Option.none(),
        ).pipe(Effect.orDie);
        yield* Effect.gen(function* () {
          const secrets = yield* HoustonSecrets.HoustonSecrets;
          yield* secrets.set(
            yield* HookTokens.entryName(hookId),
            Redacted.make("the-secret-token"),
          );
        }).pipe(
          Effect.provide(
            HoustonSecrets.layerWithoutImport.pipe(
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(ServerConfig.layer(config)),
            ),
          ),
        );
      }).pipe(Effect.orDie);

    {
      using _terminal = atTerminal(true);
      const inThread = yield* runCli(
        ["hooks", "--reveal"],
        call,
        { HOUSTON_THREAD_ID: "thread-1" },
        stored,
      );
      assert.isDefined(inThread.error);
      assert.lengthOf(inThread.logs, 0);
      assert.include(inThread.errors.join("\n"), "HOUSTON_THREAD_ID=thread-1");
      assert.notInclude(inThread.errors.join("\n"), "the-secret-token");
    }
    {
      using _pipe = atTerminal(false);
      const piped = yield* runCli(["hooks", "--reveal", "--json"], call, {}, stored);
      assert.isDefined(piped.error);
      assert.lengthOf(piped.logs, 0);
      assert.include(piped.errors.join("\n"), "interactive terminal");
      assert.notInclude(piped.errors.join("\n"), "the-secret-token");
    }
  }),
);

it.effect("hooks withholds each secret token, and --reveal reads it from the secret store", () =>
  Effect.gen(function* () {
    const hookId = "workflow-hook:review.inbound";
    const withheld = `/api/hooks/${encodeURIComponent(hookId)}/withheld`;
    const call: McpBridge.McpToolSession["call"] = () =>
      Effect.succeed({
        structuredContent: { hooks: [{ workflow: "review", name: "inbound", path: withheld }] },
      });
    const plain = yield* runCli(["hooks"], call);
    assert.isUndefined(plain.error);
    assert.deepStrictEqual(plain.logs, [`review  inbound  ${withheld}`]);

    // The token lives in this machine's secret store, in the base directory the command is given.
    const stored = (baseDir: string) =>
      Effect.gen(function* () {
        const config = yield* resolveCliAuthConfig(
          { baseDir: Option.some(baseDir) },
          Option.none(),
        ).pipe(Effect.orDie);
        yield* Effect.gen(function* () {
          const secrets = yield* HoustonSecrets.HoustonSecrets;
          yield* secrets.set(
            yield* HookTokens.entryName(hookId),
            Redacted.make("the-secret-token"),
          );
        }).pipe(
          Effect.provide(
            HoustonSecrets.layerWithoutImport.pipe(
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(ServerConfig.layer(config)),
            ),
          ),
        );
      }).pipe(Effect.orDie);
    using _terminal = atTerminal(true);
    const revealed = yield* runCli(["hooks", "--reveal"], call, {}, stored);
    assert.isUndefined(revealed.error);
    assert.deepStrictEqual(revealed.logs, [
      `review  inbound  /api/hooks/${encodeURIComponent(hookId)}/the-secret-token`,
    ]);

    // A hook with no kept token prints the withheld path as it is, never a made-up token.
    const missing = yield* runCli(["hooks", "--reveal", "--json"], call);
    assert.deepStrictEqual(JSON.parse(missing.logs.at(-1) as string), [
      { workflow: "review", name: "inbound", path: withheld },
    ]);
  }),
);

it.effect("approve asks for a file's approval, prints the code, and says nothing is approved", () =>
  Effect.gen(function* () {
    const request = {
      approvalRequest: {
        request: {
          name: "release.ts",
          hash: "abc123",
          code: "K7QM-3WXD",
          requestedAt: "2026-11-20T00:00:00.000Z",
          expiresAt: "2026-11-20T00:10:00.000Z",
        },
        files: ["release.ts"],
        runtimeModes: ["full-access"],
        permissions: ["threads:send", "starts:cleanup", "starts:computed"],
        warnings: ["release.ts: hidden \\u{202E}"],
      },
    };
    const asked = yield* runCli(["approve", "release.ts", "--hash", "abc123"], () =>
      Effect.succeed({ structuredContent: request }),
    );
    assert.isUndefined(asked.error);
    assert.deepStrictEqual(asked.calls, [
      { action: "request_approval", file: "release.ts", hash: "abc123" },
    ]);
    const printed = asked.logs.join("\n");
    assert.include(printed, "Nothing is approved yet.");
    assert.include(printed, "Confirm in Houston with code K7QM-3WXD");
    assert.include(printed, "full-access");
    assert.include(printed, "It declares permissions: threads:send");
    assert.include(printed, "It may start workflows: cleanup, computed");
    assert.include(printed, "own approved permissions");
    assert.include(printed, "WARNING:");

    // Without the hash of what was read, nothing is asked for.
    const unhashed = yield* runCli(["approve", "release.ts"]);
    assert.isDefined(unhashed.error);
    assert.lengthOf(unhashed.calls, 0);
    assert.include(
      unhashed.errors.join("\n"),
      "Pass --hash with the hash of the file you reviewed",
    );

    // What the server sends cannot act on the terminal: escapes come out written.
    const hostile = yield* runCli(["approvals"], () =>
      Effect.succeed({
        structuredContent: {
          approvals: {
            directory: "/w",
            files: [
              {
                name: "evil\u001b[2J.ts",
                state: "pending",
                hash: "h1",
                files: ["evil.ts"],
                approvedHash: null,
                approvedAt: null,
                runtimeModes: [],
                pendingRequest: null,
              },
            ],
          },
        },
      }),
    );
    assert.notMatch(hostile.logs.join("\n"), /\u001b/);
    assert.include(hostile.logs.join("\n"), "\\u{001B}");
  }),
);

it.effect("revoke says whether the file had an approval", () =>
  Effect.gen(function* () {
    for (const [changed, said] of [
      [true, "Revoked release.ts."],
      [false, "release.ts had no approval."],
    ] as const) {
      const { logs, calls } = yield* runCli(["revoke", "release.ts"], () =>
        Effect.succeed({ structuredContent: { approvalRevoked: { changed, problems: [] } } }),
      );
      assert.deepStrictEqual(calls, [{ action: "revoke_approval", file: "release.ts" }]);
      assert.deepStrictEqual(logs, [said]);
    }
  }),
);
