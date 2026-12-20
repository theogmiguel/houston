import {
  mapAtomCommandResult,
  type AtomCommandResult,
} from "@houston-app/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@houston-app/contracts";

import type { BrowserSettingsReadError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { holdLayoutSurfacePlacement } from "~/layout/surfaceSync";
import { useRightPanelStore } from "~/rightPanelStore";

import { openPreviewSession } from "./openPreviewSession";

export async function addBrowserSurface<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly profileId?: string | undefined;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const place = holdLayoutSurfacePlacement(input.threadRef);
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
  });
  return mapAtomCommandResult(result, (snapshot) => {
    place(() => useRightPanelStore.getState().openBrowser(input.threadRef, snapshot.tabId));
  });
}
