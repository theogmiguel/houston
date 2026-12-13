// The secret half of each workflow webhook's URL lives in the secret store, never in the database,
// a log or a list. A hook's entry is named by a digest of its id, so the id's own characters never
// reach a file name.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";

import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";

const ENTRY_PREFIX = "workflow-hook-";
// 128 bits of the digest name an entry: enough that two hooks never share one by chance.
const ENTRY_DIGEST_CHARS = 32;

export class WorkflowHookTokens extends Context.Service<
  WorkflowHookTokens,
  {
    /** The hook's token: the one kept for it, or `fresh` from now on. */
    readonly token: (
      hookId: string,
      fresh: string,
    ) => Effect.Effect<string, HoustonSecrets.SecretStoreUnavailable>;
  }
>()("@houston-app/cli/houston/workflows/hookTokens/WorkflowHookTokens") {}

export const entryName = Effect.fn("WorkflowHookTokens.entryName")(function* (hookId: string) {
  const digest = yield* Digest.Digest;
  const hash = yield* digest
    .digest(Digest.sha256, new TextEncoder().encode(hookId))
    .pipe(Effect.orDie);
  return `${ENTRY_PREFIX}${Hex.encode(hash).slice(0, ENTRY_DIGEST_CHARS)}`;
});

export const layer = Layer.effect(
  WorkflowHookTokens,
  Effect.gen(function* () {
    const secrets = yield* HoustonSecrets.HoustonSecrets;
    const digest = yield* Digest.Digest;
    // One reader at a time, so two looks at a new hook do not each keep a token of their own.
    const lock = yield* Semaphore.make(1);
    return WorkflowHookTokens.of({
      token: Effect.fn("WorkflowHookTokens.token")(function* (hookId, fresh) {
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const name = yield* entryName(hookId).pipe(
              Effect.provideService(Digest.Digest, digest),
            );
            const kept = yield* secrets.get(name);
            if (Option.isSome(kept)) return Redacted.value(kept.value);
            yield* secrets.set(name, Redacted.make(fresh));
            return fresh;
          }),
        );
      }),
    });
  }),
);
