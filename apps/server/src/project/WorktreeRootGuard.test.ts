import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId } from "@houston-app/contracts";
import { symlinksSupported } from "@houston-app/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

const metadataLayer = Layer.merge(
  Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
    resolve: () => Effect.succeed(null),
  }),
  Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
    invalidate: () => Effect.void,
    resolvePath: () => Effect.succeed(null),
  }),
);

const layerFor = (input: {
  readonly baseDir: string;
  readonly worktreesDirectory?: string;
  readonly previousWorktreesDirectories?: ReadonlyArray<string>;
}) =>
  RuntimeLayer.layerProjectService.pipe(
    Layer.provideMerge(ProjectEnrichmentService.layer.pipe(Layer.provide(metadataLayer))),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      ServerSettings.layerTest({
        ...(input.worktreesDirectory === undefined
          ? {}
          : { worktreesDirectory: input.worktreesDirectory }),
        ...(input.previousWorktreesDirectories === undefined
          ? {}
          : { previousWorktreesDirectories: [...input.previousWorktreesDirectories] }),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), input.baseDir)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

let commandCounter = 0;
const create = (
  service: ProjectService.ProjectService["Service"],
  input: {
    readonly id: string;
    readonly title: string;
    readonly workspaceRoot: string;
  },
) => {
  commandCounter += 1;
  return service.create({
    commandId: CommandId.make(`command:guard:${commandCounter}`),
    projectId: ProjectId.make(input.id),
    title: input.title,
    workspaceRoot: input.workspaceRoot,
  });
};

const seedProject = (
  input: {
    readonly projectId: string;
    readonly title: string;
    readonly workspaceRoot: string;
  },
  sql: SqlClient.SqlClient,
) =>
  sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at, auto_pull
    ) VALUES (
      ${input.projectId}, ${input.title}, ${input.workspaceRoot}, NULL,
      '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, 0
    )
  `;

it.effect("refuses a project root inside the default worktrees directory and names its owner", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-default-" });
    const baseDir = path.join(root, "state");
    const ownerRoot = path.join(root, "houston");
    const candidate = path.join(baseDir, "worktrees", "houston");
    yield* fs.makeDirectory(ownerRoot, { recursive: true });
    yield* fs.makeDirectory(candidate, { recursive: true });

    yield* Effect.gen(function* () {
      const service = yield* ProjectService.ProjectService;
      const owner = yield* create(service, {
        id: "project:owner",
        title: "Houston",
        workspaceRoot: ownerRoot,
      });
      const normalRoot = path.join(root, "normal");
      yield* fs.makeDirectory(normalRoot, { recursive: true });
      const normal = yield* create(service, {
        id: "project:normal",
        title: "Normal",
        workspaceRoot: normalRoot,
      });
      expect(normal.workspaceRoot).toBe(normalRoot);

      const failure = yield* create(service, {
        id: "project:refused",
        title: "Houston",
        workspaceRoot: candidate,
      }).pipe(Effect.flip);
      expect(failure._tag).toBe("ProjectWorkspaceRootError");
      if (failure._tag !== "ProjectWorkspaceRootError") return;
      expect(failure.message).toBe(
        "This folder holds Houston's worktrees of Houston. Start threads in that project.",
      );
      expect(failure.notice).toMatchObject({
        kind: "managed-worktrees-directory",
        owningProjectId: owner.id,
        owningProjectTitle: "Houston",
      });
      const roots = (yield* service.snapshot).projects.map((project) => project.workspaceRoot);
      expect(roots).not.toContain(candidate);
    }).pipe(Effect.provide(layerFor({ baseDir })));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("refuses a project root inside the configured worktrees directory", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-configured-" });
    const baseDir = path.join(root, "state");
    const configured = path.join(root, "custom-worktrees");
    const ownerRoot = path.join(root, "app");
    const candidate = path.join(configured, "app");
    yield* fs.makeDirectory(ownerRoot, { recursive: true });
    yield* fs.makeDirectory(candidate, { recursive: true });

    yield* Effect.gen(function* () {
      const service = yield* ProjectService.ProjectService;
      yield* create(service, { id: "project:owner", title: "App", workspaceRoot: ownerRoot });
      const failure = yield* create(service, {
        id: "project:refused",
        title: "App",
        workspaceRoot: candidate,
      }).pipe(Effect.flip);
      expect(failure._tag).toBe("ProjectWorkspaceRootError");
      if (failure._tag !== "ProjectWorkspaceRootError") return;
      expect(failure.message).toBe(
        "This folder holds Houston's worktrees of App. Start threads in that project.",
      );
      expect(failure.notice.owningProjectTitle).toBe("App");
    }).pipe(Effect.provide(layerFor({ baseDir, worktreesDirectory: configured })));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("refuses a project root inside a previous worktrees directory", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-previous-" });
    const baseDir = path.join(root, "state");
    const current = path.join(root, "current-worktrees");
    const previous = path.join(root, "previous-worktrees");
    const ownerRoot = path.join(root, "app");
    const candidate = path.join(previous, "app");
    yield* fs.makeDirectory(ownerRoot, { recursive: true });
    yield* fs.makeDirectory(candidate, { recursive: true });

    yield* Effect.gen(function* () {
      const service = yield* ProjectService.ProjectService;
      yield* create(service, { id: "project:owner", title: "App", workspaceRoot: ownerRoot });
      const failure = yield* create(service, {
        id: "project:refused",
        title: "App",
        workspaceRoot: candidate,
      }).pipe(Effect.flip);
      expect(failure._tag).toBe("ProjectWorkspaceRootError");
      if (failure._tag !== "ProjectWorkspaceRootError") return;
      expect(failure.message).toBe(
        "This folder holds Houston's worktrees of App. Start threads in that project.",
      );
    }).pipe(
      Effect.provide(
        layerFor({
          baseDir,
          worktreesDirectory: current,
          previousWorktreesDirectories: [previous],
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.skipIf(!symlinksSupported)(
  "refuses a symlink that resolves into the worktrees directory",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-symlink-" });
      const baseDir = path.join(root, "state");
      const ownerRoot = path.join(root, "app");
      const managedRepository = path.join(baseDir, "worktrees", "app");
      const alias = path.join(root, "alias");
      yield* fs.makeDirectory(ownerRoot, { recursive: true });
      yield* fs.makeDirectory(managedRepository, { recursive: true });
      yield* fs.symlink(managedRepository, alias);

      yield* Effect.gen(function* () {
        const service = yield* ProjectService.ProjectService;
        yield* create(service, { id: "project:owner", title: "App", workspaceRoot: ownerRoot });
        const failure = yield* create(service, {
          id: "project:refused",
          title: "App",
          workspaceRoot: alias,
        }).pipe(Effect.flip);
        expect(failure._tag).toBe("ProjectWorkspaceRootError");
        if (failure._tag !== "ProjectWorkspaceRootError") return;
        expect(failure.message).toBe(
          "This folder holds Houston's worktrees of App. Start threads in that project.",
        );
        expect(failure.notice.owningProjectId).toBe(ProjectId.make("project:owner"));
      }).pipe(Effect.provide(layerFor({ baseDir })));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("refuses a linked worktree itself and names the project that owns it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-linked-" });
    const baseDir = path.join(root, "state");
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "linked-worktree");
    const adminDir = path.join(repo, ".git", "worktrees", "feature");
    yield* fs.makeDirectory(adminDir, { recursive: true });
    yield* fs.writeFileString(path.join(adminDir, "commondir"), "../..\n");
    yield* fs.makeDirectory(worktree, { recursive: true });
    yield* fs.writeFileString(
      path.join(worktree, ".git"),
      `gitdir: ${path.relative(worktree, adminDir)}\n`,
    );

    yield* Effect.gen(function* () {
      const service = yield* ProjectService.ProjectService;
      const owner = yield* create(service, {
        id: "project:repo",
        title: "Repository",
        workspaceRoot: repo,
      });
      const failure = yield* create(service, {
        id: "project:linked",
        title: "Linked",
        workspaceRoot: worktree,
      }).pipe(Effect.flip);
      expect(failure._tag).toBe("ProjectWorkspaceRootError");
      if (failure._tag !== "ProjectWorkspaceRootError") return;
      expect(failure.message).toBe(
        "This folder is a linked worktree of Repository. Start threads in that project.",
      );
      expect(failure.notice).toMatchObject({
        kind: "linked-worktree",
        owningProjectId: owner.id,
        owningProjectTitle: "Repository",
      });

      const sql = yield* SqlClient.SqlClient;
      const strayId = ProjectId.make("project:stray-linked");
      yield* seedProject({ projectId: strayId, title: "Stray", workspaceRoot: worktree }, sql);
      const stray = Option.getOrThrow(yield* service.getById(strayId));
      expect(stray.worktreeRootNotice).toMatchObject({
        kind: "linked-worktree",
        owningProjectId: owner.id,
        owningProjectTitle: "Repository",
      });
    }).pipe(Effect.provide(layerFor({ baseDir })));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("refuses moving a project into the worktrees directory but allows other moves", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-update-" });
    const baseDir = path.join(root, "state");
    const ownerRoot = path.join(root, "houston");
    const normalRoot = path.join(root, "normal");
    const otherRoot = path.join(root, "other");
    const candidate = path.join(baseDir, "worktrees", "houston");
    yield* fs.makeDirectory(ownerRoot, { recursive: true });
    yield* fs.makeDirectory(normalRoot, { recursive: true });
    yield* fs.makeDirectory(otherRoot, { recursive: true });
    yield* fs.makeDirectory(candidate, { recursive: true });

    yield* Effect.gen(function* () {
      const service = yield* ProjectService.ProjectService;
      yield* create(service, { id: "project:owner", title: "Houston", workspaceRoot: ownerRoot });
      const normalId = ProjectId.make("project:normal");
      yield* create(service, { id: normalId, title: "Normal", workspaceRoot: normalRoot });

      const failure = yield* service
        .update({
          commandId: CommandId.make("command:guard:move-refused"),
          projectId: normalId,
          workspaceRoot: candidate,
        })
        .pipe(Effect.flip);
      expect(failure._tag).toBe("ProjectWorkspaceRootError");
      if (failure._tag === "ProjectWorkspaceRootError") {
        expect(failure.message).toBe(
          "This folder holds Houston's worktrees of Houston. Start threads in that project.",
        );
      }
      expect(Option.getOrThrow(yield* service.getById(normalId)).workspaceRoot).toBe(normalRoot);

      const moved = yield* service.update({
        commandId: CommandId.make("command:guard:move-allowed"),
        projectId: normalId,
        workspaceRoot: otherRoot,
      });
      expect(moved.workspaceRoot).toBe(otherRoot);
    }).pipe(Effect.provide(layerFor({ baseDir })));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "flags an existing misplaced project with its owner and leaves other projects alone",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "houston-guard-existing-" });
      const baseDir = path.join(root, "state");
      const ownerRoot = path.join(root, "houston");
      const normalRoot = path.join(root, "normal");
      const flaggedRoot = path.join(baseDir, "worktrees", "houston");
      yield* fs.makeDirectory(ownerRoot, { recursive: true });
      yield* fs.makeDirectory(normalRoot, { recursive: true });
      yield* fs.makeDirectory(flaggedRoot, { recursive: true });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const service = yield* ProjectService.ProjectService;
        const owner = yield* create(service, {
          id: "project:owner",
          title: "Houston",
          workspaceRoot: ownerRoot,
        });
        const normalId = ProjectId.make("project:normal");
        yield* create(service, { id: normalId, title: "Normal", workspaceRoot: normalRoot });
        const flaggedId = ProjectId.make("project:flagged");
        yield* seedProject(
          { projectId: flaggedId, title: "Houston worktrees", workspaceRoot: flaggedRoot },
          sql,
        );

        const flagged = Option.getOrThrow(yield* service.getById(flaggedId));
        expect(flagged.worktreeRootNotice).toMatchObject({
          kind: "managed-worktrees-directory",
          message:
            "This folder holds Houston's worktrees of Houston. Start threads in that project.",
          owningProjectId: owner.id,
          owningProjectTitle: "Houston",
        });
        const normal = Option.getOrThrow(yield* service.getById(normalId));
        expect(normal.worktreeRootNotice).toBeUndefined();

        const snapshot = yield* service.snapshot;
        expect(
          snapshot.projects.find((project) => project.id === flaggedId)?.worktreeRootNotice,
        ).toMatchObject({ owningProjectId: owner.id });
        expect(
          snapshot.projects.find((project) => project.id === normalId)?.worktreeRootNotice,
        ).toBeUndefined();

        const shells = yield* service.listShells();
        expect(shells.find((shell) => shell.id === flaggedId)?.worktreeRootNotice).toMatchObject({
          owningProjectId: owner.id,
        });
        expect(shells.find((shell) => shell.id === normalId)?.worktreeRootNotice).toBeUndefined();
        expect(
          Option.getOrThrow(yield* service.getShell(flaggedId)).worktreeRootNotice,
        ).toMatchObject({ owningProjectTitle: "Houston" });

        const renamed = yield* service.update({
          commandId: CommandId.make("command:guard:rename-flagged"),
          projectId: flaggedId,
          title: "Renamed",
        });
        expect(renamed.title).toBe("Renamed");
        expect(renamed.worktreeRootNotice?.owningProjectTitle).toBe("Houston");
      }).pipe(Effect.provide(layerFor({ baseDir })));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
