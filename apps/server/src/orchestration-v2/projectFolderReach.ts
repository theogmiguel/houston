// @effect-diagnostics nodeBuiltinImport:off - the containment check is purely lexical and must not add a Path requirement to its callers.
import { PROVIDER_DISPLAY_NAMES, ProviderDriverKind } from "@houston-app/contracts";
import {
  listFolders,
  type ProviderAdapterV2,
  type ProviderAdapterV2RuntimeWorkspace,
} from "@houston-app/provider-core/server/ProviderAdapter";
import * as NodePath from "node:path";

import type { ThreadRepository } from "../project/threadRepositories.ts";

/** The release that would reach the folders, and the version found instead. */
export interface RequiredRelease {
  readonly minimumVersion: string;
  readonly version: string;
}

/** What an agent or the user reads when a provider cannot reach every folder of a project. */
export function unreachableFoldersReason(input: {
  readonly provider: string;
  readonly cwd: string;
  readonly folders: ReadonlyArray<string>;
  readonly requiredRelease?: RequiredRelease | undefined;
}): string {
  const limit = `Provider ${input.provider} cannot run in this project's folder: it is limited to its working directory ${input.cwd} and cannot reach ${listFolders(input.folders)}.`;
  const alternatives =
    "pass target.projectId of a single-folder project, or pick another provider.";
  if (input.requiredRelease === undefined) return `${limit} P${alternatives.slice(1)}`;
  const product = PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(input.provider)] ?? input.provider;
  const { minimumVersion, version } = input.requiredRelease;
  return `${limit} That needs ${product} ${minimumVersion} or newer; the version found is ${version}. Update ${product}, ${alternatives}`;
}

/** True when `folder` is `root` or below it, compared the way the platform compares paths. */
export function isInsideFolder(
  root: string,
  folder: string,
  path: Pick<NodePath.PlatformPath, "relative" | "isAbsolute" | "sep"> = NodePath,
): boolean {
  const relative = path.relative(root, folder);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export type ProjectFolderReach =
  | {
      readonly type: "reachable";
      readonly cwd: string;
      /** Set when the thread starts in the project folder rather than in its first repository. */
      readonly workspace?: ProviderAdapterV2RuntimeWorkspace;
    }
  | {
      readonly type: "unreachable";
      readonly cwd: string;
      readonly folders: ReadonlyArray<string>;
      readonly requiredRelease?: RequiredRelease;
    };

type FolderReachAdapter = Pick<ProviderAdapterV2["Service"], "supportsAdditionalDirectories">;

/** A task folder is the working directory as it is; its repositories must all sit inside it. */
export function taskFolderReach(input: {
  readonly cwd: string;
  readonly directories: ReadonlyArray<string>;
  readonly adapter: FolderReachAdapter | undefined;
}): ProjectFolderReach {
  const folders = input.directories.filter((directory) => !isInsideFolder(input.cwd, directory));
  return folders.length === 0 || input.adapter?.supportsAdditionalDirectories === true
    ? { type: "reachable", cwd: input.cwd }
    : { type: "unreachable", cwd: input.cwd, folders };
}

/**
 * Where a thread in the project folder runs, and whether its provider reaches every repository
 * from there. The one rule for starting a turn and for what `orchestrator_capabilities` reports.
 */
export function projectFolderReach(input: {
  readonly projectRoot: string;
  readonly repositories: readonly [ThreadRepository, ...ReadonlyArray<ThreadRepository>];
  readonly adapter: FolderReachAdapter | undefined;
  /** The provider's runtime version as its last status check found it. */
  readonly version: string | null | undefined;
}): ProjectFolderReach {
  const { projectRoot, repositories } = input;
  const first = repositories[0].root;
  // A thread that works from the first repository stays there: moving it would drop its
  // conversation and its rewind points.
  if (
    repositories.every((repository) => isInsideFolder(first, repository.root)) ||
    input.adapter?.supportsAdditionalDirectories === true
  ) {
    return { type: "reachable", cwd: first };
  }
  const outside = repositories
    .map((repository) => repository.root)
    .filter((root) => !isInsideFolder(projectRoot, root));
  if (outside.length > 0) {
    const refusal = { type: "unreachable", cwd: projectRoot, folders: outside } as const;
    const release = input.adapter?.supportsAdditionalDirectories;
    if (typeof release !== "object") return refusal;
    const version = input.version ?? "unknown";
    if (!release.includes(version)) {
      return { ...refusal, requiredRelease: { minimumVersion: release.minimumVersion, version } };
    }
  }
  return {
    type: "reachable",
    cwd: projectRoot,
    workspace: {
      folders: repositories.flatMap((repository) =>
        NodePath.relative(projectRoot, repository.root) === ""
          ? []
          : [
              {
                name: outside.includes(repository.root)
                  ? NodePath.basename(repository.root)
                  : repository.key,
                path: repository.root,
                isGitRepository: true,
              },
            ],
      ),
      extraRoots: outside,
    },
  };
}
