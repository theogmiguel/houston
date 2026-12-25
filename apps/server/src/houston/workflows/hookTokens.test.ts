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
    const names = [...memory.entries.keys()].filter((name) => name !== "workflow-hook-index");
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

it.effect("retain deletes the entry of a hook that is gone, and keeps the others", () =>
  Effect.gen(function* () {
    const memory = HoustonSecrets.makeMemory();
    yield* Effect.gen(function* () {
      const tokens = yield* HookTokens.WorkflowHookTokens;
      yield* tokens.token("wf-a.push", "token-a");
      yield* tokens.token("wf-b.push", "token-b");
      yield* tokens.retain(["wf-b.push"]);
      // Only the kept hook's entry and the index are left, and it keeps its token.
      assert.lengthOf([...memory.entries.keys()], 2);
      assert.equal(yield* tokens.token("wf-b.push", "other"), "token-b");
      // A hook that comes back is a new one, with a new URL.
      assert.equal(yield* tokens.token("wf-a.push", "token-a2"), "token-a2");
      yield* tokens.retain([]);
      assert.lengthOf([...memory.entries.keys()], 0);
    }).pipe(Effect.provide(build(memory)));
  }),
);

it.effect("retain finds a gone hook after a restart, as the store itself lists the hooks", () =>
  Effect.gen(function* () {
    const memory = HoustonSecrets.makeMemory();
    yield* Effect.gen(function* () {
      yield* (yield* HookTokens.WorkflowHookTokens).token("wf-a.push", "token-a");
    }).pipe(Effect.provide(build(memory)));
    yield* Effect.gen(function* () {
      yield* (yield* HookTokens.WorkflowHookTokens).retain([]);
    }).pipe(Effect.provide(build(memory)));
    assert.lengthOf([...memory.entries.keys()], 0);
  }),
);
