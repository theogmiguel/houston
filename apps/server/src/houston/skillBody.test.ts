import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ServerProvider } from "@houston-app/contracts";
import { ProviderInstanceId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { findListedSkill, readSkillBody } from "./skillBody.ts";

const layer = NodeServices.layer;
const INSTANCE = ProviderInstanceId.make("claudeAgent");

const provider = (
  skills: ReadonlyArray<{ name: string; path: string }>,
  scoped?: { cwd: string; skills: ReadonlyArray<{ name: string; path: string }> },
) =>
  ({
    instanceId: INSTANCE,
    skills: skills.map((skill) => ({ ...skill, enabled: true })),
    ...(scoped
      ? {
          workspaceSnapshots: [
            {
              cwd: scoped.cwd,
              checkedAt: "2026-01-01T00:00:00.000Z",
              slashCommands: [],
              skills: scoped.skills.map((skill) => ({ ...skill, enabled: true })),
            },
          ],
        }
      : {}),
  }) as unknown as ServerProvider;

const tempFile = (name: string, contents: string | Uint8Array) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "houston-skill-body-" });
    const file = path.join(directory, name);
    if (typeof contents === "string") yield* fs.writeFileString(file, contents);
    else yield* fs.writeFile(file, contents);
    return { directory, file };
  });

describe("findListedSkill", () => {
  it("prefers the folder's own scan and falls back to the machine list", () => {
    const providers = [
      provider([{ name: "tdd", path: "/machine/tdd/SKILL.md" }], {
        cwd: "/work",
        skills: [{ name: "tdd", path: "/work/.claude/skills/tdd/SKILL.md" }],
      }),
    ];
    assert.equal(
      findListedSkill(providers, { instanceId: INSTANCE, cwd: "/work", name: "tdd" })?.path,
      "/work/.claude/skills/tdd/SKILL.md",
    );
    assert.equal(
      findListedSkill(providers, { instanceId: INSTANCE, cwd: "/other", name: "tdd" })?.path,
      "/machine/tdd/SKILL.md",
    );
  });

  it("finds nothing for another instance or a name the scan does not list", () => {
    const providers = [provider([{ name: "tdd", path: "/a/SKILL.md" }])];
    assert.equal(
      findListedSkill(providers, { instanceId: ProviderInstanceId.make("codex"), name: "tdd" }),
      undefined,
    );
    assert.equal(
      findListedSkill(providers, { instanceId: INSTANCE, name: "../etc/passwd" }),
      undefined,
    );
  });
});

describe("readSkillBody", () => {
  it.effect("returns the body without its frontmatter", () =>
    Effect.gen(function* () {
      const { file } = yield* tempFile("SKILL.md", "---\nname: tdd\n---\n# TDD\n\nTest first.\n");
      const result = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: file }])],
        request: { instanceId: INSTANCE, name: "tdd" },
      });
      assert.equal(result.body, "# TDD\n\nTest first.\n");
      assert.equal(result.truncated, false);
      assert.equal(result.totalBytes, 37);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps a file with no frontmatter whole", () =>
    Effect.gen(function* () {
      const { file } = yield* tempFile("SKILL.md", "plain body\n---\nnot frontmatter\n");
      const result = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: file }])],
        request: { instanceId: INSTANCE, name: "tdd" },
      });
      assert.equal(result.body, "plain body\n---\nnot frontmatter\n");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops at the limit and reports the size it cut", () =>
    Effect.gen(function* () {
      const { file } = yield* tempFile("SKILL.md", "x".repeat(100));
      const result = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: file }])],
        request: { instanceId: INSTANCE, name: "tdd" },
        limitBytes: 40,
      });
      assert.equal(result.body.length, 40);
      assert.equal(result.truncated, true);
      assert.equal(result.totalBytes, 100);
      assert.equal(result.limitBytes, 40);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("drops a character the cut split", () =>
    Effect.gen(function* () {
      const { file } = yield* tempFile("SKILL.md", `${"a".repeat(9)}é`);
      const result = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: file }])],
        request: { instanceId: INSTANCE, name: "tdd" },
        limitBytes: 10,
      });
      assert.equal(result.body, "a".repeat(9));
      assert.equal(result.truncated, true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses an ACP registry skill, naming the provider and the missing capability", () =>
    Effect.gen(function* () {
      const acp = {
        ...provider([{ name: "review", path: "acp://skill/review" }]),
        instanceId: ProviderInstanceId.make("acp_gemini"),
        driver: "acpRegistry",
      } as unknown as ServerProvider;
      const error = yield* readSkillBody({
        providers: [acp],
        request: { instanceId: acp.instanceId, name: "review" },
      }).pipe(Effect.flip);
      assert.equal(error.kind, "unsupported-provider");
      assert.include(error.message, "acp_gemini");
      assert.include(error.message, "acpRegistry");
      assert.include(error.message, '"review"');
      assert.include(error.message, "read-a-skill-body capability");
      assert.include(error.message, "acp://skill/review");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses a skill the provider does not list, naming it", () =>
    Effect.gen(function* () {
      const error = yield* readSkillBody({
        providers: [provider([])],
        request: { instanceId: INSTANCE, name: "nope" },
      }).pipe(Effect.flip);
      assert.equal(error.kind, "unknown-skill");
      assert.include(error.message, '"nope"');
      assert.include(error.message, "claudeAgent");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses a listed path that is a folder", () =>
    Effect.gen(function* () {
      const { directory } = yield* tempFile("SKILL.md", "x");
      const error = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: directory }])],
        request: { instanceId: INSTANCE, name: "tdd" },
      }).pipe(Effect.flip);
      assert.equal(error.kind, "not-a-file");
      assert.include(error.message, directory);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("reports a missing file with its path", () =>
    Effect.gen(function* () {
      const error = yield* readSkillBody({
        providers: [provider([{ name: "tdd", path: "/definitely/missing/SKILL.md" }])],
        request: { instanceId: INSTANCE, name: "tdd" },
      }).pipe(Effect.flip);
      assert.equal(error.kind, "unreadable");
      assert.include(error.message, "/definitely/missing/SKILL.md");
    }).pipe(Effect.provide(layer)),
  );
});
