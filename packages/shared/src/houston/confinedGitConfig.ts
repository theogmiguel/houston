/**
 * Command-scope overrides that keep the user's own git configuration from reaching past the
 * checkout a Houston git command acts on. They reach the processes git starts too: no other
 * branch, hook, tag, submodule or program.
 */
export const CONFINED_GIT_CONFIG: ReadonlyArray<readonly [string, string]> = [
  ["rebase.updateRefs", "false"],
  ["core.hooksPath", "/dev/null"],
  ["commit.gpgSign", "false"],
  ["rerere.enabled", "false"],
  ["submodule.recurse", "false"],
  ["fetch.recurseSubmodules", "false"],
  ["push.followTags", "false"],
  ["push.recurseSubmodules", "no"],
  ["push.gpgSign", "false"],
  ["core.fsmonitor", "false"],
];
