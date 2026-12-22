import { create } from "zustand";

import { useThemeEditorStore } from "./themeEditorStore";

/** Whether the "edit on screen" theme panel is docked beside the threads. */
export const useThemeDockStore = create<{
  open: boolean;
  openDock: () => void;
  closeDock: () => void;
}>((set) => ({
  open: false,
  // The editor paints its own draft, so the two cannot preview at once.
  openDock: () => {
    useThemeEditorStore.getState().closeThemeEditor();
    set({ open: true });
  },
  closeDock: () => set({ open: false }),
}));
