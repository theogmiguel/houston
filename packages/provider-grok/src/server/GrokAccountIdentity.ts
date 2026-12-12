import type { ProviderInstanceEnvironment } from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { mergeProviderInstanceEnvironment } from "@houston-app/provider-core/server/instanceEnvironment";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readGrokCredential } from "./usageLimits.ts";

/**
 * Grok's account, from its local credentials file and only when the auth mode is not an API
 * key. Reading the file makes no network request.
 */
export const readGrokAccountIdentity = Effect.fn("GrokAccountIdentity.read")(function* (input: {
  readonly environment: ProviderInstanceEnvironment;
}): Effect.fn.Return<
  ProviderAccountIdentity | undefined,
  never,
  FileSystem.FileSystem | Path.Path
> {
  const environment = yield* mergeProviderInstanceEnvironment(input.environment, {});
  const credential = yield* readGrokCredential(environment).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const email = credential?.email?.trim();
  if (!email) return undefined;
  return { id: providerAccountId(`grok:email:${email.toLowerCase()}`), email };
});
