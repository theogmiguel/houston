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
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";

const ENTRY_PREFIX = "workflow-hook-";
// The ids of the hooks that have an entry, kept in the store itself so a hook that goes away is
// found even after a restart: entries are named by digest, so they cannot be listed by id.
const INDEX_ENTRY = `${ENTRY_PREFIX}index`;
// 128 bits of the digest name an entry: enough that two hooks never share one by chance.
const ENTRY_DIGEST_CHARS = 32;

const Index = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeIndex = Schema.decodeUnknownOption(Index);
const encodeIndex = Schema.encodeSync(Index);

export class WorkflowHookTokens extends Context.Service<
  WorkflowHookTokens,
  {
    /** The hook's token: the one kept for it, or `fresh` from now on. */
    readonly token: (
      hookId: string,
      fresh: string,
    ) => Effect.Effect<string, HoustonSecrets.SecretStoreUnavailable>;
    /**
     * Deletes the entry of every hook that has one and is not in `hookIds`: a hook that is gone
     * leaves no token behind, and one that comes back gets a new URL.
     */
    readonly retain: (
      hookIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, HoustonSecrets.SecretStoreUnavailable>;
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
    const nameOf = (hookId: string) =>
      entryName(hookId).pipe(Effect.provideService(Digest.Digest, digest));
    const readIndex = Effect.gen(function* () {
      const kept = yield* secrets.get(INDEX_ENTRY);
      // An index that cannot be read lists nothing; the next write replaces it.
      return Option.isNone(kept)
        ? ([] as ReadonlyArray<string>)
        : Option.getOrElse(decodeIndex(Redacted.value(kept.value)), () => []);
    });
    const writeIndex = (ids: ReadonlyArray<string>) =>
      ids.length === 0
        ? secrets.remove(INDEX_ENTRY)
        : secrets.set(INDEX_ENTRY, Redacted.make(encodeIndex(ids)));
    return WorkflowHookTokens.of({
      token: Effect.fn("WorkflowHookTokens.token")(function* (hookId, fresh) {
        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const name = yield* nameOf(hookId);
            const kept = yield* secrets.get(name);
            const token = Option.isSome(kept) ? Redacted.value(kept.value) : fresh;
            if (Option.isNone(kept)) yield* secrets.set(name, Redacted.make(fresh));
            const indexed = yield* readIndex;
            if (!indexed.includes(hookId)) yield* writeIndex([...indexed, hookId]);
            return token;
          }),
        );
      }),
      retain: Effect.fn("WorkflowHookTokens.retain")(function* (hookIds) {
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const indexed = yield* readIndex;
            const gone = indexed.filter((id) => !hookIds.includes(id));
            if (gone.length === 0) return;
            for (const id of gone) yield* secrets.remove(yield* nameOf(id));
            yield* writeIndex(indexed.filter((id) => hookIds.includes(id)));
          }),
        );
      }),
    });
  }),
);
