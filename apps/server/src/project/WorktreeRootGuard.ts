import {
  type ProjectId,
  type ProjectWorktreeRootKind,
  type ProjectWorktreeRootNotice,
} from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { expandHomePath } from "@houston-app/provider-core/server/pathExpansion";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../worktreesDirectory.ts";

export interface WorktreeRootProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface WorktreeRootGuardServices {
  readonly config: Pick<ServerConfig.ServerConfig["Service"], "worktreesDir">;
  readonly settings: ServerSettings.ServerSettingsService["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly home: string;
}

interface GuardEnvironment {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly home: string;
  readonly managedDirectories: ReadonlyArray<string>;
}

const GITDIR_LINE = /^gitdir:\s*(.+)$/m;

const isWithinRoot = (path: Path.Path, candidate: string, root: string) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

// Match Git's symlink-following location: nearest real ancestor plus missing path components.
const realLocation = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
): Effect.Effect<string, never, never> =>
  fileSystem.realPath(target).pipe(
    Effect.catch(() => {
      const parent = path.dirname(target);
      return parent === target
        ? Effect.succeed(target)
        : Effect.map(realLocation(fileSystem, path, parent), (real) =>
            path.join(real, path.basename(target)),
          );
    }),
  );

const environmentFor = Effect.fn("WorktreeRootGuard.environmentFor")(function* (
  services: WorktreeRootGuardServices,
): Effect.fn.Return<GuardEnvironment | null> {
  if (typeof services.config.worktreesDir !== "string") return null;
  const currentSettings = yield* services.settings.getSettings.pipe(
    Effect.orElseSucceed(() => ({
      worktreesDirectory: "",
      previousWorktreesDirectories: [] as ReadonlyArray<string>,
    })),
  );
  const roots = managedWorktreesDirectories(
    currentSettings,
    services.config.worktreesDir,
    services.path,
    services.home,
  );
  const managedDirectories = (yield* Effect.forEach(roots, (root) =>
    realLocation(services.fileSystem, services.path, root),
  )).filter((root) => !isFilesystemRoot(root, services.path));
  return {
    fileSystem: services.fileSystem,
    path: services.path,
    home: services.home,
    managedDirectories,
  };
});

const readMainCheckoutRoot = Effect.fn("WorktreeRootGuard.readMainCheckoutRoot")(function* (
  environment: GuardEnvironment,
  checkout: string,
): Effect.fn.Return<string | null> {
  const { fileSystem, path } = environment;
  const gitPath = path.join(checkout, ".git");
  const info = yield* fileSystem.stat(gitPath).pipe(Effect.option);
  if (Option.isNone(info)) return null;
  if (info.value.type === "Directory") return yield* realLocation(fileSystem, path, checkout);
  if (info.value.type !== "File") return null;
  const pointer = yield* fileSystem.readFileString(gitPath).pipe(Effect.option);
  if (Option.isNone(pointer)) return null;
  const match = GITDIR_LINE.exec(pointer.value);
  const gitDirValue = match?.[1]?.trim();
  if (gitDirValue === undefined || gitDirValue.length === 0) return null;
  const worktreeGitDir = path.resolve(checkout, gitDirValue);
  const commonDirText = yield* fileSystem
    .readFileString(path.join(worktreeGitDir, "commondir"))
    .pipe(Effect.option);
  if (Option.isNone(commonDirText)) return null;
  const commonDir = path.resolve(worktreeGitDir, commonDirText.value.trim());
  if (path.basename(commonDir) !== ".git") return null;
  return yield* realLocation(fileSystem, path, path.dirname(commonDir));
});

const matchProjectRoot = (input: {
  readonly path: Path.Path;
  readonly mainRoots: ReadonlyArray<string>;
  readonly projects: ReadonlyArray<WorktreeRootProject & { readonly root: string }>;
}): WorktreeRootProject | null => {
  for (const mainRoot of input.mainRoots) {
    const exact = input.projects.find((project) => project.root === mainRoot);
    if (exact !== undefined) return exact;
    const containing = input.projects
      .filter((project) => isWithinRoot(input.path, mainRoot, project.root))
      .toSorted((left, right) => right.root.length - left.root.length);
    if (containing[0] !== undefined) return containing[0];
  }
  return null;
};

const resolveOwner = Effect.fn("WorktreeRootGuard.resolveOwner")(function* (input: {
  readonly environment: GuardEnvironment;
  readonly candidate: string;
  readonly managedRoot: string | null;
  readonly kind: ProjectWorktreeRootKind;
  readonly projects: ReadonlyArray<WorktreeRootProject>;
}): Effect.fn.Return<WorktreeRootProject | null> {
  const { environment } = input;
  const { path } = environment;
  const resolvedProjects = yield* Effect.forEach(input.projects, (project) =>
    realLocation(
      environment.fileSystem,
      path,
      path.resolve(expandHomePath(project.workspaceRoot.trim(), environment.home)),
    ).pipe(Effect.map((root) => ({ ...project, root }))),
  );
  // A project already rooted in the worktrees area is the problem, not the owner.
  const eligible = resolvedProjects.filter(
    (project) =>
      !environment.managedDirectories.some((directory) =>
        isWithinRoot(path, project.root, directory),
      ),
  );

  const mainRoots: Array<string> = [];
  if (input.kind === "linked-worktree") {
    const mainRoot = yield* readMainCheckoutRoot(environment, input.candidate);
    if (mainRoot !== null) mainRoots.push(mainRoot);
  } else if (input.managedRoot !== null) {
    const relative = path.relative(input.managedRoot, input.candidate);
    const segments = relative === "" ? [] : relative.split(path.sep).filter(Boolean);
    const repositoryDirectory =
      segments.length === 0 ? input.managedRoot : path.join(input.managedRoot, segments[0]!);
    const ancestors: Array<string> = [];
    let current = input.candidate;
    while (true) {
      ancestors.push(current);
      if (current === input.managedRoot) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    for (const directory of ancestors) {
      const mainRoot = yield* readMainCheckoutRoot(environment, directory);
      if (mainRoot !== null) mainRoots.push(mainRoot);
    }
    const entries = yield* environment.fileSystem
      .readDirectory(repositoryDirectory)
      .pipe(Effect.orElseSucceed(() => []));
    for (const entry of entries) {
      const mainRoot = yield* readMainCheckoutRoot(
        environment,
        path.join(repositoryDirectory, entry),
      );
      if (mainRoot !== null) mainRoots.push(mainRoot);
    }
  }

  const matched = matchProjectRoot({
    path,
    mainRoots: [...new Set(mainRoots)],
    projects: eligible,
  });
  if (matched !== null) return matched;

  if (input.kind === "managed-worktrees-directory" && input.managedRoot !== null) {
    const relative = path.relative(input.managedRoot, input.candidate);
    const firstSegment = relative === "" ? null : (relative.split(path.sep)[0] ?? null);
    if (firstSegment !== null && firstSegment.length > 0) {
      const byName = eligible
        .filter((project) => path.basename(project.root) === firstSegment)
        .toSorted((left, right) => left.root.localeCompare(right.root));
      if (byName[0] !== undefined) return byName[0];
    }
  }
  return null;
});

const worktreeRootNoticeMessage = (
  kind: ProjectWorktreeRootKind,
  owningProjectTitle: string | null,
): string => {
  if (kind === "managed-worktrees-directory") {
    return owningProjectTitle === null
      ? "This folder holds Houston's worktrees. Start threads in the project that owns them."
      : `This folder holds Houston's worktrees of ${owningProjectTitle}. Start threads in that project.`;
  }
  return owningProjectTitle === null
    ? "This folder is a linked worktree. Start threads in the project that owns it."
    : `This folder is a linked worktree of ${owningProjectTitle}. Start threads in that project.`;
};

const noticeFor = (
  kind: ProjectWorktreeRootKind,
  owner: WorktreeRootProject | null,
): ProjectWorktreeRootNotice => {
  const owningProjectTitle = owner?.title ?? null;
  return {
    kind,
    message: worktreeRootNoticeMessage(kind, owningProjectTitle),
    owningProjectId: owner?.id ?? null,
    owningProjectTitle,
  };
};

const resolveTyped = Effect.fn("WorktreeRootGuard.resolve")(function* (input: {
  readonly environment: GuardEnvironment;
  readonly workspaceRoot: string;
  readonly projects: ReadonlyArray<WorktreeRootProject>;
}): Effect.fn.Return<{
  readonly kind: ProjectWorktreeRootKind;
  readonly managedRoot: string | null;
  readonly candidate: string;
  readonly notice: ProjectWorktreeRootNotice;
} | null> {
  const { environment } = input;
  const { path } = environment;
  const candidate = yield* realLocation(
    environment.fileSystem,
    path,
    path.resolve(expandHomePath(input.workspaceRoot.trim(), environment.home)),
  );
  const managedRoot =
    environment.managedDirectories.find((directory) => isWithinRoot(path, candidate, directory)) ??
    null;
  const gitInfo = yield* environment.fileSystem
    .stat(path.join(candidate, ".git"))
    .pipe(Effect.option);
  const linkedWorktree = Option.isSome(gitInfo) && gitInfo.value.type === "File";
  const kind: ProjectWorktreeRootKind | null =
    managedRoot !== null
      ? "managed-worktrees-directory"
      : linkedWorktree
        ? "linked-worktree"
        : null;
  if (kind === null) return null;
  const owner = yield* resolveOwner({
    environment,
    candidate,
    managedRoot,
    kind,
    projects: input.projects,
  });
  return { kind, managedRoot, candidate, notice: noticeFor(kind, owner) };
});

export const resolveWorktreeRootNotice = Effect.fn("WorktreeRootGuard.resolveNotice")(function* (
  services: WorktreeRootGuardServices,
  input: {
    readonly workspaceRoot: string;
    readonly projects: ReadonlyArray<WorktreeRootProject>;
  },
): Effect.fn.Return<ProjectWorktreeRootNotice | null> {
  const environment = yield* environmentFor(services);
  if (environment === null) return null;
  return (yield* resolveTyped({ ...input, environment }))?.notice ?? null;
});

/** Adds the notice to each flagged project and returns unflagged projects unchanged. */
export const attachWorktreeRootNoticesWithServices = Effect.fn(
  "WorktreeRootGuard.attachNoticesWithServices",
)(function* <P extends WorktreeRootProject>(
  services: WorktreeRootGuardServices,
  projects: ReadonlyArray<P>,
): Effect.fn.Return<ReadonlyArray<P>> {
  if (projects.length === 0) return projects;
  const environment = yield* environmentFor(services);
  if (environment === null) return projects;
  const resolved = yield* Effect.forEach(
    projects,
    (project) =>
      resolveTyped({
        environment,
        workspaceRoot: project.workspaceRoot,
        projects,
      }).pipe(Effect.map((result) => [project, result?.notice ?? null] as const)),
    { concurrency: 8 },
  );
  return resolved.map(([project, notice]) =>
    notice === null ? project : { ...project, worktreeRootNotice: notice },
  );
});
