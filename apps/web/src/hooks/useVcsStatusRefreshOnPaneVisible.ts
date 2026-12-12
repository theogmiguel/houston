import type { EnvironmentId } from "@houston-app/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";

/** One in-flight re-read per checkout, so a pane's surfaces showing together share one
 * `refreshStatus`. Cleared on settle so the next show re-reads again. */
const inFlightRefreshByCheckout = new Map<string, Promise<unknown>>();

/**
 * Off screen the remote poller stops and resubscribing serves the cached remote part,
 * stale for a full fetch interval. Re-read remotely on each hidden-to-visible transition.
 */
export function useVcsStatusRefreshOnPaneVisible(
  paneVisible: boolean,
  environmentId: EnvironmentId | null,
  cwd: string | null,
): void {
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, {
    reportFailure: false,
  });
  const refreshOnShow = useEffectEvent(
    (target: { readonly environmentId: EnvironmentId; readonly cwd: string }) => {
      const key = `${target.environmentId}:${target.cwd}`;
      if (inFlightRefreshByCheckout.has(key)) {
        return;
      }
      const refresh = refreshStatus({
        environmentId: target.environmentId,
        input: { cwd: target.cwd },
      });
      inFlightRefreshByCheckout.set(key, refresh);
      const clearInFlight = () => {
        if (inFlightRefreshByCheckout.get(key) === refresh) {
          inFlightRefreshByCheckout.delete(key);
        }
      };
      void refresh.then(clearInFlight, clearInFlight);
    },
  );
  const wasVisibleRef = useRef(paneVisible);

  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- a pane becoming visible must re-read the remote status its local-only subscription stopped polling while hidden
  useEffect(() => {
    const becameVisible = paneVisible && !wasVisibleRef.current;
    wasVisibleRef.current = paneVisible;
    if (becameVisible && environmentId !== null && cwd !== null) {
      refreshOnShow({ environmentId, cwd });
    }
  }, [cwd, environmentId, paneVisible]);
}
