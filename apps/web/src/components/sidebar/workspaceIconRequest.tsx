import type { HoustonLayoutWorkspaceIcon } from "@houston-app/contracts/houston/layoutWorkspaces";
import { lazy, Suspense, useEffect } from "react";
import { create } from "zustand";

/** Dismissed: null. Saved: the icon, or null in `icon` when it was removed. */
export type WorkspaceIconChoice = { readonly icon: HoustonLayoutWorkspaceIcon | null } | null;

// The picker brings every Lucide icon, so it loads on the first request, not with the app.
const WorkspaceIconDialog = lazy(() => import("./WorkspaceIconDialog"));

type Request = {
  readonly current: HoustonLayoutWorkspaceIcon | null;
  readonly workspaceName: string;
  readonly resolve: (choice: WorkspaceIconChoice) => void;
};
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/** Picks a workspace's icon; a monogram starts from the workspace name's initials. */
export function requestWorkspaceIcon(
  current: HoustonLayoutWorkspaceIcon | null,
  workspaceName: string,
): Promise<WorkspaceIconChoice> {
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
