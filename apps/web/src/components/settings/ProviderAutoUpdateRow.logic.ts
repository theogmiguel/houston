import type { ServerProviderAutoUpdateState } from "@houston-app/contracts";

export const AUTO_UPDATE_DEFAULT_DESCRIPTION =
  "Installs new versions of this CLI when no run is using the provider.";

/** The all-providers switch does nothing while update checks are off, so it cannot be flipped then. */
export function isAutoUpdateAllLocked(settings: {
  readonly enableProviderUpdateChecks: boolean;
}): boolean {
  return !settings.enableProviderUpdateChecks;
}

export interface AutoUpdateFailureDetail {
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly stderrTail: string | null;
}

export interface AutoUpdatePresentation {
  readonly checked: boolean;
  /** Why the switch cannot be flipped here; null when it can. */
  readonly lock: "all-providers" | "unsupported" | null;
  readonly description: string;
  /** Shown beside the last-checked time; null before the first check. */
  readonly result: string | null;
  readonly failure: AutoUpdateFailureDetail | null;
}

export function describeAutoUpdate(input: {
  readonly refusal: string | undefined;
  readonly allProviders: boolean;
  readonly instanceEnabled: boolean;
  readonly state: ServerProviderAutoUpdateState | undefined;
}): AutoUpdatePresentation {
  if (input.refusal !== undefined) {
    return {
      checked: false,
      lock: "unsupported",
      description: input.refusal,
      result: null,
      failure: null,
    };
  }
  const state = input.state;
  return {
    checked: input.allProviders || input.instanceEnabled,
    lock: input.allProviders ? "all-providers" : null,
    description: input.allProviders
      ? "On for every provider in Maintenance settings."
      : AUTO_UPDATE_DEFAULT_DESCRIPTION,
    result: state?.message ?? null,
    failure:
      state?.outcome === "failed"
        ? {
            command: state.command ?? null,
            exitCode: state.exitCode ?? null,
            stderrTail: state.stderrTail ?? null,
          }
        : null,
  };
}
