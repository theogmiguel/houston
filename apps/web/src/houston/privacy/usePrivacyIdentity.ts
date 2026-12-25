import * as Option from "effect/Option";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";

import { homeUserNameFromPath } from "./maskText";

/**
 * The signed-in user's known names (OS account, provider e-mails, source-control logins) as a
 * sorted JSON array, read only from client data; `enabled` false stops the source-control lookup.
 * A string, so callers memoize on its value rather than on a fresh array each store push.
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
