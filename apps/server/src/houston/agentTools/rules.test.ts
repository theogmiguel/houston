import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { collectAgentToolRules } from "./rules.ts";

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

it.layer(NodeServices.layer)("collectAgentToolRules", (it) => {
  it.effect("lists the instruction files each provider reads, without returning contents", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      const cwd = path.join(root, "project");
      for (const directory of [
        path.join(home, ".claude"),
        path.join(home, ".codex"),
        path.join(home, ".gemini"),
        path.join(home, ".config", "opencode"),
        path.join(home, ".grok"),
        path.join(home, ".kiro", "steering"),
        path.join(cwd, ".cursor", "rules"),
        path.join(cwd, ".kiro", "steering"),
      ]) {
        yield* fs.makeDirectory(directory, { recursive: true });
      }
      yield* fs.writeFileString(path.join(home, ".claude", "CLAUDE.md"), "a secret rule\n");
      yield* fs.writeFileString(path.join(home, ".codex", "AGENTS.md"), "codex\n");
      yield* fs.writeFileString(path.join(home, ".gemini", "AGENTS.md"), "gemini agents\n");
      yield* fs.writeFileString(path.join(home, ".gemini", "GEMINI.md"), "gemini\n");
      yield* fs.writeFileString(path.join(home, ".config", "opencode", "AGENTS.md"), "opencode\n");
      yield* fs.writeFileString(path.join(home, ".grok", "AGENTS.md"), "grok\n");
      yield* fs.writeFileString(path.join(home, ".kiro", "steering", "user.md"), "kiro user\n");
      yield* fs.writeFileString(path.join(cwd, "CLAUDE.md"), "claude project\n");
      yield* fs.writeFileString(path.join(cwd, "AGENTS.md"), "agents project\n");
      yield* fs.writeFileString(path.join(cwd, "GEMINI.md"), "gemini project\n");
      yield* fs.writeFileString(path.join(cwd, ".cursor", "rules", "one.mdc"), "cursor rule\n");
      yield* fs.writeFileString(
        path.join(cwd, ".kiro", "steering", "project.md"),
        "kiro project\n",
      );

      const result = yield* collectAgentToolRules(environmentFor(fs, path, home), { cwd });

      const byProvider = new Map(result.providers.map((entry) => [entry.provider, entry]));
      expect([...byProvider.keys()]).toEqual([
        "claudeAgent",
        "codex",
        "antigravity",
        "cursor",
        "opencode",
        "grok",
        "kiro",
        "pi",
        "muse",
        "fx",
        "acpRegistry",
      ]);

      const claude = byProvider.get("claudeAgent")?.files ?? [];
      expect(claude).toEqual([
        expect.objectContaining({
          scope: "user",
          path: path.join(home, ".claude", "CLAUDE.md"),
          exists: true,
          sizeBytes: "a secret rule\n".length,
        }),
        expect.objectContaining({
          scope: "project",
          path: path.join(cwd, "CLAUDE.md"),
          exists: true,
        }),
        expect.objectContaining({
          scope: "project",
          path: path.join(cwd, ".claude", "CLAUDE.md"),
          exists: false,
          sizeBytes: null,
        }),
      ]);

      const cursor = byProvider.get("cursor")?.files ?? [];
      expect(cursor).toEqual([
        expect.objectContaining({
          scope: "project",
          path: path.join(cwd, ".cursor", "rules", "one.mdc"),
          exists: true,
        }),
        expect.objectContaining({
          scope: "project",
          path: path.join(cwd, ".cursorrules"),
          exists: false,
        }),
      ]);

      const kiro = byProvider.get("kiro")?.files ?? [];
      expect(kiro.map((file) => [file.scope, path.basename(file.path)])).toEqual([
        ["user", "user.md"],
        ["project", "project.md"],
      ]);

      expect(byProvider.get("pi")?.note).toBeTruthy();
      expect(byProvider.get("muse")?.note).toBeTruthy();
      expect(byProvider.get("fx")?.note).toBeTruthy();
      expect(byProvider.get("acpRegistry")?.note).toBeTruthy();

      const wire = JSON.stringify(result);
      expect(wire).not.toContain("a secret rule");
    }),
  );

  it.effect("omits project files when no project is given", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "home");
      yield* fs.makeDirectory(path.join(home, ".claude"), { recursive: true });
      yield* fs.writeFileString(path.join(home, ".claude", "CLAUDE.md"), "user\n");

      const result = yield* collectAgentToolRules(environmentFor(fs, path, home), {});

      expect(
        result.providers.flatMap((entry) => entry.files).every((file) => file.scope === "user"),
      ).toBe(true);
    }),
  );
});
