import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as WorkflowHandlers from "./handlers.ts";
import { WorkflowToolkit } from "./tools.ts";

const fullAccess = { sessionId: "session-1", label: "houston CLI", access: "full-access" } as const;
const supervised = { sessionId: "session-2", label: "Bot", access: "approval-required" } as const;

const handlersWith = (
  workflows: Partial<Workflows.Workflows["Service"]>,
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
  definitions: Partial<WorkflowRuntime.WorkflowDefinitions["Service"]> = {},
) =>
  McpToolAccess.HandlersLayer.layer(WorkflowHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeCrypto.layer,
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:workflow"),
          requestNamespace: "client:workflow",
          thread: undefined,
          client: fullAccess,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          ...scope,
        }),
        Layer.mock(Workflows.Workflows)(workflows),
        Layer.mock(WorkflowRuntime.WorkflowDefinitions)(definitions),
      ),
    ),
  );

const emptyRun = { run: undefined, steps: [], references: [] } as never;
const call = (input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkflowToolkit;
    return yield* toolkit.handle("houston_workflow_run", input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const changes = [
  { action: "start", workflow: "release", idempotencyKey: "trial" },
  { action: "signal", runId: "run-1", wait: "review", value: { choice: "yes" } },
  { action: "resume", runId: "run-1" },
  { action: "cancel", runId: "run-1" },
  { action: "withdraw", runId: "run-1", wait: "review" },
  { action: "store_set", key: "switch", value: true },
  { action: "store_delete", key: "switch" },
  { action: "request_approval", file: "release.ts", hash: "abc" },
  { action: "revoke_approval", file: "release.ts" },
];

it.effect("a caller below the broadest mode reads runs but does not start or change them", () =>
  Effect.gen(function* () {
    const reached: Array<string> = [];
    const reach = (name: string) => () => Effect.sync(() => void reached.push(name));
    const results = yield* Effect.forEach(
      [...changes, { action: "list" }, { action: "questions" }],
      call,
    ).pipe(
      Effect.provide(
        handlersWith(
          {
            start: () => Effect.sync(() => (reached.push("start"), { runId: "run-1" })),
            signal: () => Effect.sync(() => (reached.push("signal"), "delivered" as const)),
            resume: reach("resume"),
            cancel: reach("cancel"),
            withdraw: () => Effect.sync(() => (reached.push("withdraw"), "withdrawn" as const)),
            storeSet: reach("storeSet"),
            storeDelete: reach("storeDelete"),
            stored: () => Effect.succeed([]),
            get: () => Effect.succeed(emptyRun),
            list: () => Effect.succeed([]),
            questions: Effect.succeed([]),
          },
          { client: supervised },
        ),
      ),
    );
    for (const result of results.slice(0, changes.length)) {
      expect(result).toMatchObject({ code: "capability_denied" });
    }
    expect(reached).toEqual([]);
    expect(results.slice(changes.length)).toEqual([{ runs: [] }, { questions: [] }]);
  }),
);

it.effect("an agent's tool can ask for an approval and never give one", () =>
  Effect.gen(function* () {
    const reached: Array<string> = [];
    const requested = {
      request: {
        name: "release.ts",
        hash: "abc",
        code: "ABCD-EFGH",
        requestedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-01T00:10:00.000Z",
        requestedBy: null,
        stale: false,
        thenStart: null,
      },
      files: ["release.ts"],
      runtimeModes: [],
      permissions: [],
      offMachine: [],
      warnings: [],
    };
    const provided = Effect.provide(
      handlersWith(
        {},
        { client: fullAccess },
        {
          approvals: Effect.succeed({ directory: "/w", files: [] }),
          requestApproval: (name, hash) =>
            Effect.sync(() => (reached.push(`request ${name} ${hash}`), requested)),
          approve: () =>
            Effect.sync(
              () => (reached.push("approve"), { changed: true, problems: [], spent: null }),
            ),
        },
      ),
    );
    expect(
      yield* call({ action: "request_approval", file: "release.ts", hash: "abc" }).pipe(provided),
    ).toEqual({
      approvalRequest: requested,
    });
    // There is no action that approves, so a call that names one never reaches the service.
    const refused = yield* call({
      action: "approve",
      file: "release.ts",
      hash: "abc",
      code: "ABCD-EFGH",
    }).pipe(
      provided,
      Effect.flip,
      Effect.map(String),
      Effect.orElseSucceed(() => "refused"),
    );
    expect(refused).toBeTruthy();
    expect(reached).toEqual(["request release.ts abc"]);
  }),
);

it.effect("approvals are read by a caller below the broadest mode, but not asked for", () =>
  Effect.gen(function* () {
    const approvals = { directory: "/w", files: [] };
    const read = yield* call({ action: "approvals" }).pipe(
      Effect.provide(
        handlersWith({}, { client: supervised }, { approvals: Effect.succeed(approvals) }),
      ),
    );
    expect(read).toEqual({ approvals });
  }),
);

it.effect("hooks go only to a caller at the broadest mode, and never with their secret token", () =>
  Effect.gen(function* () {
    const hooks = [{ workflow: "release", name: "push", path: "/api/hooks/wf-release.push/token" }];
    const read = (client: McpInvocationContext.McpClientCaller) =>
      call({ action: "hooks" }).pipe(
        Effect.provide(handlersWith({ hooks: Effect.succeed(hooks as never) }, { client })),
      );
    const listed = yield* read(fullAccess);
    expect(listed).toEqual({
      hooks: [{ ...hooks[0], path: "/api/hooks/wf-release.push/[withheld]" }],
    });
    expect(JSON.stringify(listed)).not.toContain("/token");
    const refused = yield* read(supervised);
    expect(refused).toMatchObject({ code: "capability_denied" });
    expect(JSON.stringify(refused)).not.toContain("token");
  }),
);

it.effect("a client narrowed below full access does not start runs", () =>
  Effect.gen(function* () {
    const start = { action: "start", workflow: "release", idempotencyKey: "trial" };
    const started: Array<string> = [];
    const workflows = {
      start: (name: string) => Effect.sync(() => (started.push(name), { runId: "run-1" })),
      get: () => Effect.succeed(emptyRun),
    };
    const narrowedTo = (runtimeMode: "auto" | "full-access") => ({
      client: { ...fullAccess, narrowedTo: { runtimeMode, interactionMode: "default" as const } },
    });
    expect(
      yield* call(start).pipe(Effect.provide(handlersWith(workflows, narrowedTo("full-access")))),
    ).toEqual({ steps: [], references: [] });
    expect(started).toEqual(["release"]);
    expect(
      yield* call(start).pipe(Effect.provide(handlersWith(workflows, narrowedTo("auto")))),
    ).toMatchObject({ code: "capability_denied" });
    expect(started).toEqual(["release"]);
  }),
);

it.effect("a thread cannot signal a run, so no answer sent through the tool lacks a client", () =>
  Effect.gen(function* () {
    const named: Array<string | undefined> = [];
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:workflow"),
      requestNamespace: "client:workflow",
      thread: undefined,
      client: fullAccess,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    };
    const thread = {
      threadId: ThreadId.make("thread:triage"),
      providerSessionId: "provider:triage",
      providerInstanceId: ProviderInstanceId.make("codex"),
    };
    const result = yield* Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const answer = (invocation: McpInvocationContext.McpInvocationScope) =>
        server
          .callTool({
            name: "houston_workflow_run",
            arguments: {
              action: "signal",
              runId: "run-1",
              wait: "review",
              value: { choice: "Yes" },
            },
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(
              McpSchema.McpServerClient,
              McpSchema.McpServerClient.of({
                clientId: 1,
                protocolVersion: "2025-06-18",
                clientCapabilities: {},
                clientInfo: { name: "workflow-test", version: "1" },
                initializePayload: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "workflow-test", version: "1" },
                },
                getClient: Effect.die("unused"),
              }),
            ),
          );
      // A full-access thread with every capability, and with or without a client beside it.
      const refusals = yield* Effect.forEach(
        [
          { ...scope, client: undefined, thread },
          { ...scope, thread },
        ],
        (invocation) => answer(invocation),
      );
      const sent = yield* answer(scope);
      return {
        refusals: refusals.map(
          (refused) =>
            (JSON.parse((refused.content[0] as { text: string }).text) as { message: string })
              .message,
        ),
        sent: sent.isError,
      };
    }).pipe(
      Effect.provide(
        McpHttpServer.toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(Layer.mock(WorkflowRuntime.WorkflowDefinitions)({})),
          Layer.provide(
            Layer.mock(Workflows.Workflows)({
              signal: (_address, _value, options) =>
                Effect.sync(() => (named.push(options.answeredBy), "delivered" as const)),
            }),
          ),
        ),
      ),
    );
    expect(result.refusals).toEqual([
      "An agent in a thread cannot use `signal` on workflows. Ask the person, or have them use the Houston app or the `houston workflow` command.",
      "An agent in a thread cannot use `signal` on workflows. Ask the person, or have them use the Houston app or the `houston workflow` command.",
    ]);
    expect(result.sent).toBe(false);
    expect(named).toEqual(["houston CLI"]);
  }),
);

it.effect("a paged list asks for one run more than its limit to say whether more follow", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const runs = ["r1", "r2", "r3"].map((runId) => ({
      runId,
      workflow: "review",
      version: 1,
      title: runId,
      status: "completed" as const,
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      endedAt: "2026-11-20T00:00:00.000Z",
    }));
    const workflows = {
      list: (filter?: { readonly limit?: number }) =>
        Effect.sync(() => (asked.push(filter), runs.slice(0, filter?.limit))),
    };
    const listed = (input: Record<string, unknown>) =>
      call({ action: "list", ...input }).pipe(Effect.provide(handlersWith(workflows)));
    expect(yield* listed({ limit: 2 })).toEqual({ runs: runs.slice(0, 2), more: true });
    expect(yield* listed({ limit: 3, before: "r0" })).toEqual({ runs, more: false });
    expect(yield* listed({})).toEqual({ runs });
    expect(asked).toEqual([{ limit: 3 }, { limit: 4, before: "r0" }, {}]);
  }),
);

const thread = {
  threadId: ThreadId.make("thread:author"),
  providerSessionId: "provider:author",
  providerInstanceId: ProviderInstanceId.make("codex"),
};
const asThread = { client: undefined, thread } as const;
const requestedFull = {
  request: {
    name: "release.ts",
    hash: "abc",
    code: "ABCD-EFGH",
    requestedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-01T00:10:00.000Z",
    requestedBy: null,
    stale: false,
    thenStart: null,
  },
  files: ["release.ts"],
  runtimeModes: [],
  permissions: [],
  offMachine: [],
  warnings: [],
} as const;
const runDetail = (originThreadId?: string) =>
  ({
    run: {
      runId: "run-1",
      workflow: "release",
      version: 1,
      title: "release",
      status: "running",
      detail: null,
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      ...(originThreadId === undefined ? {} : { originThreadId }),
      startedAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
      endedAt: null,
    },
    steps: [],
    references: [],
    questions: [],
    usage: { tokens: 0, budget: null },
  }) as never;
const fileState = (state: string, hash: string, enabled = true) => ({
  directory: "/w",
  files: [{ name: "release.ts", state, hash, enabled }],
});

it.effect("an agent's request for an approval is tied to its thread, with the run to start", () =>
  Effect.gen(function* () {
    const asked: Array<unknown> = [];
    const result = yield* call({
      action: "request_approval",
      file: "release.ts",
      hash: "abc",
      workflow: "release",
      input: { name: "v2" },
      idempotencyKey: "k1",
    }).pipe(
      Effect.provide(
        handlersWith({}, asThread, {
          approvals: Effect.succeed(fileState("pending", "abc") as never),
          requestApproval: (_name, _hash, origin) =>
            Effect.sync(() => (asked.push(origin), requestedFull)),
        }),
      ),
    );
    expect(result).toEqual({ approvalRequest: requestedFull });
    expect(asked).toEqual([
      {
        requestedBy: thread.threadId,
        thenStart: { workflow: "release", input: { name: "v2" }, idempotencyKey: "k1" },
      },
    ]);
  }),
);

it.effect(
  "asking for an approval of content that is already approved starts the run, asking nothing",
  () =>
    Effect.gen(function* () {
      const started: Array<unknown> = [];
      const asked: Array<unknown> = [];
      const provided = (state: ReturnType<typeof fileState>) =>
        Effect.provide(
          handlersWith(
            {
              start: (workflow, input, options) =>
                Effect.sync(() => (started.push([workflow, input, options]), { runId: "run-1" })),
              get: () => Effect.succeed(runDetail(thread.threadId)),
            },
            asThread,
            {
              approvals: Effect.succeed(state as never),
              requestApproval: () => Effect.sync(() => (asked.push("asked"), requestedFull)),
            },
          ),
        );
      yield* call({
        action: "request_approval",
        file: "release.ts",
        hash: "abc",
        workflow: "release",
        idempotencyKey: "k1",
      }).pipe(provided(fileState("approved", "abc")));
      expect(started).toEqual([
        ["release", {}, { idempotencyKey: "k1", originThreadId: thread.threadId }],
      ]);
      // A file that changed since is asked for again, and a switched-off one is not asked for at all.
      yield* call({ action: "request_approval", file: "release.ts", hash: "def" }).pipe(
        provided(fileState("approved", "abc")),
      );
      expect(asked).toEqual(["asked"]);
      const off = yield* call({
        action: "request_approval",
        file: "release.ts",
        hash: "abc",
        workflow: "release",
        idempotencyKey: "k2",
      }).pipe(provided(fileState("approved", "abc", false)));
      expect(off).toMatchObject({ message: expect.stringContaining("switched off") });
      expect(started).toHaveLength(1);
    }),
);

it.effect(
  "a run a thread starts records the thread, and an unknown workflow says how to get it approved",
  () =>
    Effect.gen(function* () {
      const options: Array<unknown> = [];
      const result = yield* call({
        action: "start",
        workflow: "release",
        idempotencyKey: "k",
      }).pipe(
        Effect.provide(
          handlersWith(
            {
              start: (_workflow, _input, given) =>
                Effect.sync(() => (options.push(given), { runId: "run-1" })),
              get: () => Effect.succeed(runDetail(thread.threadId)),
            },
            asThread,
          ),
        ),
      );
      expect(result).toEqual(runDetail(thread.threadId));
      expect(options).toEqual([{ idempotencyKey: "k", originThreadId: thread.threadId }]);
      const unknown = yield* call({ action: "start", workflow: "nope", idempotencyKey: "k" }).pipe(
        Effect.provide(
          handlersWith(
            {
              start: () =>
                Effect.fail(new Workflows.WorkflowNotRegisteredError({ workflow: "nope" })),
            },
            asThread,
          ),
        ),
      );
      expect(unknown).toMatchObject({
        message: expect.stringContaining("No workflow named nope is registered."),
      });
      expect(unknown).toMatchObject({ message: expect.stringContaining("request_approval") });
      // From outside a thread nothing is recorded as the origin, and the plain message stands.
      const outside = yield* call({ action: "start", workflow: "nope", idempotencyKey: "k" }).pipe(
        Effect.provide(
          handlersWith({
            start: () =>
              Effect.fail(new Workflows.WorkflowNotRegisteredError({ workflow: "nope" })),
          }),
        ),
      );
      expect(outside).toMatchObject({ message: "No workflow named nope is registered." });
    }),
);

it.effect("a thread changes only its own runs, and uses none of what reaches other workflows", () =>
  Effect.gen(function* () {
    const cancelled: Array<string> = [];
    const runOf = runDetail;
    const provided = (origin: string | undefined) =>
      Effect.provide(
        handlersWith(
          {
            get: () => Effect.succeed(runOf(origin)),
            cancel: (runId) => Effect.sync(() => void cancelled.push(runId)),
          },
          asThread,
        ),
      );
    yield* call({ action: "cancel", runId: "run-1" }).pipe(provided(thread.threadId));
    expect(cancelled).toEqual(["run-1"]);
    for (const origin of ["thread:someone-else", undefined]) {
      const refused = yield* call({ action: "cancel", runId: "run-1" }).pipe(provided(origin));
      expect(refused).toMatchObject({
        message: expect.stringContaining("was not started from this thread"),
      });
    }
    expect(cancelled).toEqual(["run-1"]);
    for (const action of [
      "hooks",
      "store_set",
      "store_delete",
      "signal",
      "withdraw",
      "revoke_approval",
    ]) {
      const refused = yield* call({
        action,
        runId: "run-1",
        wait: "w",
        key: "k",
        value: 1,
        file: "f",
      }).pipe(provided(thread.threadId));
      expect(refused).toMatchObject({
        message: expect.stringContaining(`cannot use \`${action}\``),
      });
    }
    expect(cancelled).toEqual(["run-1"]);
  }),
);

const runWith = (runId: string, extra: { originThreadId?: string; parentRunId?: string }) =>
  ({
    ...(runDetail(extra.originThreadId) as unknown as { run: Record<string, unknown> }).run,
    runId,
    parentRunId: extra.parentRunId ?? null,
  }) as never;

describe("what a thread reads of workflow runs", () => {
  // Three runs: one from this thread, a child it started, and another thread's.
  const mine = runWith("run-mine", { originThreadId: thread.threadId });
  const child = runWith("run-child", { parentRunId: "run-mine" });
  const theirs = runWith("run-theirs", { originThreadId: "thread:other" });
  const questionOf = (runId: string) => ({
    runId,
    name: "approve",
    request: {},
    askedAt: "2026-11-20T00:00:00.000Z",
    thread: null,
  });
  const reading = handlersWith(
    {
      list: () => Effect.succeed([theirs, child, mine]),
      get: (runId) =>
        Effect.succeed({
          ...(runDetail() as unknown as object),
          run: [mine, child, theirs].find((run) => (run as { runId: string }).runId === runId),
        } as never),
      questions: Effect.succeed([
        questionOf("run-theirs"),
        questionOf("run-child"),
      ] as never),
      stored: () => Effect.succeed([{ key: "secret", value: "other workflow's" }]),
    },
    asThread,
  );

  it.effect("lists the runs it started and what they started, and no one else's", () =>
    Effect.gen(function* () {
      const listed = yield* call({ action: "list" }).pipe(Effect.provide(reading));
      expect(listed).toEqual({ runs: [child, mine] });
      const paged = yield* call({ action: "list", limit: 1 }).pipe(Effect.provide(reading));
      expect(paged).toEqual({ runs: [child], more: true });
      const next = yield* call({ action: "list", limit: 1, before: "run-child" }).pipe(
        Effect.provide(reading),
      );
      expect(next).toEqual({ runs: [mine], more: false });
    }),
  );

  it.effect("reads its own runs and a child's, and refuses another thread's run", () =>
    Effect.gen(function* () {
      const own = yield* call({ action: "read", runId: "run-child" }).pipe(Effect.provide(reading));
      expect(own).toMatchObject({ run: { runId: "run-child" } });
      const refused = yield* call({ action: "read", runId: "run-theirs" }).pipe(
        Effect.provide(reading),
      );
      expect(refused).toMatchObject({
        message: expect.stringContaining("Run run-theirs was not started from this thread"),
      });
    }),
  );

  it.effect("lists only the questions of those runs", () =>
    Effect.gen(function* () {
      const asked = yield* call({ action: "questions" }).pipe(Effect.provide(reading));
      expect(asked).toEqual({ questions: [questionOf("run-child")] });
    }),
  );

  it.effect("cannot read what other workflows keep in the store", () =>
    Effect.gen(function* () {
      const refused = yield* call({ action: "store", key: "secret" }).pipe(Effect.provide(reading));
      expect(refused).toMatchObject({ message: expect.stringContaining("cannot use `store`") });
    }),
  );

  it.effect("a client outside a thread still reads every run and the store", () =>
    Effect.gen(function* () {
      const everything = handlersWith({
        list: () => Effect.succeed([theirs, child, mine]),
        stored: () => Effect.succeed([{ key: "k", value: 1 }]),
      });
      expect(yield* call({ action: "list" }).pipe(Effect.provide(everything))).toEqual({
        runs: [theirs, child, mine],
      });
      expect(yield* call({ action: "store" }).pipe(Effect.provide(everything))).toEqual({
        entries: [{ key: "k", value: 1 }],
      });
    }),
  );
});
