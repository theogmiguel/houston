import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";

/** What hiding a thread's companions took off screen, so showing them again restores just that. */
export interface HiddenCompanions {
  readonly panel: boolean;
  readonly terminal: boolean;
  /** Side-pane surfaces hidden on their own, while the rest of the pane stayed where it was. */
  readonly surfaceIds?: readonly string[];
}

interface HiddenCompanionsState {
  readonly byThreadKey: Record<string, HiddenCompanions>;
  /** Adds to what is already remembered for the thread. */
  remember: (threadKey: string, hidden: HiddenCompanions) => void;
  /** What the thread had hidden, forgotten as it is returned. */
  take: (threadKey: string) => HiddenCompanions | null;
  /** Stops holding one surface back, as when the user asks for it while its chat is away. */
  forgetSurface: (threadKey: string, surfaceId: string) => void;
}

function withSurfaceIds(
  hidden: { panel: boolean; terminal: boolean },
  surfaceIds: readonly string[],
): HiddenCompanions {
  return surfaceIds.length > 0 ? { ...hidden, surfaceIds } : hidden;
}

export const HIDDEN_COMPANIONS_STORAGE_KEY = "houston:layout-hidden-companions:v1";

export function migratePersistedHiddenCompanions(persisted: unknown): {
  byThreadKey: Record<string, HiddenCompanions>;
} {
  const raw =
    persisted && typeof persisted === "object" && "byThreadKey" in persisted
      ? persisted.byThreadKey
      : null;
  if (!raw || typeof raw !== "object") return { byThreadKey: {} };
  return {
    byThreadKey: Object.fromEntries(
      Object.entries(raw).flatMap(([threadKey, value]) => {
        if (!value || typeof value !== "object") return [];
        const panel = "panel" in value && value.panel === true;
        const terminal = "terminal" in value && value.terminal === true;
        const surfaceIds =
          "surfaceIds" in value && Array.isArray(value.surfaceIds)
            ? value.surfaceIds.filter((id: unknown): id is string => typeof id === "string")
            : [];
        return panel || terminal || surfaceIds.length > 0
          ? [[threadKey, withSurfaceIds({ panel, terminal }, surfaceIds)]]
          : [];
      }),
    ),
  };
}

/**
 * Threads whose companions followed their chat off screen. Kept with the other per-thread surface
 * state so a reload still brings them back with the thread.
 */
export const useHiddenCompanionsStore = create<HiddenCompanionsState>()(
  persist(
    (set, get) => ({
      byThreadKey: {},
      remember: (threadKey, hidden) =>
        set((state) => {
          const known = state.byThreadKey[threadKey];
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: withSurfaceIds(
                {
                  panel: hidden.panel || known?.panel === true,
                  terminal: hidden.terminal || known?.terminal === true,
                },
                [...new Set([...(known?.surfaceIds ?? []), ...(hidden.surfaceIds ?? [])])],
              ),
            },
          };
        }),
      take: (threadKey) => {
        const hidden = get().byThreadKey[threadKey];
        if (!hidden) return null;
        const { [threadKey]: _taken, ...rest } = get().byThreadKey;
        set({ byThreadKey: rest });
        return hidden;
      },
      forgetSurface: (threadKey, surfaceId) =>
        set((state) => {
          const known = state.byThreadKey[threadKey];
          if (!known?.surfaceIds?.includes(surfaceId)) return state;
          const surfaceIds = known.surfaceIds.filter((id) => id !== surfaceId);
          const { [threadKey]: _known, ...rest } = state.byThreadKey;
          const { surfaceIds: _ids, ...flags } = known;
          return {
            byThreadKey:
              surfaceIds.length > 0 || known.panel || known.terminal
                ? { ...rest, [threadKey]: withSurfaceIds(flags, surfaceIds) }
                : rest,
          };
        }),
    }),
    {
      name: HIDDEN_COMPANIONS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ byThreadKey: state.byThreadKey }),
      migrate: migratePersistedHiddenCompanions,
    },
  ),
);
