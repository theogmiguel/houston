// @effect-diagnostics nodeBuiltinImport:off - verifies the generated remote Node script by running node.
import * as NodeChildProcess from "node:child_process";

import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@houston-app/shared/Net";
import { satisfiesSemverRange } from "@houston-app/shared/semver";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as SshAuth from "./auth.ts";
import { SshCommandError, SshPasswordPromptError } from "./errors.ts";
import * as SshTunnel from "./tunnel.ts";

const makeSuccessfulProcess = (stdout: string) => {
  const stdoutStream = Stream.make(new TextEncoder().encode(stdout));
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: stdoutStream,
    stderr: Stream.empty,
    all: stdoutStream,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
      _tag: "Exited" as const,
      code,
    })),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

const makeRunningProcess = (onKill: () => void) => {
  let finish: ((exitCode: ChildProcessSpawner.ExitCode) => void) | null = null;
  const exitCode = Effect.callback<ChildProcessSpawner.ExitCode>((resume) => {
    finish = (exitCode) => resume(Effect.succeed(exitCode));
    return Effect.sync(() => {
      finish = null;
    });
  });
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(123),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
    isRunning: Effect.succeed(true),
    kill: () =>
      Effect.sync(() => {
        onKill();
        finish?.(ChildProcessSpawner.ExitCode(143));
      }),
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
};

/** A running process the test can end from outside, as when the ssh connection drops. */
const makeExitableProcess = () => {
  let finish: ((exitCode: ChildProcessSpawner.ExitCode) => void) | null = null;
  let exited: ChildProcessSpawner.ExitCode | null = null;
  const exitCode = Effect.callback<ChildProcessSpawner.ExitCode>((resume) => {
    // Like a real process, an exit that already happened is still delivered to a late watcher.
    if (exited !== null) {
      resume(Effect.succeed(exited));
      return Effect.void;
    }
    finish = (exitCode) => resume(Effect.succeed(exitCode));
    return Effect.sync(() => {
      finish = null;
    });
  });
  const handle = ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(124),
    stdout: Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
    isRunning: Effect.succeed(true),
    kill: () => Effect.sync(() => finish?.(ChildProcessSpawner.ExitCode(143))),
    stdin: Sink.drain,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  });
  return {
    handle,
    exit: (code: number) => {
      exited = ChildProcessSpawner.ExitCode(code);
      finish?.(exited);
    },
  };
};

const testHttpClient = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 200 }))),
);

const hangingHttpClient = HttpClient.make(() => Effect.never);

const testNetService = NetService.NetService.of({
  canListenOnHost: () => Effect.succeed(true),
  isPortAvailableOnLoopback: () => Effect.succeed(true),
  hasListenerOnHost: () => Effect.succeed(false),
  reserveLoopbackPort: () => Effect.succeed(41_773),
  findAvailablePort: (preferred) => Effect.succeed(preferred),
});

function commandArgs(command: ChildProcess.Command): ReadonlyArray<string> {
  return command._tag === "StandardCommand" ? command.args.map(String) : [];
}

const ARCHIVE = { archiveVersion: "1.2.3-preview.20260911.4" } as const;

describe("ssh tunnel scripts", () => {
  it("rejects archive versions that are not a single exact version segment", () => {
    for (const archiveVersion of [
      "../other",
      "1.2.3/evil",
      "1.2.3\\evil",
      "1.2.3-preview.1 x",
      "1.2.3-preview.1\nrm -rf /",
      "v1.2.3",
    ]) {
      assert.throws(
        () => SshTunnel.buildRemoteHoustonRunnerScript({ archiveVersion }),
        SshTunnel.SshInvalidArchiveVersionError,
        undefined,
        archiveVersion,
      );
    }
    assert.include(
      SshTunnel.buildRemoteHoustonRunnerScript(ARCHIVE),
      "HOUSTON_ARCHIVE_VERSION='1.2.3-preview.20260911.4'",
    );
  });

  it.effect("accepts launch JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawnedCommands: Array<ReadonlyArray<string>> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        spawnedCommands.push(commandArgs(command));
        return makeSuccessfulProcess('loaded nvm default\n{"remotePort":3774}\n');
      }),
    );
    const layerSpawner = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const layerProcess = Layer.merge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      layerSpawner,
    );

    return Effect.gen(function* () {
      const result = yield* SshTunnel.launchOrReuseRemoteServer(target, undefined, ARCHIVE);
      assert.equal(result.remotePort, 3774);
      assert.deepEqual(spawnedCommands[0]?.slice(-5, -1), ["sh", "-l", "-s", "--"]);
    }).pipe(Effect.provide(layerProcess));
  });

  it.effect("accepts pretty-printed pairing JSON after remote shell startup noise", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.com",
      username: "julius",
      port: 2222,
    } as const;
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(
        makeSuccessfulProcess(`loaded nvm default
{
  "id": "88941235-6ed5-4184-a2ff-5339e2075958",
  "credential": "LCL4R2TPHDKQ",
  "scopes": ["orchestration:read"],
  "expiresAt": "2026-04-29T01:01:20.994Z"
}

`),
      ),
    );
    const layerSpawner = Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const layerProcess = Layer.merge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      layerSpawner,
    );
    return Effect.gen(function* () {
      const result = yield* SshTunnel.issueRemotePairingToken(target, undefined, ARCHIVE);
      assert.equal(result.credential, "LCL4R2TPHDKQ");
    }).pipe(Effect.provide(layerProcess));
  });

  it.effect("retains a bounded diagnostic tail when the tunnel exits before readiness", () =>
    Effect.gen(function* () {
      const diagnostic = "Connection refused: café";
      const output = new TextEncoder().encode(
        "old diagnostics\n" + "x".repeat(32_768) + "\n" + diagnostic,
      );
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.succeed(
          commandArgs(command).includes("-N")
            ? {
                ...makeSuccessfulProcess(""),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
                stderr: Stream.make(output.subarray(0, output.length - 1), output.subarray(-1)),
              }
            : makeSuccessfulProcess('{"remotePort":3773}\n'),
        ),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const result = yield* Effect.result(
          manager.ensureEnvironment({
            alias: "devbox",
            hostname: "devbox",
            username: null,
            port: null,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.instanceOf(result.failure, SshCommandError);
          if (result.failure instanceof SshCommandError) {
            assert.equal(result.failure.exitCode, 1);
            assert.equal(result.failure.stderr.length, 16_384);
            assert.isTrue(result.failure.stderr.endsWith(diagnostic));
            assert.equal(result.failure.message, result.failure.stderr.trim());
          }
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect("reports the real exit when reading tunnel diagnostics fails", () =>
    Effect.gen(function* () {
      const diagnostic = "Permission denied (publickey)";
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.succeed(
          commandArgs(command).includes("-N")
            ? {
                ...makeSuccessfulProcess(""),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
                stderr: Stream.make(new TextEncoder().encode(diagnostic)).pipe(
                  Stream.concat(
                    Stream.fail(
                      PlatformError.systemError({
                        _tag: "Unknown",
                        module: "Stream",
                        method: "read",
                        description: "stderr read failed",
                      }),
                    ),
                  ),
                ),
              }
            : makeSuccessfulProcess('{"remotePort":3773}\n'),
        ),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const result = yield* Effect.result(
          manager.ensureEnvironment({
            alias: "devbox",
            hostname: "devbox",
            username: null,
            port: null,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.instanceOf(result.failure, SshCommandError);
          if (result.failure instanceof SshCommandError) {
            assert.equal(result.failure.exitCode, 255);
            assert.equal(result.failure.stderr, diagnostic);
          }
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each([
    {
      name: "does not ask for a password when the agent cannot sign an accepted key",
      stderr:
        'sign_and_send_pubkey: signing failed for ED25519 "/home/julius/.ssh/id_ed25519" from agent: communication with agent failed\r\n' +
        "julius@devbox: Permission denied (publickey,password).\r\n",
      expectedPromptAttempts: [],
    },
    {
      name: "asks for a password when signing failure has no agent provenance",
      stderr:
        'sign_and_send_pubkey: signing failed for ED25519-CERT "key-cert.pub": agent refused operation\n' +
        "julius@devbox: Permission denied (publickey,password).\n",
      expectedPromptAttempts: [1],
    },
    {
      name: "asks for a password when the server rejects every key",
      stderr: "julius@devbox: Permission denied (publickey,password).\r\n",
      expectedPromptAttempts: [1],
    },
  ])("$name", ({ stderr, expectedPromptAttempts }) =>
    Effect.gen(function* () {
      const promptAttempts: Array<number> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.succeed(
          commandArgs(command).includes("-G")
            ? makeSuccessfulProcess("")
            : {
                ...makeSuccessfulProcess(""),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
                stderr: Stream.make(new TextEncoder().encode(stderr)),
              },
        ),
      );
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, testHttpClient),
        Layer.succeed(NetService.NetService, testNetService),
        Layer.succeed(
          SshAuth.SshPasswordPrompt,
          SshAuth.SshPasswordPrompt.of({
            isAvailable: true,
            request: (request) =>
              Effect.sync(() => {
                promptAttempts.push(request.attempt);
                return null;
              }),
          }),
        ),
        SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const result = yield* Effect.result(
          manager.ensureEnvironment({
            alias: "devbox",
            hostname: "devbox",
            username: null,
            port: null,
          }),
        );
        assert.isTrue(Result.isFailure(result));
        assert.deepEqual(promptAttempts, expectedPromptAttempts);
        if (Result.isFailure(result)) {
          if (expectedPromptAttempts.length === 0) {
            assert.instanceOf(result.failure, SshCommandError);
            if (result.failure instanceof SshCommandError) {
              assert.equal(result.failure.stderr, stderr);
            }
          } else {
            assert.instanceOf(result.failure, SshPasswordPromptError);
          }
        }
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.effect.each(["local tunnel", "remote server"] as const)(
    "waits for %s shutdown before reconnecting the same target",
    (stalledStep) =>
      Effect.gen(function* () {
        const shutdownStarted = yield* Deferred.make<void>();
        const finishShutdown = yield* Deferred.make<void>();
        const reconnectsStarted = yield* Deferred.make<void>();
        const pauseShutdown = Deferred.succeed(shutdownStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishShutdown)),
        );
        let resolutions = 0;
        let launches = 0;
        let tunnels = 0;
        let stops = 0;
        let remoteRunning = false;
        const target = { alias: "devbox", hostname: "devbox", username: null, port: null };
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            const args = commandArgs(command);
            const isTarget = args.includes(target.alias);
            if (args.includes("-G")) {
              if (isTarget && ++resolutions === 4) {
                yield* Deferred.succeed(reconnectsStarted, undefined);
              }
              return makeSuccessfulProcess("");
            }
            if (args.includes("-N")) {
              const tunnel = makeRunningProcess(() => undefined);
              if (isTarget && ++tunnels === 1 && stalledStep === "local tunnel") {
                return {
                  ...tunnel,
                  kill: (options?: ChildProcess.KillOptions) =>
                    pauseShutdown.pipe(Effect.andThen(tunnel.kill(options))),
                };
              }
              return tunnel;
            }
            if (args.some((arg, index) => arg === "-s" && args[index + 1] === "--")) {
              if (isTarget) {
                launches += 1;
                remoteRunning = true;
              }
              return makeSuccessfulProcess('{"remotePort":3773}\n');
            }
            const stop = makeSuccessfulProcess('{"stopped":true}\n');
            if (!isTarget) return stop;
            const pause = ++stops === 1 && stalledStep === "remote server";
            return {
              ...stop,
              exitCode: (pause ? pauseShutdown : Effect.void).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    remoteRunning = false;
                    return ChildProcessSpawner.ExitCode(0);
                  }),
                ),
              ),
            };
          }),
        );
        const layer = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(HttpClient.HttpClient, testHttpClient),
          Layer.succeed(NetService.NetService, testNetService),
          SshAuth.SshPasswordPrompt.disabledLayer,
          SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner: Effect.succeed(ARCHIVE) }),
        );
        yield* Effect.gen(function* () {
          const manager = yield* SshTunnel.SshEnvironmentManager;
          yield* manager.ensureEnvironment(target);
          const disconnect = yield* Effect.forkChild(manager.disconnectEnvironment(target));
          yield* Deferred.await(shutdownStarted);
          const firstReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          const secondReconnect = yield* Effect.forkChild(manager.ensureEnvironment(target));
          yield* Deferred.await(reconnectsStarted);

          yield* manager.ensureEnvironment({
            alias: "other",
            hostname: "other",
            username: null,
            port: null,
          });
          yield* TestClock.adjust(Duration.zero);
          const launchesBeforeShutdown = launches;
          yield* Deferred.succeed(finishShutdown, undefined);
          yield* Fiber.join(disconnect);
          const first = yield* Fiber.join(firstReconnect);
          const second = yield* Fiber.join(secondReconnect);

          assert.equal(launchesBeforeShutdown, 1);
          assert.equal(launches, 2);
          assert.equal(tunnels, 2);
          assert.isTrue(remoteRunning);
          assert.equal(first.httpBaseUrl, second.httpBaseUrl);
        }).pipe(
          Effect.ensuring(Deferred.succeed(finishShutdown, undefined)),
          Effect.provide(layer),
          Effect.scoped,
        );
      }),
  );
});

// On macOS, Node can bind 127.0.0.1:<port> while another process (such as the
// desktop app with network access on) listens on *:<port>. Linux refuses that
// bind unless both sockets set SO_REUSEPORT, so on Linux the preload adds it to
// the picker's probe and the holder sets it too.

describe("ssh port forwarding", () => {
  it.live("forwards the remote loopback port over its own ssh connection", () =>
    Effect.gen(function* () {
      let killed = false;
      let sshListening = false;
      const commands: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const args = commandArgs(command);
        commands.push(args);
        if (args.includes("-G")) return Effect.succeed(makeSuccessfulProcess(""));
        sshListening = true;
        return Effect.succeed(
          makeRunningProcess(() => {
            killed = true;
          }),
        );
      });
      const net = NetService.NetService.of({
        ...testNetService,
        hasListenerOnHost: () => Effect.sync(() => sshListening),
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(NetService.NetService, net),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer(),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const scope = yield* Scope.make();
        const forward = yield* manager
          .forwardPort({
            target: {
              alias: "devbox",
              hostname: "devbox.example.com",
              username: "julius",
              port: 2222,
            },
            remotePort: 5432,
            localPort: 15_432,
          })
          .pipe(Effect.provideService(Scope.Scope, scope));

        assert.equal(forward.localPort, 15_432);
        const args = commands.at(-1) ?? [];
        assert.equal(args[args.indexOf("-L") + 1], "127.0.0.1:15432:127.0.0.1:5432");
        assert.isTrue(args.includes("ExitOnForwardFailure=yes"));

        yield* Scope.close(scope, Exit.void);
        assert.isTrue(killed);
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.live("refuses a local port another program already listens on without starting ssh", () =>
    Effect.gen(function* () {
      const commands: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        const args = commandArgs(command);
        commands.push(args);
        return Effect.succeed(makeSuccessfulProcess(""));
      });
      const net = NetService.NetService.of({
        ...testNetService,
        hasListenerOnHost: () => Effect.succeed(true),
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(NetService.NetService, net),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer(),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const failure = yield* manager
          .forwardPort({
            target: { alias: "devbox", hostname: "devbox.example.com", username: null, port: null },
            remotePort: 3000,
            localPort: 3000,
          })
          .pipe(Effect.flip);

        assert.isTrue(SshTunnel.isSshLocalForwardBindFailure(failure));
        assert.isFalse(
          commands.some((args) => args.includes("-L")),
          "ssh was started anyway",
        );
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it.live("tells the caller when the ssh connection ends on its own, not when it is stopped", () =>
    Effect.gen(function* () {
      const exitable = makeExitableProcess();
      let sshListening = false;
      const spawner = ChildProcessSpawner.make((command) => {
        const args = commandArgs(command);
        if (args.includes("-G")) return Effect.succeed(makeSuccessfulProcess(""));
        sshListening = true;
        return Effect.succeed(exitable.handle);
      });
      const net = NetService.NetService.of({
        ...testNetService,
        hasListenerOnHost: () => Effect.sync(() => sshListening),
      });
      const layer = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(HttpClient.HttpClient, hangingHttpClient),
        Layer.succeed(NetService.NetService, net),
        SshAuth.SshPasswordPrompt.disabledLayer,
        SshTunnel.SshEnvironmentManager.layer(),
      );
      yield* Effect.gen(function* () {
        const manager = yield* SshTunnel.SshEnvironmentManager;
        const closed: string[] = [];
        const firstClosed = yield* Deferred.make<void>();
        const scope = yield* Scope.make();
        yield* manager
          .forwardPort({
            target: { alias: "devbox", hostname: "devbox.example.com", username: null, port: null },
            remotePort: 5432,
            localPort: 15_432,
            onClosed: (error) =>
              Effect.sync(() => void closed.push(error.message)).pipe(
                Effect.andThen(Deferred.succeed(firstClosed, undefined)),
              ),
          })
          .pipe(Effect.provideService(Scope.Scope, scope));

        exitable.exit(255);
        yield* Deferred.await(firstClosed);
        assert.lengthOf(closed, 1, "the dropped connection was not reported");

        yield* Scope.close(scope, Exit.void);
        for (let tick = 0; tick < 20; tick += 1) yield* Effect.yieldNow;
        assert.lengthOf(closed, 1, "stopping the forward was reported as a drop");
      }).pipe(Effect.provide(layer), Effect.scoped);
    }),
  );

  it("builds a self-contained remote Node engine check script that validates versions in node", () => {
    const envScript = SshTunnel.buildRemoteNodeEnvScript({ nodeEngineRange: ">=20.19" });
    const match = envScript.match(
      /node - "\$HOUSTON_NODE_ENGINE_RANGE" <<'NODE'\r?\n([\s\S]*?)\r?\nNODE/,
    );
    assert.isNotNull(match);
    const checkScript = match![1]!;
    const runWithVersion = (version: string, range: string) =>
      NodeChildProcess.spawnSync(process.execPath, ["-", range], {
        input: `Object.defineProperty(process.versions, "node", { value: ${JSON.stringify(version)}, configurable: true });\n${checkScript}`,
        encoding: "utf8",
      });

    const passing = runWithVersion("v20.19.0", ">=20.19");
    assert.strictEqual(passing.status, 0);
    assert.strictEqual(passing.stderr, "");

    const failing = runWithVersion("v18.0.0", ">=20.19");
    assert.strictEqual(failing.status, 1);
    assert.strictEqual(
      failing.stderr,
      "Remote node v18.0.0 does not satisfy required range >=20.19.\n",
    );
  });

  it("matches satisfiesSemverRange across the range matrix in the embedded remote Node check script", () => {
    const envScript = SshTunnel.buildRemoteNodeEnvScript({ nodeEngineRange: ">=20.19" });
    const match = envScript.match(
      /node - "\$HOUSTON_NODE_ENGINE_RANGE" <<'NODE'\r?\n([\s\S]*?)\r?\nNODE/,
    );
    assert.isNotNull(match);
    const checkScript = match![1]!;

    const versions = [
      "0.0.3",
      "0.0.4",
      "0.2.3",
      "0.2.9",
      "0.3.0",
      "18.0.0",
      "v18.0.0",
      "20",
      "20.19",
      "20.19.0",
      "v20.19.0",
      "20.19.0-rc.1",
      "v22.15.9",
      "22.16.0",
      "23.10.9",
      "23.11.1",
      "24.9.9",
      "24.10.0",
      "v24.10.0-nightly.1",
      "24.22.0",
      "26.12.1",
      "20.19.0+build.1",
      "invalid",
      "v",
      "",
    ];
    const ranges = [
      ">=20.19",
      ">=24.10.0",
      ">20.19.0",
      ">24.9.9",
      "<=20.19.0",
      "<=22.16",
      "<20.19.0",
      "<24.10",
      "^22.16",
      "^0.2.3",
      "^0.0.3",
      "~20.19",
      "~20.19.0",
      "^22.16 || ^23.11 || >=24.10",
      ">=18 <19 || >=24.10",
      ">=20 <23",
      ">=24.0 <24.10",
      ">20.18.0 <=20.19.0",
      "20.19.0",
      "=20.19.0",
      "v20.19.0",
      "",
      "   ",
      "||",
      "not-a-range",
      ">=abc",
    ];
    const cases = versions.flatMap((version) => ranges.map((range) => ({ version, range })));

    const runner = `
      const fs = require("node:fs");
      const vm = require("node:vm");
      const { script, cases } = JSON.parse(fs.readFileSync(0, "utf8"));
      const compiled = new vm.Script(script);
      const exitSentinel = Symbol("exit");
      const results = cases.map(({ version, range }) => {
        let exitCode = 0;
        let stderr = "";
        const fakeProcess = {
          argv: ["node", "-", range],
          versions: { node: version },
          version,
          stderr: {
            write(chunk) {
              stderr += String(chunk);
              return true;
            },
          },
          exit(code) {
            exitCode = code ?? 0;
            throw exitSentinel;
          },
        };
        try {
          compiled.runInNewContext({ process: fakeProcess });
        } catch (error) {
          if (error !== exitSentinel) throw error;
        }
        return { exitCode, stderr };
      });
      process.stdout.write(JSON.stringify(results));
    `;
    const run = NodeChildProcess.spawnSync(process.execPath, ["-e", runner], {
      input: JSON.stringify({ script: checkScript, cases }),
      encoding: "utf8",
    });
    assert.strictEqual(run.status, 0, run.stderr);
    const results = JSON.parse(run.stdout) as ReadonlyArray<{
      readonly exitCode: number;
      readonly stderr: string;
    }>;
    assert.strictEqual(results.length, cases.length);

    let passCount = 0;
    let failCount = 0;
    for (let index = 0; index < cases.length; index += 1) {
      const { version, range } = cases[index]!;
      const result = results[index]!;
      const expected = satisfiesSemverRange(version, range);
      if (expected) {
        passCount += 1;
        assert.strictEqual(result.exitCode, 0, `expected pass for ${version} vs ${range}`);
        assert.strictEqual(result.stderr, "", `expected empty stderr for ${version} vs ${range}`);
      } else {
        failCount += 1;
        assert.strictEqual(result.exitCode, 1, `expected fail for ${version} vs ${range}`);
        assert.strictEqual(
          result.stderr,
          `Remote node ${version} does not satisfy required range ${range}.\n`,
          `unexpected stderr for ${version} vs ${range}`,
        );
      }
    }
    assert.isAbove(passCount, 0);
    assert.isAbove(failCount, 0);
  });

  it("recognizes the ssh bind failure that makes another port worth trying", () => {
    assert.isTrue(
      SshTunnel.isSshLocalForwardBindFailure(
        new Error("bind [127.0.0.1]:15432: Address already in use"),
      ),
    );
    assert.isFalse(
      SshTunnel.isSshLocalForwardBindFailure(new Error("Permission denied (publickey).")),
    );
  });
});
