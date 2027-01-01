/**
 * What a thread is told after its missing worktree folder was made again. The new
 * folder looks like the old one, so without this the loss of its work goes unseen.
 */
export type RecreatedFrom =
  | { readonly kind: "branch" }
  | { readonly kind: "pushed" }
  /** `baseRefName` is absent when the branch starts at the project's current commit. */
  | { readonly kind: "base"; readonly baseRefName: string | undefined };

const REF_PREFIXES = ["refs/heads/", "refs/remotes/"];

const baseName = (refName: string | undefined): string => {
  if (refName === undefined) return "the project's HEAD";
  const prefix = REF_PREFIXES.find((candidate) => refName.startsWith(candidate));
  return `'${prefix === undefined ? refName : refName.slice(prefix.length)}'`;
};

/** The row shows `message` cut to one line, so what is lost comes first. */
export function recreatedWorktreeNotice(input: {
  readonly branch: string;
  readonly from: RecreatedFrom;
  readonly commitSha: string | undefined;
}): { readonly title: string; readonly message: string } {
  const { branch, from } = input;
  const at = input.commitSha === undefined ? "" : ` at ${input.commitSha.slice(0, 9)}`;
  switch (from.kind) {
    case "branch":
      return {
        title: "Uncommitted work is not here",
        message: `Uncommitted work is not here: the missing worktree was made again from '${branch}'${at}.`,
      };
    case "pushed":
      return {
        title: "Unpushed work is not here",
        message: `Unpushed work is not here: the worktree and branch were missing, and were made again from 'origin/${branch}'${at}.`,
      };
    case "base":
      return {
        title: "Earlier work may be missing",
        message: `Earlier work may be missing: the worktree and branch were gone. New '${branch}' starts from ${baseName(from.baseRefName)}${at}.`,
      };
  }
}

/**
 * The folders `git worktree list --porcelain -z` names for `branch`. A locked one
 * is one the user said may be away.
 */
export function branchWorktrees(
  porcelain: string,
  branch: string,
): ReadonlyArray<{ readonly path: string; readonly locked: boolean }> {
  return porcelain.split("\0\0").flatMap((record) => {
    const fields = record.split("\0");
    const folder = fields.find((field) => field.startsWith("worktree "));
    if (folder === undefined || !fields.includes(`branch refs/heads/${branch}`)) return [];
    const locked = fields.some((field) => field === "locked" || field.startsWith("locked "));
    return [{ path: folder.slice("worktree ".length), locked }];
  });
}
