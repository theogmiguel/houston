// Git environments confined by the one list of command-scope overrides; the merge queue and pull
// share it.
import { CONFINED_GIT_CONFIG } from "@houston-app/shared/houston/confinedGitConfig";

import * as VcsProcess from "../vcs/VcsProcess.ts";

/** `env` plus `extra` and `CONFINED_GIT_CONFIG` appended after any inherited git config. */
export const confinedGitEnv = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  extra: ReadonlyArray<readonly [string, string]> = [],
): NodeJS.ProcessEnv => {
  const next: NodeJS.ProcessEnv = { ...env };
  for (const [key, value] of [...extra, ...CONFINED_GIT_CONFIG]) {
    Object.assign(next, VcsProcess.gitConfigEnv(next, key, value, platform));
  }
  return next;
};
