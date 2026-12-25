import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import packageJson from "../../package.json" with { type: "json" };
import {
  resolveHostCliCommand,
  resolveRootCliCommand,
  resolveServerInstallation,
} from "./invocation.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("root CLI commands", (it) => {
  const rootCommand = (input: {
    readonly node: string;
    readonly entry: string;
    readonly path?: string;
    readonly env?: Record<string, string>;
    readonly executable?: boolean;
    readonly args?: ReadonlyArray<string>;
  }) =>
    resolveRootCliCommand("browser setup", input.args).pipe(
      Effect.provideService(HostProcess.ExecutablePath, input.node),
      Effect.provideService(HostProcess.Arguments, [input.node, input.entry]),
      Effect.provideService(HostProcess.IsExecutable, input.executable ?? false),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: input.path ?? "", ...input.env }),
    );

  const pathWithHouston = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bin = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(bin, "houston"), "#!/bin/sh\n", { mode: 0o755 });
    return bin;
  });

  it.effect("keeps a user-installed Node reachable when the command runs under sudo", () =>
    Effect.gen(function* () {
      const npx = "/home/theo/.npm/_npx/abc/node_modules/houston-app/dist/bin.mjs";
      expect(yield* rootCommand({ node: "/usr/bin/node", entry: npx })).toBe(
        "sudo npx houston-app browser setup",
      );
      expect(
        yield* rootCommand({ node: "/home/theo/.nvm/versions/node/v24/bin/node", entry: npx }),
      ).toBe('sudo env "PATH=$PATH" npx houston-app browser setup');
      expect(
        yield* rootCommand({
          node: "/home/theo/.local/node/bin/node",
          entry: "/home/theo/.local/lib/node_modules/houston-app/dist/bin.mjs",
          path: yield* pathWithHouston,
        }),
      ).toBe('sudo env "PATH=$PATH" houston browser setup');
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the arguments, so root runs setup on the same Houston home", () =>
    Effect.gen(function* () {
      const args = ["--base-dir", "/srv/houston home"];
      expect(
        yield* rootCommand({
          node: "/home/theo/.local/node/bin/node",
          entry: "/home/theo/.local/lib/node_modules/houston-app/dist/bin.mjs",
          path: yield* pathWithHouston,
          args,
        }),
      ).toBe(`sudo env "PATH=$PATH" houston browser setup --base-dir '/srv/houston home'`);
      expect(
        yield* rootCommand({
          node: "/opt/houston/houston",
          entry: "/opt/houston/houston",
          executable: true,
          args,
        }),
      ).toBe("sudo /opt/houston/houston browser setup --base-dir '/srv/houston home'");
    }).pipe(Effect.scoped),
  );

  // Fakes Linux PATH parsing: a Windows drive letter splits the PATH at its colon.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "names this install's launcher when houston is not on PATH",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const shim = path.join(home, ".local bin", "houston");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.writeFileString(shim, "#!/bin/sh\n", { mode: 0o755 });
        const desktop = {
          node: "/tmp/.mount_T3abc/houston",
          entry: "/tmp/.mount_T3abc/resources/app.asar/apps/server/dist/bin.mjs",
          env: { HOUSTON_CLI_PATH: shim },
        };

        expect(yield* rootCommand(desktop)).toBe(`sudo '${shim}' browser setup`);

        // An unrelated `houston` on PATH, such as an older npm global, is another install's CLI.
        expect(yield* rootCommand({ ...desktop, path: yield* pathWithHouston })).toBe(
          `sudo '${shim}' browser setup`,
        );

        // The link the app installs onto PATH leads to its own launcher, so plain `houston` is right.
        const linked = yield* fs.makeTempDirectoryScoped();
        yield* fs.symlink(shim, path.join(linked, "houston"));
        expect(yield* rootCommand({ ...desktop, path: linked })).toBe(
          'sudo env "PATH=$PATH" houston browser setup',
        );

        expect(
          yield* rootCommand({
            node: "/opt/houston/houston",
            entry: "/opt/houston/houston",
            executable: true,
          }),
        ).toBe("sudo /opt/houston/houston browser setup");

        expect(
          yield* rootCommand({ ...desktop, env: { HOUSTON_CLI_PATH: path.join(home, "gone") } }),
        ).toBe('sudo env "PATH=$PATH" houston browser setup');
      }).pipe(Effect.scoped),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("host CLI commands", (it) => {
  it.effect("renders a PowerShell command line on Windows", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shim = path.join(home, "houston.cmd");
      yield* fs.writeFileString(shim, "@echo off\r\n");
      const hostCommand = (platform: NodeJS.Platform, env: Record<string, string>) =>
        resolveHostCliCommand("doctor", ["--base-dir", "C:\\Users\\Jane Doe\\.houston"]).pipe(
          Effect.provideService(
            HostProcess.ExecutablePath,
            "C:\\Program Files\\Houston\\houston.exe",
          ),
          Effect.provideService(HostProcess.Arguments, [
            "C:\\Program Files\\Houston\\houston.exe",
            "C:\\Program Files\\Houston\\resources\\app.asar\\apps\\server\\dist\\bin.mjs",
          ]),
          Effect.provideService(HostProcess.IsExecutable, false),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(HostProcess.Environment, { PATH: "", ...env }),
        );
      expect((yield* hostCommand("win32", { HOUSTON_CLI_PATH: shim })).command).toBe(
        `& "${shim}" doctor "--base-dir" "C:\\Users\\Jane Doe\\.houston"`,
      );
      expect((yield* hostCommand("win32", {})).command).toBe(
        'houston doctor "--base-dir" "C:\\Users\\Jane Doe\\.houston"',
      );
      expect(
        (yield* resolveHostCliCommand("doctor", [
          "--base-dir",
          "C:\\Houston\\\u201CArchive\u201D",
        ]).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, { PATH: "" }),
          Effect.provideService(HostProcess.ExecutablePath, "C:\\houston.exe"),
          Effect.provideService(HostProcess.Arguments, ["C:\\houston.exe", "C:\\bin.mjs"]),
          Effect.provideService(HostProcess.IsExecutable, false),
        )).command,
      ).toBe('houston doctor "--base-dir" "C:\\Houston\\\u201C\u201CArchive\u201D\u201D"');
      expect((yield* hostCommand("linux", { HOUSTON_CLI_PATH: shim })).command).toMatch(
        / doctor --base-dir 'C:\\Users\\Jane Doe\\\.houston'$/,
      );
    }).pipe(Effect.scoped),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "manual server installation ownership",
  (it) => {
    it.effect("recognizes runner caches for script packages and the npm launcher", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const executable = path.join(root, ".houston/runtime/versions/1.0.0/houston");
        yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
        yield* fs.writeFileString(executable, "");
        for (const [relative, kind] of [
          ["npm/_npx/hash/node_modules/houston-app/dist/bin.mjs", "npx"],
          ["npm/_npx/hash/node_modules/houston-app/bin/houston.mjs", "npx"],
          ["pnpm/dlx/hash/node_modules/houston-app/dist/bin.mjs", "pnpm-dlx"],
          [".bun/install/cache/houston/dist/bin.mjs", "bunx"],
        ] as const) {
          const entry = path.join(root, relative);
          yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
          yield* fs.writeFileString(entry, "");
          yield* fs.writeFileString(
            path.join(path.dirname(entry), "../package.json"),
            `{"name":"houston-app","version":"${packageJson.version}","bin":{"houston":"./bin/houston.mjs"}}`,
          );
          const launchedBy = entry.endsWith("houston.mjs");
          const installation = yield* resolveServerInstallation.pipe(
            Effect.provideService(HostProcess.Arguments, [launchedBy ? executable : "node", entry]),
            Effect.provideService(HostProcess.ExecutablePath, executable),
            Effect.provideService(HostProcess.IsExecutable, launchedBy),
            Effect.provideService(
              HostProcess.Environment,
              launchedBy ? { HOUSTON_NPM_LAUNCHER_PATH: entry } : {},
            ),
          );
          expect(installation).toEqual({ kind });
        }
      }),
    );

    // npm global ownership is POSIX only; the product reports none on Windows.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "requires the npm prefix's bin to point to the running package",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const prefix = path.join(root, "bunx-tools");
          const packageRoot = path.join(prefix, "lib/node_modules/houston-app");
          const entry = path.join(packageRoot, "dist/bin.mjs");
          const globalBin = path.join(prefix, "bin/houston");
          yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
          yield* fs.makeDirectory(path.dirname(globalBin), { recursive: true });
          yield* fs.writeFileString(entry, "");
          yield* fs.writeFileString(
            path.join(packageRoot, "package.json"),
            '{"name":"houston-app","version":"0.0.45","bin":{"houston":"./dist/bin.mjs"}}',
          );
          const resolve = resolveServerInstallation.pipe(
            Effect.provideService(HostProcess.Arguments, ["node", entry]),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provideService(HostProcess.Platform, "linux"),
          );
          expect(yield* resolve).toBeNull();
          yield* fs.symlink(entry, globalBin);
          expect(yield* resolve).toEqual({ kind: "npm-global", prefix });
          yield* fs.remove(globalBin);
          yield* fs.writeFileString(globalBin, "an unrelated houston command");
          expect(yield* resolve).toBeNull();
          expect(
            yield* resolve.pipe(Effect.provideService(HostProcess.Platform, "win32")),
          ).toBeNull();
        }),
    );

    // npm global ownership is POSIX only; the product reports none on Windows.
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "proves the downloaded executable was started by a global npm launcher",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const prefix = path.join(root, "bunx-tools");
          const packageRoot = path.join(prefix, "lib/node_modules/houston-app");
          const launcher = path.join(packageRoot, "bin/houston.mjs");
          const executable = path.join(root, ".houston/runtime/versions/1.0.0/houston");
          yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
          yield* fs.makeDirectory(path.dirname(executable), { recursive: true });
          yield* fs.makeDirectory(path.join(prefix, "bin"));
          yield* fs.writeFileString(launcher, "");
          yield* fs.writeFileString(executable, "");
          yield* fs.symlink(launcher, path.join(prefix, "bin/houston"));
          const resolve = resolveServerInstallation.pipe(
            Effect.provideService(HostProcess.ExecutablePath, executable),
            Effect.provideService(HostProcess.Arguments, [executable, executable]),
            Effect.provideService(HostProcess.IsExecutable, true),
            Effect.provideService(HostProcess.Platform, "linux"),
            Effect.provideService(HostProcess.Environment, { HOUSTON_NPM_LAUNCHER_PATH: launcher }),
          );
          for (const [version, expected] of [
            ["0.0.1", null],
            [packageJson.version, { kind: "npm-global", prefix }],
          ] as const) {
            yield* fs.writeFileString(
              path.join(packageRoot, "package.json"),
              `{"name":"houston-app","version":"${version}","bin":{"houston":"./bin/houston.mjs"}}`,
            );
            expect(yield* resolve).toEqual(expected);
          }
        }),
    );

    it.effect("leaves local, standalone, missing and unreadable installs unknown", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        for (const relative of [
          "project/node_modules/houston-app/dist/bin.mjs",
          "project/apps/server/dist/bin.mjs",
          ".houston/runtime/0.0.45/houston",
          "missing/dist/bin.mjs",
        ]) {
          const entry = path.join(root, relative);
          if (!relative.startsWith("missing")) {
            yield* fs.makeDirectory(path.dirname(entry), { recursive: true });
            yield* fs.writeFileString(entry, "");
          }
          expect(
            yield* resolveServerInstallation.pipe(
              Effect.provideService(HostProcess.Arguments, ["node", entry]),
              Effect.provideService(HostProcess.IsExecutable, false),
            ),
          ).toBeNull();
        }
      }),
    );
  },
);
