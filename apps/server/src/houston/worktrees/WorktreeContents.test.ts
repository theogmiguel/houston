import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { inspectWorktreeContents } from "./WorktreeContents.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "houston-contents-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeCheckout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "houston-contents-repo-" });
  const git = (...args: string[]) =>
    driver.execute({
      operation: "WorktreeContents.test",
      cwd,
      args: ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args],
    });
  const write = (file: string, text: string) =>
    fs
      .makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(path.join(cwd, file), text)));
  yield* git("init", "-q", "-b", "main");
  yield* write(".gitignore", ".env\ndata/\nnode_modules/\n");
  yield* write("a.txt", "a\n");
  yield* write("config.json", "{}\n");
  yield* write("flagged.json", "{}\n");
  yield* git("add", "-A");
  yield* git("commit", "-qm", "initial");
  return { cwd, git, write, execute: driver.execute };
});

describe("inspectWorktreeContents", () => {
  it.effect("names everything a removal would take, and nothing on a clean checkout", () =>
    Effect.gen(function* () {
      const repo = yield* makeCheckout;
      const read = () =>
        inspectWorktreeContents({ execute: repo.execute, path: repo.cwd, repositories: [] });
      // A flag without an edit is what tools leave behind.
      yield* repo.git("update-index", "--skip-worktree", "flagged.json");
      assert.deepEqual(yield* read(), {
        changed: { count: 0, names: [] },
        untracked: { count: 0, names: [] },
        ignored: { count: 0, names: [] },
        nestedRepositories: { count: 0, names: [] },
        commitsOnNoBranch: 0,
        complete: true,
      });

      yield* repo.git("checkout", "-q", "--detach");
      yield* repo.write("detached.txt", "d\n");
      yield* repo.git("add", "detached.txt");
      yield* repo.git("commit", "-qm", "detached work");
      yield* repo.write("a.txt", "edited\n");
      yield* repo.git("update-index", "--assume-unchanged", "config.json");
      yield* repo.write("config.json", '{"local":1}\n');
      yield* repo.write("notes.txt", "mine\n");
      yield* repo.write(".env", "KEY=1\n");
      yield* repo.write("data/lib/readme.txt", "x\n");
      yield* repo.git("init", "-q", "data/lib");

      const contents = yield* read();
      assert.deepEqual(contents.changed, { count: 2, names: ["a.txt", "config.json"] });
      assert.deepEqual(contents.untracked, { count: 1, names: ["notes.txt"] });
      assert.deepEqual(contents.ignored, { count: 2, names: [".env", "data/"] });
      assert.deepEqual(contents.nestedRepositories, { count: 1, names: ["data/lib"] });
      assert.equal(contents.commitsOnNoBranch, 1);
      assert.isTrue(contents.complete);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("names a filled submodule, whose commits go with the worktree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const library = yield* makeCheckout;
      const repo = yield* makeCheckout;
      const allow = ["-c", "protocol.file.allow=always"];
      yield* repo.git(...allow, "submodule", "add", "-q", library.cwd, "sub");
      yield* repo.git("commit", "-qm", "submodule");
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-contents-wt-" });
      const worktree = path.join(root, "feature");
      yield* repo.git("worktree", "add", "-q", "-b", "feature", worktree);
      const inWorktree = (...args: string[]) => repo.git("-C", worktree, ...args);
      yield* inWorktree(...allow, "submodule", "update", "--init", "-q");
      // Work that lives only in the submodule's history under this worktree.
      yield* inWorktree("-C", "sub", "checkout", "-q", "-b", "mine");
      yield* fs.writeFileString(path.join(worktree, "sub", "work.txt"), "w\n");
      yield* inWorktree("-C", "sub", "add", "work.txt");
      yield* inWorktree("-C", "sub", "commit", "-qm", "work");
      yield* inWorktree("add", "sub");
      yield* inWorktree("commit", "-qm", "bump");
      yield* fs.writeFileString(path.join(worktree, ".env"), "K=1\n");

      const contents = yield* inspectWorktreeContents({
        execute: repo.execute,
        path: worktree,
        repositories: [],
      });
      assert.deepEqual(contents.nestedRepositories, { count: 1, names: ["sub"] });
      assert.deepEqual(contents.ignored, { count: 1, names: [".env"] });
      assert.isTrue(contents.complete);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("replaces characters in names that would change how the question reads", () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const repo = yield* makeCheckout;
      yield* repo.write("photo\u202Egnp.exe", "x");
      // Windows cannot name a file with a line break.
      if (platform !== "win32") yield* repo.write("real\nIt holds nothing", "x");
      const contents = yield* inspectWorktreeContents({
        execute: repo.execute,
        path: repo.cwd,
        repositories: [],
      });
      assert.deepEqual(
        contents.untracked.names.toSorted(),
        platform === "win32"
          ? ["photo\uFFFDgnp.exe"]
          : ["photo\uFFFDgnp.exe", "real\uFFFDIt holds nothing"],
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("counts each repository of a task folder and the files beside them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-contents-task-" });
      const repo = yield* makeCheckout;
      yield* repo.git("worktree", "add", "-q", "--detach", path.join(root, "group", "one"));
      yield* fs.writeFileString(path.join(root, "group", "one", ".env"), "K=1\n");
      yield* fs.writeFileString(path.join(root, "group", "notes.md"), "only copy\n");
      const contents = yield* inspectWorktreeContents({
        execute: repo.execute,
        path: root,
        repositories: [path.join(root, "group", "one")],
      });
      assert.deepEqual(contents.ignored, { count: 1, names: ["group/one/.env"] });
      assert.deepEqual(contents.untracked, { count: 1, names: ["group/notes.md"] });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
