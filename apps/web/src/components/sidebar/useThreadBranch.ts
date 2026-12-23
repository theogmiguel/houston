import { scopeProjectRef } from "@houston-app/client-runtime/environment";
import type { EnvironmentThreadShell } from "@houston-app/client-runtime/state/models";

import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";

/** Branch names every checkout is assumed to treat as the project's default. */
const CONVENTIONAL_DEFAULT_BRANCHES: ReadonlySet<string> = new Set(["main", "master"]);

/** The branch a thread recorded, else the one its checkout (worktree or project folder) has now. */
export function useThreadBranch(thread: EnvironmentThreadShell | null): {
  name: string | null;
  isDefault: boolean;
} {
  const readsCheckout = thread !== null && thread.branch === null;
  const project = useProject(
    readsCheckout && thread.worktreePath === null
      ? scopeProjectRef(thread.environmentId, thread.projectId)
      : null,
  );
  const cwd = thread?.worktreePath ?? project?.workspaceRoot ?? null;
  const status = useEnvironmentQuery(
    readsCheckout && cwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          // The row shows the branch name and whether it is the default, both local reads.
          input: { cwd, includeRemote: false },
        })
      : null,
  );
  const name = thread?.branch ?? status.data?.refName ?? null;
  const conventional = name !== null && CONVENTIONAL_DEFAULT_BRANCHES.has(name);
  return {
    name,
    isDefault:
      (thread?.branch ?? null) === null
        ? (status.data?.isDefaultRef ?? conventional)
        : conventional,
  };
}
