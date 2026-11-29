import { createBotEnvironmentAtoms } from "@houston-app/client-runtime/state/bots";
import type { EnvironmentId } from "@houston-app/contracts";
import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export const botEnvironment = createBotEnvironmentAtoms(connectionAtomRuntime);

export interface EnvironmentBot {
  readonly environmentId: EnvironmentId;
  readonly bot: HoustonBot;
}

/** One environment's bots and switch, live. */
export function useBots(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : botEnvironment.list({ environmentId, input: {} }),
  );
}

export function useBotRevisions(
  environmentId: EnvironmentId | null,
  botId: string | null,
  before?: number | null,
) {
  return useEnvironmentQuery(
    environmentId === null || botId === null
      ? null
      : botEnvironment.revisions({
          environmentId,
          input: before === undefined || before === null ? { botId } : { botId, before },
        }),
  );
}

export function useBotRuns(environmentId: EnvironmentId | null, botId: string | null) {
  return useEnvironmentQuery(
    environmentId === null || botId === null
      ? null
      : botEnvironment.runsList({ environmentId, input: { botId } }),
  );
}

const botsOfEnvironmentsFamily = Atom.family((key: string) =>
  Atom.make((get): ReadonlyArray<EnvironmentBot> => {
    const environmentIds = JSON.parse(key) as ReadonlyArray<EnvironmentId>;
    return environmentIds.flatMap((environmentId) => {
      const result = get(botEnvironment.list({ environmentId, input: {} }));
      const snapshot = Option.getOrNull(AsyncResult.value(result));
      if (snapshot === null || snapshot.state !== "on") return [];
      return snapshot.bots.map((bot) => ({ environmentId, bot }));
    });
  }).pipe(Atom.withLabel(`web-bots:environments:${key}`)),
);

const NO_ENVIRONMENT_BOTS: Atom.Atom<ReadonlyArray<EnvironmentBot>> = Atom.make(
  [] as ReadonlyArray<EnvironmentBot>,
).pipe(Atom.withLabel("web-bots:environments:none"));

/** Bots of every environment that has Labs ▸ Bots on, for the quick composer. */
export function useBotsOfEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<EnvironmentBot> {
  const key = JSON.stringify(environmentIds);
  return useAtomValue(
    environmentIds.length === 0 ? NO_ENVIRONMENT_BOTS : botsOfEnvironmentsFamily(key),
  );
}
