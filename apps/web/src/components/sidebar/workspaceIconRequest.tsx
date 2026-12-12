import type { HoustonLayoutWorkspaceIcon } from "@houston-app/contracts/houston/layoutWorkspaces";
import { lazy, Suspense, useEffect } from "react";
import { create } from "zustand";

import { translateCurrent } from "~/i18n/locale";

import { toastManager } from "../ui/toast";

/** Dismissed: null. Saved: the icon, or null in `icon` when it was removed. */
export type WorkspaceIconChoice = { readonly icon: HoustonLayoutWorkspaceIcon | null } | null;

// The picker brings every Lucide icon, so it loads on the first request, not with the app. A
// failed load is forgotten, so the next request tries again.
let dialogModule: Promise<typeof import("./WorkspaceIconDialog")> | null = null;
const loadDialog = () =>
  (dialogModule ??= import("./WorkspaceIconDialog").catch((error: unknown) => {
    dialogModule = null;
    throw error;
  }));
const WorkspaceIconDialog = lazy(loadDialog);

type Request = {
  readonly current: HoustonLayoutWorkspaceIcon | null;
  readonly workspaceName: string;
  readonly resolve: (choice: WorkspaceIconChoice) => void;
};
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/**
 * Picks a workspace's icon; a monogram starts from the workspace name's initials. When the picker
 * cannot load, a toast says why and the request resolves as dismissed.
 */
export async function requestWorkspaceIcon(
  current: HoustonLayoutWorkspaceIcon | null,
  workspaceName: string,
): Promise<WorkspaceIconChoice> {
  try {
    await loadDialog();
  } catch (error) {
    toastManager.add({
      type: "error",
      title: translateCurrent("Could not open the workspace icon picker"),
      description: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) =>
    useRequest.setState({ request: { current, workspaceName, resolve } }),
  );
}

function finish(choice: WorkspaceIconChoice) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  request?.resolve(choice);
}

export function WorkspaceIconDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- resolves a pending icon pick with null when the host unmounts
  useEffect(() => () => finish(null), []);
  return request ? (
    <Suspense fallback={null}>
      <WorkspaceIconDialog
        current={request.current}
        workspaceName={request.workspaceName}
        finish={finish}
      />
    </Suspense>
  ) : null;
}
