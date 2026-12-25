import { AuthTerminalOperateScope, type ScopedThreadRef } from "@houston-app/contracts";
import { getTerminalLabel } from "@houston-app/shared/terminalLabels";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { readEnvironmentScope } from "../state/session";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { THREAD_TERMINAL_SURFACE_ID } from "./layoutModel";

/**
 * Labels of the terminals that closing a surface ends, or none when no shell ends: the caller
 * cannot operate terminals, or the surface holds none.
 */
export function readSurfaceTerminalLabels(
  threadRef: ScopedThreadRef,
  surfaceId: string,
): readonly string[] {
  if (!readEnvironmentScope(threadRef.environmentId, AuthTerminalOperateScope)) return [];
  if (surfaceId === THREAD_TERMINAL_SURFACE_ID) {
    const { terminalIds } = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    );
    return terminalIds.map(getTerminalLabel);
  }
  const surface = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  ).surfaces.find((candidate) => candidate.id === surfaceId);
  if (surface?.kind !== "terminal") return [];
  return surface.terminalIds.length > 0 ? surface.terminalIds.map(getTerminalLabel) : ["Terminal"];
}
