import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { listInstalledPlugins } from "./plugins.ts";

const environmentFor = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  home: string,
): {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly environment: NodeJS.ProcessEnv;
} => ({ fs, path, home, platform: "linux", environment: { HOME: home } });

it.layer(NodeServices.layer)("listInstalledPlugins", (it) => {
  it.effect("reads Claude and Codex plugin records on disk and names unsupported providers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");

      const reviewRoot = path.join(home, ".claude", "plugins", "cache", "review", "1.0.0");
      const bareRoot = path.join(home, ".claude", "plugins", "cache", "bare", "1.0.0");
      yield* fs.makeDirectory(path.join(reviewRoot, ".claude-plugin"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, ".claude"), { recursive: true });
      yield* fs.writeFileString(
        path.join(home, ".claude", "settings.json"),
        JSON.stringify({ enabledPlugins: { "review@market": true, "bare@market": false } }),
      );
      yield* fs.writeFileString(
        path.join(home, ".claude", "plugins", "installed_plugins.json"),
        JSON.stringify({
          version: 2,
          plugins: {
            "review@market": [{ scope: "user", installPath: reviewRoot, version: "1.0.0" }],
            "bare@market": [{ scope: "user", installPath: bareRoot, version: "1.0.0" }],
          },
        }),
      );
      yield* fs.writeFileString(
        path.join(reviewRoot, ".claude-plugin", "plugin.json"),
        JSON.stringify({
          name: "review",
          skills: ["one", "two"],
          commands: ["check"],
          agents: ["auditor"],
          mcpServers: { linear: { env: { TOKEN: "secret-plugin-value" } } },
        }),
      );
      yield* fs.makeDirectory(path.join(bareRoot, "skills", "only"), { recursive: true });

      const codexRoot = path.join(home, ".codex", "plugins", "cache", "local", "demo");
      const codexVersion = path.join(codexRoot, "2.0.0");
      yield* fs.makeDirectory(path.join(codexVersion, ".codex-plugin"), { recursive: true });
      yield* fs.makeDirectory(path.join(codexVersion, "commands"), { recursive: true });
      yield* fs.makeDirectory(path.join(codexVersion, "agents"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, ".codex"), { recursive: true });
      yield* fs.writeFileString(
        path.join(home, ".codex", "config.toml"),
        ['[plugins."demo@local"]', "enabled = false", ""].join("\n"),
      );
      yield* fs.writeFileString(
        path.join(codexVersion, ".codex-plugin", "plugin.json"),
        JSON.stringify({ name: "Demo", skills: ["alpha"], mcpServers: { one: {} } }),
      );
      yield* fs.writeFileString(path.join(codexVersion, "commands", "run.md"), "run\n");
      yield* fs.writeFileString(path.join(codexVersion, "agents", "helper.md"), "helper\n");

      const result = yield* listInstalledPlugins(environmentFor(fs, path, home));

      expect(result.errors).toEqual([]);
      expect(result.plugins).toEqual([
        {
          provider: "claudeAgent",
          id: "review@market",
          name: "review",
          enabled: true,
          contributions: { skills: 2, mcpServers: 1, commands: 1, agents: 1 },
        },
        {
          provider: "claudeAgent",
          id: "bare@market",
          name: "bare",
          enabled: false,
          contributions: { skills: 1 },
        },
        {
          provider: "codex",
          id: "demo@local",
          name: "Demo",
          enabled: false,
          contributions: { skills: 1, mcpServers: 1, commands: 1, agents: 1 },
        },
      ]);
      expect(result.unsupportedProviders).toEqual([
        "Antigravity",
        "Cursor",
        "Grok",
        "fx",
        "Kiro",
        "Muse Code",
        "Pi",
        "OpenCode",
        "ACP Registry",
      ]);
      expect(JSON.stringify(result)).not.toContain("secret-plugin-value");
    }),
  );

  it.effect("reports malformed plugin records without throwing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      yield* fs.makeDirectory(path.join(home, ".claude", "plugins"), { recursive: true });
      yield* fs.writeFileString(
        path.join(home, ".claude", "settings.json"),
        JSON.stringify({ enabledPlugins: {} }),
      );
      yield* fs.writeFileString(
        path.join(home, ".claude", "plugins", "installed_plugins.json"),
        "{broken",
      );

      const result = yield* listInstalledPlugins(environmentFor(fs, path, home));

      expect(result.plugins).toEqual([]);
      expect(result.errors).toEqual([
        expect.objectContaining({
          source: path.join(home, ".claude", "plugins", "installed_plugins.json"),
        }),
      ]);
    }),
  );
});
