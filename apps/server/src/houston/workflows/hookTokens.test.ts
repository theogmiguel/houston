import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";
import * as HookTokens from "./hookTokens.ts";

const build = (memory: HoustonSecrets.MemorySecrets) =>
  HookTokens.layer.pipe(
    Layer.provide(Layer.mergeAll(HoustonSecrets.layerMemory(memory), NodeCrypto.layer)),
  );

it.effect("a hook keeps the token it first got, in the secret store under a digest of its id", () =>
  Effect.gen(function* () {
    const memory = HoustonSecrets.makeMemory();
    yield* Effect.gen(function* () {
      const tokens = yield* HookTokens.WorkflowHookTokens;
      assert.equal(yield* tokens.token("wf-inbound.push", "first"), "first");
      assert.equal(yield* tokens.token("wf-inbound.push", "second"), "first");
      assert.equal(yield* tokens.token("wf-other.push", "third"), "third");
    }).pipe(Effect.provide(build(memory)));
    const names = [...memory.entries.keys()];
    assert.lengthOf(names, 2);
    for (const name of names) {
      assert.match(name, /^workflow-hook-[0-9a-f]{32}$/);
      assert.notInclude(name, "inbound");
    }
  }),
);

it.effect("a secret store that cannot be read fails the hook without leaking the token", () =>
  Effect.gen(function* () {
    const memory = HoustonSecrets.makeMemory();
    memory.failWith = "keyring locked";
    const failure = yield* Effect.flip(
      Effect.gen(function* () {
        const tokens = yield* HookTokens.WorkflowHookTokens;
        return yield* tokens.token("wf-inbound.push", "super-secret-token");
      }).pipe(Effect.provide(build(memory))),
    );
    assert.equal(failure._tag, "SecretStoreUnavailable");
    assert.notInclude(JSON.stringify(failure), "super-secret-token");
    assert.lengthOf([...memory.entries], 0);
  }),
);
