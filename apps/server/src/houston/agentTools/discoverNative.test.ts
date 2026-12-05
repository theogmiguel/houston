import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverNativeMcpServers } from "./discoverNative.ts";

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

it.layer(NodeServices.layer)("discoverNativeMcpServers", (it) => {
  it.effect("reads Claude, Codex and Cursor config without returning a secret value", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      const cwd = path.join(root, "project");
      yield* fs.makeDirectory(path.join(home, ".codex"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, ".cursor"), { recursive: true });
      yield* fs.makeDirectory(path.join(cwd, ".cursor"), { recursive: true });

      yield* fs.writeFileString(
        path.join(home, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            notion: {
              command: "npx",
              args: ["-y", "notion-mcp"],
              env: { NOTION_TOKEN: "secret-one" },
            },
          },
          projects: {
            [cwd]: {
              mcpServers: {
                linear: {
                  type: "http",
                  url: "https://linear.example/mcp",
                  headers: { Authorization: "secret-two" },
                },
              },
            },
          },
        }),
      );
      yield* fs.writeFileString(
        path.join(cwd, ".mcp.json"),
        JSON.stringify({ mcpServers: { local: { command: "node", args: ["server.js"] } } }),
      );
      yield* fs.writeFileString(
        path.join(home, ".codex", "config.toml"),
        [
          "[mcp_servers.context7]",
          'command = "npx"',
          'args = ["-y", "@upstash/context7-mcp"]',
          'env = { CONTEXT7_KEY = "secret-three" }',
          "",
          "[mcp_servers.remote]",
          'url = "https://remote.example/mcp"',
          'http_headers = { "X-Api-Key" = "secret-four" }',
          "",
        ].join("\n"),
      );
      yield* fs.writeFileString(
        path.join(home, ".cursor", "mcp.json"),
        JSON.stringify({ mcpServers: { global: { url: "https://cursor.example/mcp" } } }),
      );
      yield* fs.writeFileString(
        path.join(cwd, ".cursor", "mcp.json"),
        JSON.stringify({ mcpServers: { projectCursor: { command: "cursor-mcp" } } }),
      );

      const result = yield* discoverNativeMcpServers(environmentFor(fs, path, home), { cwd });

      expect(result.errors).toEqual([]);
      expect(result.limits).toEqual([]);
      expect(result.servers.map((server) => [server.provider, server.name])).toEqual([
        ["claudeAgent", "notion"],
        ["claudeAgent", "linear"],
        ["claudeAgent", "local"],
        ["codex", "context7"],
        ["codex", "remote"],
        ["cursor", "global"],
        ["cursor", "projectCursor"],
      ]);
      expect(result.servers.find((server) => server.name === "notion")?.envVarNames).toEqual([
        "NOTION_TOKEN",
      ]);
      expect(result.servers.find((server) => server.name === "linear")?.headerNames).toEqual([
        "Authorization",
      ]);
      expect(result.servers.find((server) => server.name === "remote")?.headerNames).toEqual([
        "X-Api-Key",
      ]);

      const wire = JSON.stringify(result);
      expect(wire).not.toContain("secret-one");
      expect(wire).not.toContain("secret-two");
      expect(wire).not.toContain("secret-three");
      expect(wire).not.toContain("secret-four");
    }),
  );

  it.effect("reports a malformed file as an error entry instead of throwing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      yield* fs.makeDirectory(path.join(home, ".codex"), { recursive: true });
      yield* fs.makeDirectory(path.join(home, ".cursor"), { recursive: true });
      yield* fs.writeFileString(path.join(home, ".claude.json"), "{not json");
      yield* fs.writeFileString(path.join(home, ".codex", "config.toml"), "[mcp_servers.bad");
      yield* fs.writeFileString(path.join(home, ".cursor", "mcp.json"), "[]");

      const result = yield* discoverNativeMcpServers(environmentFor(fs, path, home), {});

      expect(result.servers).toEqual([]);
      expect(result.errors.map((error) => error.source)).toEqual([
        path.join(home, ".claude.json"),
        path.join(home, ".codex", "config.toml"),
        path.join(home, ".cursor", "mcp.json"),
      ]);
      expect(result.errors[0]?.message).toContain("expected");
    }),
  );

  it.effect("bounds the number of entries and names the limit and the actual count", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      yield* fs.makeDirectory(path.join(home, ".cursor"), { recursive: true });
      const servers = Object.fromEntries(
        Array.from({ length: 513 }, (_, index) => [`server${index}`, { command: "true" }]),
      );
      yield* fs.writeFileString(
        path.join(home, ".cursor", "mcp.json"),
        JSON.stringify({ mcpServers: servers }),
      );

      const result = yield* discoverNativeMcpServers(environmentFor(fs, path, home), {});

      expect(result.servers).toHaveLength(512);
      expect(result.limits).toEqual([
        expect.objectContaining({ limit: "native-server-entries", actual: "513 entries" }),
      ]);
    }),
  );
});
