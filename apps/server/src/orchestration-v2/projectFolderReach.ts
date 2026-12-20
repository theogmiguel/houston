const MAX_LISTED_FOLDERS = 5;

/** What an agent or the user reads when a provider cannot reach every folder of a project. */
export function unreachableFoldersReason(input: {
  readonly provider: string;
  readonly cwd: string;
  readonly folders: ReadonlyArray<string>;
}): string {
  const hidden = input.folders.length - MAX_LISTED_FOLDERS;
  const listed = input.folders.slice(0, MAX_LISTED_FOLDERS).join(", ");
  const folders = hidden > 0 ? `${listed} and ${hidden} more` : listed;
  return `Provider ${input.provider} cannot run in this project's folder: it is limited to its working directory ${input.cwd} and cannot reach ${folders}. Pass target.projectId of a single-folder project, or pick another provider.`;
}
