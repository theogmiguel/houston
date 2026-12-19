import * as Option from "effect/Option";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";

import { homeUserNameFromPath } from "./maskText";

/**
 * The names this client already knows for the signed-in user, as a JSON array of the sorted
 * names: the OS account behind each server's home path, each provider's signed-in e-mail, and
 * the source-control logins. Reads only data already in the client; `enabled` false also stops
 * the source-control lookup.
 *
 * Returns the string rather than the parsed names so a caller memoizes on its value: a state push
 * that changes no name hands back an equal string, where a parsed array would be a new identity
 * on every render that rebuilt the stores it was read from.
 */
export function usePrivacyIdentityKey(enabled: boolean): string {
  const serverConfigs = useServerConfigs();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const discovery = useEnvironmentQuery(
    !enabled || primaryEnvironmentId === null
      ? null
      : sourceControlEnvironment.discovery({ environmentId: primaryEnvironmentId, input: {} }),
  );

  const names = new Set<string>();
  for (const config of serverConfigs.values()) {
    for (const path of [config.cwd, config.keybindingsConfigPath]) {
      const user = homeUserNameFromPath(path);
      if (user !== null) names.add(user);
    }
  }
  for (const providers of providersByEnvironment.values()) {
    for (const provider of providers) {
      if (provider.auth.email !== undefined) names.add(provider.auth.email);
    }
  }
  for (const item of discovery.data?.sourceControlProviders ?? []) {
    const account = Option.getOrNull(item.auth.account);
    if (account !== null) names.add(account);
    for (const entry of item.auth.accounts ?? []) names.add(entry.account);
  }

  return JSON.stringify([...names].toSorted());
}
