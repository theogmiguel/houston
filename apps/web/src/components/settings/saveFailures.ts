import { createContext, useContext, useState } from "react";

/** A write that did not reach every machine, kept until the same setting is written again. */
export interface SaveFailure {
  /** Setting keys and dotted paths the write touched. */
  readonly paths: readonly string[];
  readonly message: string;
  readonly retry: () => void;
}

interface SaveFailureStore {
  readonly failures: readonly SaveFailure[];
  readonly report: (failure: SaveFailure) => void;
  readonly clear: (paths: readonly string[]) => void;
}

/** Null where rows do not show failures themselves, so the write reports with a toast. */
export const SaveFailuresContext = createContext<SaveFailureStore | null>(null);

export function useSaveFailureStore(scopeKey: string): SaveFailureStore {
  const [state, setState] = useState<{ key: string; failures: readonly SaveFailure[] }>({
    key: scopeKey,
    failures: [],
  });
  const failures = state.key === scopeKey ? state.failures : [];
  const without = (all: readonly SaveFailure[], paths: readonly string[]) =>
    all.filter((failure) => !failure.paths.some((path) => paths.includes(path)));
  return {
    failures,
    report: (failure) =>
      setState((current) => ({
        key: scopeKey,
        failures: [
          ...without(current.key === scopeKey ? current.failures : [], failure.paths),
          failure,
        ],
      })),
    clear: (paths) =>
      setState((current) => ({ ...current, failures: without(current.failures, paths) })),
  };
}

export function useSaveFailure(paths: readonly string[]): SaveFailure | undefined {
  const store = useContext(SaveFailuresContext);
  return store?.failures.find((failure) => failure.paths.some((path) => paths.includes(path)));
}

/** What a settings patch writes, as the keys and paths a row declares. */
export function settingPatchPaths(patch: object): string[] {
  return Object.entries(patch).flatMap(([key, value]) => {
    // A project's own cleanup rules are the machine rules a row declares, under another key.
    const rules =
      key === "worktreeCleanup" ? (value as { rules?: object } | null)?.rules : undefined;
    if (rules) return Object.keys(rules).map((rule) => `storageCleanup.${rule}`);
    if (key === "storageCleanup")
      return Object.keys(value as object).map((rule) => `storageCleanup.${rule}`);
    return [key];
  });
}
