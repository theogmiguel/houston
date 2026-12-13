import type { ProviderInstanceEnvironment, ServerProviderAuth } from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { mergeProviderInstanceEnvironment } from "@houston-app/provider-core/server/instanceEnvironment";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readGrokCredential } from "./usageLimits.ts";

/**
 * Grok's account, from its local credentials file and only when the probe reports a signed-in
 * account whose auth mode is not an API key. Reading the file makes no network request.
 */
export const readGrokAccountIdentity = Effect.fn("GrokAccountIdentity.read")(function* (input: {
  readonly auth: ServerProviderAuth;
  readonly environment: ProviderInstanceEnvironment;
}): Effect.fn.Return<
  ProviderAccountIdentity | undefined,
  never,
  FileSystem.FileSystem | Path.Path
> {
  if (input.auth.status !== "authenticated") return undefined;
  // The CLI runs with the host environment too; a host XAI_API_KEY selects API-key mode.
  const environment = yield* mergeProviderInstanceEnvironment(
    input.environment,
    yield* HostProcess.Environment,
  );
  const credential = yield* readGrokCredential(environment).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const email = credential?.email?.trim();
  if (!email) return undefined;
  return { id: providerAccountId(`grok:email:${email.toLowerCase()}`), email };
});
