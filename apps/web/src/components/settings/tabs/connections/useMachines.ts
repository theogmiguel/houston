import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_SERVER_SETTINGS, type EnvironmentId } from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { agentToolsStatus } from "../../../../state/agentTools";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../../../state/environments";
import { INFERENCE_SERVERS_EMPTY_INPUT, inferenceServers } from "../../../../state/inference";
import { issueTrackerEnvironment } from "../../../../state/issueTrackers";
import { formatEnvironmentQueryError } from "../../../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../../../state/server";
import { sourceControlEnvironment } from "../../../../state/sourceControl";
import { isProviderSettingsEnvironmentAvailable } from "../../ProviderSettingsPanel.logic";
import type { MachineSnapshot } from "./connectionsModel";

const value = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | null =>
  AsyncResult.getOrElse(result, () => null);
const failure = <A, E>(result: AsyncResult.AsyncResult<A, E>): string | null =>
  result._tag === "Failure" && !Cause.hasInterruptsOnly(result.cause)
    ? formatEnvironmentQueryError(result.cause)
    : null;

const snapshotsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const ids = JSON.parse(key) as ReadonlyArray<EnvironmentId>;
    return new Map(
      ids.map((environmentId): readonly [EnvironmentId, MachineSnapshot] => {
        const mcp = get(agentToolsStatus({ environmentId, input: {} }));
        const discovery = get(sourceControlEnvironment.discovery({ environmentId, input: {} }));
        const trackers = get(issueTrackerEnvironment.connections({ environmentId, input: {} }));
        const inference = get(
          inferenceServers({ environmentId, input: INFERENCE_SERVERS_EMPTY_INPUT }),
        );
        return [
          environmentId,
          {
            settings:
              get(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS,
            providers: get(providersIgnoringCheckedAtAtom(environmentId)),
            mcpStatus: value(mcp)?.servers ?? null,
            mcpStatusError: failure(mcp),
            sourceControl: value(discovery)?.sourceControlProviders ?? null,
            sourceControlError: failure(discovery),
            trackers: value(trackers)?.trackers ?? (failure(trackers) === null ? null : []),
            inference: value(inference)?.servers ?? (failure(inference) === null ? null : []),
          },
        ];
      }),
    );
  }).pipe(Atom.withLabel(`web-connections-machines:${key}`)),
);

export interface Machine {
  readonly environment: EnvironmentPresentation;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly primary: boolean;
  /** `loading` is still connecting for the first time; `offline` cannot be asked anything. */
  readonly state: "ready" | "loading" | "offline";
  readonly snapshot: MachineSnapshot | null;
}

/** Every machine, this one first, with what each connected one reports. */
export function useMachines(): ReadonlyArray<Machine> {
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const listed = environments.toSorted(
    (left, right) =>
      Number(right.environmentId === primaryEnvironmentId) -
      Number(left.environmentId === primaryEnvironmentId),
  );
  const connected = listed.filter((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  );
  const snapshots = useAtomValue(
    snapshotsAtom(JSON.stringify(connected.map((environment) => environment.environmentId))),
  );
  return listed.map((environment) => {
    const snapshot = snapshots.get(environment.environmentId) ?? null;
    const phase = environment.connection.phase;
    return {
      environment,
      environmentId: environment.environmentId,
      label: environment.label,
      primary: environment.environmentId === primaryEnvironmentId,
      snapshot,
      state:
        snapshot !== null
          ? "ready"
          : phase === "connecting" || phase === "connected"
            ? "loading"
            : "offline",
    };
  });
}
