import * as Option from "effect/Option";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";

import { homeUserNameFromPath, type MaskIdentity } from "./maskText";

/**
 * The names this client already knows for the signed-in user: the OS account behind each
 * server's home path, each provider's signed-in e-mail, and the source-control logins. Reads
 * only data already in the client; `enabled` false also stops the source-control lookup.
 */
export function usePrivacyIdentity(enabled: boolean): MaskIdentity {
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

  // Keyed by the sorted names, so a state push that changes none keeps the masker and its memo.
  const key = JSON.stringify([...names].toSorted());
  return { accountNames: JSON.parse(key) as string[] };
}
