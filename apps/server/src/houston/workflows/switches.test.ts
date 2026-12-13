import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as WorkflowForge from "../../workflows/WorkflowForge.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { FORGE_OFF, guardForge, guardWebhooks } from "./switches.ts";

const settingsWith = (current: {
  workflowForgePollingEnabled?: boolean;
  workflowWebhooksEnabled?: boolean;
}) => ({
  getSettings: Effect.succeed(current),
});

it.effect("no tracker is reached while the forge switch is off, and it is read at each call", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const real = {
      issues: {
        list: () => Effect.sync(() => (calls.push("issues.list"), [])),
        read: () => Effect.sync(() => (calls.push("issues.read"), { body: "x".repeat(20_000) })),
        comment: () => Effect.sync(() => void calls.push("issues.comment")),
        setState: () => Effect.sync(() => void calls.push("issues.setState")),
        create: () => Effect.sync(() => (calls.push("issues.create"), {})),
      },
      pullRequests: {
        list: () => Effect.sync(() => (calls.push("pullRequests.list"), [])),
        listPage: () => Effect.sync(() => (calls.push("pullRequests.listPage"), {})),
        read: () => Effect.sync(() => (calls.push("pullRequests.read"), {})),
        comment: () => Effect.sync(() => void calls.push("pullRequests.comment")),
        act: () => Effect.sync(() => void calls.push("pullRequests.act")),
      },
    } as unknown as WorkflowForge.WorkflowForge["Service"];
    let on = false;
    const forge = guardForge(real, {
      getSettings: Effect.sync(() => ({ workflowForgePollingEnabled: on })),
    } as never);

    const address = { project: "p", url: "https://example.test/1" };
    const refused = yield* Effect.flip(forge.issues.read(address));
    assert.equal(refused._tag, "WorkflowForgeError");
    assert.equal(refused.message, FORGE_OFF);
    assert.include(refused.message, "workflowForgePollingEnabled");
    yield* Effect.flip(forge.issues.list({ project: "p" } as never));
    yield* Effect.flip(forge.issues.comment(address, "hi"));
    yield* Effect.flip(forge.pullRequests.act(address, "merge" as never));
    yield* Effect.flip(forge.pullRequests.listPage({ project: "p" } as never));
    assert.deepStrictEqual(calls, []);

    on = true;
    const read = (yield* forge.issues.read(address)) as unknown as { body: string };
    assert.deepStrictEqual(calls, ["issues.read"]);
    // What came back is bounded, and says so.
    assert.include(read.body, "cut at");
  }),
);

it.effect("a setting that cannot be read leaves the forge and the webhooks off", () =>
  Effect.gen(function* () {
    const broken = { getSettings: Effect.fail("unreadable") } as never;
    const forge = guardForge(
      { issues: { list: () => Effect.succeed([]) }, pullRequests: {} } as never,
      broken,
    );
    assert.equal(
      (yield* Effect.flip(forge.issues.list({ project: "p" } as never)))._tag,
      "WorkflowForgeError",
    );
    const served = guardWebhooks(
      {
        deliver: () => Effect.succeedSome({ runId: "r" }),
        hooks: Effect.succeed([]),
      } as never,
      broken,
    );
    assert.isTrue(
      Option.isNone(yield* served.deliver({ hookId: "wf-a.b", token: "t", request: {} as never })),
    );
  }),
);

it.effect("no webhook is answered or listed while the webhook switch is off", () =>
  Effect.gen(function* () {
    let delivered = 0;
    const hook = { workflow: "inbound", name: "push", path: "/api/hooks/wf-inbound.push/tok" };
    const service = {
      deliver: () => Effect.sync(() => (delivered++, Option.some({ runId: "run-1" }))),
      hooks: Effect.succeed([hook]),
    } as unknown as Workflows.Workflows["Service"];
    const on = guardWebhooks(service, settingsWith({ workflowWebhooksEnabled: true }) as never);
    const off = guardWebhooks(service, settingsWith({ workflowWebhooksEnabled: false }) as never);
    const delivery = { hookId: "wf-inbound.push", token: "tok", request: {} as never };

    assert.isTrue(Option.isSome(yield* on.deliver(delivery)));
    assert.deepStrictEqual(yield* on.hooks, [hook]);
    assert.equal(delivered, 1);

    assert.isTrue(Option.isNone(yield* off.deliver(delivery)));
    assert.deepStrictEqual(yield* off.hooks, []);
    assert.equal(delivered, 1);
  }),
);

it.effect("a switch that was never set is off", () =>
  Effect.gen(function* () {
    const service = {
      deliver: () => Effect.succeedSome({ runId: "r" }),
      hooks: Effect.succeed([{ workflow: "w", name: "n", path: "/api/hooks/wf-w.n/tok" }]),
    } as unknown as Workflows.Workflows["Service"];
    const unset = guardWebhooks(service, settingsWith({}) as never);
    assert.isTrue(
      Option.isNone(
        yield* unset.deliver({ hookId: "wf-w.n", token: "tok", request: {} as never }),
      ),
    );
    assert.deepStrictEqual(yield* unset.hooks, []);
    const forge = guardForge(
      { issues: { list: () => Effect.succeed([]) }, pullRequests: {} } as never,
      settingsWith({}) as never,
    );
    assert.equal(
      (yield* Effect.flip(forge.issues.list({ project: "p" } as never)))._tag,
      "WorkflowForgeError",
    );
  }),
);
