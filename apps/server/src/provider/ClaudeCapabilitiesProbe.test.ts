// @effect-diagnostics nodeBuiltinImport:off - cleanup uses Node's retrying rm, which the FileSystem service does not expose.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, type ServerProvider } from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { vi } from "vite-plus/test";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { spawnClaudeProcessGroup } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  buildClaudeCapabilitiesProbeQueryOptions,
  checkClaudeProviderStatus,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
} from "./ClaudeProvider.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

// An executable `sh` script standing in for the Claude CLI.
const stubCli = Effect.fnUntraced(function* (body: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped();
  const cli = path.join(directory, "claude");
  yield* fileSystem.writeFileString(cli, `#!/bin/sh\n${body}\n`);
  yield* fileSystem.chmod(cli, 0o755);
  return { directory, cli };
});

const groupAlive = (leader: number) => {
  try {
    process.kill(-leader, 0);
    return true;
  } catch {
    return false;
  }
};

it("drops strict MCP mode, and only that, next to an administrator's managed-mcp.json", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController: new AbortController(),
    environment: { HOME: "/home/user" },
    cwd: undefined,
    managedMcpConfig: true,
    platform: "linux",
  });

  // Claude exits before initializing when handed --strict-mcp-config here.
  assert.equal(options.strictMcpConfig, undefined);
  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

it.effect("reports a deleted worktree's scan as finished, not pending", () =>
  Effect.gen(function* () {
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({}),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      "/nonexistent/houston-deleted-worktree",
      { HOME: "/nonexistent/houston-home" },
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps the probe subprocess alive while gateway model discovery can finish", () =>
  Effect.gen(function* () {
    let abortSignal: AbortSignal | undefined;
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
      abortSignal = options?.abortController?.signal;
      return {
        initializationResult: async () => ({
          account: { email: "dev@example.com", subscriptionType: "pro", tokenSource: "oauth" },
          commands: [{ name: "review", description: "Review changes", argumentHint: "[path]" }],
          models: [{ value: "gateway/claude-relay", displayName: "Relay", description: "" }],
        }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
          new Promise((_, reject) => reject(new Error("usage unavailable"))),
      } as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped();
    // Claude Code also reads these from settings.json, which is where gateway users set them.
    yield* fileSystem.writeFileString(
      `${configDir}/settings.json`,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: "https://gateway.example",
          CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
        },
      }),
    );
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: configDir },
    );
    assert.deepEqual(
      capabilities.models?.map((model) => model.value),
      ["gateway/claude-relay"],
    );
    assert.equal(abortSignal?.aborted, false);
    yield* TestClock.adjust("3 seconds");
    assert.equal(abortSignal?.aborted, true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps the aliases the SDK reports for a command", () =>
  Effect.gen(function* () {
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: async () => ({
            account: { email: "dev@example.com", subscriptionType: "pro", tokenSource: "oauth" },
            commands: [
              {
                name: "usage",
                description: "Show usage",
                argumentHint: "",
                aliases: ["cost", " stats ", ""],
              },
              { name: "review", description: "Review changes", argumentHint: "[path]" },
            ],
            models: [{ value: "claude-sonnet-4-5", displayName: "Sonnet", description: "" }],
          }),
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
            new Promise((_, reject) => reject(new Error("usage unavailable"))),
        }) as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped();
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: configDir },
    );
    const byName = new Map(capabilities.slashCommands.map((command) => [command.name, command]));
    assert.deepEqual(byName.get("usage")?.aliases, ["cost", "stats"]);
    assert.equal(byName.get("review")?.aliases, undefined);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps slash commands whose argument hint Claude Code sends as an array", () =>
  Effect.gen(function* () {
    // Claude Code 2.1.80 sends a plugin's unquoted `argument-hint: [setup|restore|status]` this way.
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: () =>
            Promise.resolve({
              commands: [
                { name: "review", description: "Review code", argumentHint: "" },
                {
                  name: "mem:backup-setup",
                  description: "Backup",
                  argumentHint: ["setup|restore|status"],
                },
              ],
            }),
          close: () => undefined,
        }) as unknown as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      workspace,
      { PATH: process.env.PATH, HOME: workspace },
    );
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "review", "mem:backup-setup"],
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Without a launcher of its own the SDK spawns the CLI itself, and the server's main thread
// waits until that large binary has exec'd.
it.effect.each(["linux", "darwin", "win32"] as const)(
  "starts the probed CLI as Claude sessions do, on %s",
  (platform) =>
    Effect.gen(function* () {
      let launch: unknown = "query not called";
      const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
        launch = options && "spawnClaudeCodeProcess" in options && options.spawnClaudeCodeProcess;
        return {
          initializationResult: async () => ({ commands: [] }),
        } as unknown as ReturnType<typeof ClaudeSdk.query>;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
      yield* probeClaudeCapabilities(
        yield* decodeClaudeSettings({ binaryPath: "claude" }),
        { PATH: process.env.PATH, HOME: "/nonexistent/houston-home" },
        undefined,
        false,
      ).pipe(Effect.provideService(HostProcess.Platform, platform));
      // Windows keeps the SDK's own spawn.
      assert.strictEqual(launch, platform === "win32" ? false : spawnClaudeProcessGroup);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live.skipIf(windowsHost)("ends the CLI and what it started when a probe is abandoned", () =>
  Effect.gen(function* () {
    // Never answers, and outlives a closed stdin: only a signal ends it. It and its child hold
    // the pipe open, so the pipe ends once both are gone.
    const { directory, cli } = yield* stubCli(
      'exec 9>"$(dirname "$0")/alive"\nsleep 600 &\necho "$$ $!" >&9\nexec sleep 600',
    );
    NodeChildProcess.execFileSync("mkfifo", [`${directory}/alive`]);
    const probe = yield* Effect.forkChild(
      probeClaudeCapabilities(
        yield* decodeClaudeSettings({ binaryPath: cli }),
        { PATH: process.env.PATH, HOME: directory },
        directory,
        false,
      ),
    );
    const alive = NodeFS.createReadStream(`${directory}/alive`, "utf8");
    const started = new Promise<string>((resolve) =>
      alive.once("data", (pids) => resolve(`${pids}`)),
    );
    const ended = new Promise<void>((resolve) => alive.once("end", resolve));
    const pids = (yield* Effect.promise(() => started)).trim().split(" ").map(Number);
    let stopped = false;
    // A failed run must not leave the stub behind.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (stopped) return;
        for (const pid of pids) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
      }),
    );
    // The launcher exec'd into the CLI, so the SDK signals the CLI itself.
    assert.isTrue(groupAlive(pids[0]!));
    yield* Fiber.interrupt(probe);
    yield* Effect.promise(() => ended);
    stopped = true;
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live.skipIf(windowsHost)(
  "reports a CLI it cannot launch as a failed account check, not a timeout",
  () =>
    Effect.gen(function* () {
      const working = yield* stubCli('echo "2.1.0 (Claude Code)"');
      const fileSystem = yield* FileSystem.FileSystem;
      const notExecutable = `${working.directory}/not-executable`;
      yield* fileSystem.writeFileString(notExecutable, "#!/bin/sh\n");
      const environment = { PATH: process.env.PATH, HOME: working.directory };
      for (const [binaryPath, cwd] of [
        [`${working.directory}/missing`, working.directory],
        [notExecutable, working.directory],
        [working.cli, `${working.directory}/missing-folder`],
      ] as const) {
        const probe = probeClaudeCapabilities(
          yield* decodeClaudeSettings({ binaryPath }),
          environment,
          cwd,
          false,
        );
        const result = yield* Effect.result(probe);
        assert.isTrue(Result.isFailure(result));
        assert.isFalse(Result.isFailure(result) && Cause.isTimeoutError(result.failure));
        const status = yield* checkClaudeProviderStatus(
          yield* decodeClaudeSettings({ binaryPath: working.cli }),
          () => probe.pipe(Effect.provide(NodeServices.layer)),
          environment,
        );
        assert.strictEqual(status.status, "warning");
        assert.strictEqual(
          status.message,
          "Claude Agent CLI failed while checking account status.",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
