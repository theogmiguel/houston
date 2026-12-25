import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  EnvironmentHttpApi,
  EnvironmentId,
  ScheduledTaskWebhookDeliveryId,
  ScheduledTaskError,
} from "@houston-app/contracts";
import {
  ScheduledTaskService,
  type WebhookTriggerRequest,
  type WebhookTriggerResult,
} from "./ScheduledTaskService.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Workflows from "../workflows/Workflows.ts";
import {
  WORKFLOW_HOOK_MAX_BODY_BYTES,
  WORKFLOW_HOOK_MAX_QUERY_BYTES,
} from "../houston/workflows/hookRequest.ts";
import { WEBHOOK_MAX_BODY_BYTES } from "./webhookRoute.ts";
import * as WebhookRoute from "./webhookRoute.ts";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}

const environmentId = EnvironmentId.make("env-1");
const workflowDeliveries: Array<Parameters<Workflows.Workflows["Service"]["deliver"]>[0]> = [];
const verified: Array<string> = [];
const hooks = Layer.mock(Workflows.Workflows)({
  verifyHook: (hookId, token) =>
    Effect.sync(() => {
      verified.push(`${hookId}:${token}`);
      return token !== "wrong";
    }),
  deliver: (delivery) =>
    Effect.sync(() => {
      workflowDeliveries.push(delivery);
      return delivery.token === "tok" ? Option.some({ runId: "run-1" }) : Option.none();
    }).pipe(
      Effect.filterOrFail(
        () => delivery.token !== "busy",
        () => new Workflows.WorkflowHookBusyError({ hook: "push" }),
      ),
    ),
});
const handlerFor = (
  trigger: (
    request: WebhookTriggerRequest,
  ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>,
) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(Layer.mock(ScheduledTaskService)({ triggerWebhook: trigger })),
      Layer.provide(hooks),
      Layer.provide(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
    { disableLogger: true },
  );

const post = (
  path: string,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) => new Request(`http://env.local${path}`, { method: "POST", body, headers });

describe("webhook route", () => {
  it("a workflow's hook starts a run and never reaches the scheduled tasks", async () => {
    let tasks = 0;
    const { handler, dispose } = handlerFor(() => {
      tasks += 1;
      return Effect.succeed({ _tag: "not_found" });
    });
    const send = (token: string) =>
      handler(
        post(`/api/hooks/wf-inbound.push/${token}?a=1`, "hello", {
          "X-GitHub-Delivery": "d1",
          Authorization: "Bearer secret",
          "X-Hub-Signature-256": "sha256=abc",
        }),
      );
    const accepted = await send("tok");
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ runId: "run-1" });
    expect((await send("wrong")).status).toBe(404);
    const busy = await send("busy");
    expect([busy.status, busy.headers.get("retry-after")]).toEqual([429, "60"]);
    expect(await busy.json()).toEqual({ error: "rate_limited" });
    expect(tasks).toBe(0);
    expect(workflowDeliveries[0]).toMatchObject({
      hookId: "wf-inbound.push",
      request: {
        method: "POST",
        query: "a=1",
        body: "hello",
        headers: { "x-github-delivery": "d1" },
      },
    });
    await dispose();
  });

  it("maps service outcomes to status codes and names each outcome", async () => {
    const deliveryId = ScheduledTaskWebhookDeliveryId.make("delivery:1");
    const cases: ReadonlyArray<[WebhookTriggerResult, number, string]> = [
      [{ _tag: "accepted", deliveryId, outcome: "accepted" }, 202, "accepted"],
      [{ _tag: "accepted", deliveryId, outcome: "duplicate" }, 202, "duplicate"],
      [{ _tag: "accepted", deliveryId, outcome: "prompt_too_long" }, 202, "prompt_too_long"],
      [{ _tag: "accepted", deliveryId, outcome: "filtered" }, 202, "filtered"],
      [{ _tag: "not_found" }, 404, "not_found"],
      [{ _tag: "rejected_signature" }, 401, "rejected_signature"],
      [{ _tag: "disabled" }, 409, "disabled"],
      [{ _tag: "blocked_by_policy" }, 403, "blocked_by_policy"],
      [{ _tag: "rate_limited", outcome: "rate_limited" }, 429, "rate_limited"],
      [{ _tag: "rate_limited", outcome: "queue_full" }, 429, "queue_full"],
      [{ _tag: "expired" }, 410, "expired"],
    ];
    for (const [result, status, outcome] of cases) {
      const { handler, dispose } = handlerFor(() => Effect.succeed(result));
      try {
        const response = await handler(post("/api/hooks/id/tok", "{}"));
        expect(response.status).toBe(status);
        expect(response.headers.get("x-houston-hook-outcome")).toBe(outcome);
        if (status === 429) expect(await response.json()).toEqual({ error: outcome });
      } finally {
        await dispose();
      }
    }
  });

  it("rejects oversized bodies and malformed paths before reaching the service", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor(() => {
      calls += 1;
      return Effect.succeed({ _tag: "not_found" });
    });
    try {
      const big = new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1);
      expect((await handler(post("/api/hooks/id/tok", big))).status).toBe(413);
      expect((await handler(post("/api/hooks/id", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/id/tok/extra", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/%E0/tok", "{}"))).status).toBe(404);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent <= WEBHOOK_MAX_BODY_BYTES; sent += 64 * 1024) {
            controller.enqueue(new Uint8Array(64 * 1024));
          }
          controller.close();
        },
      });
      const streamed = await handler(
        new Request("http://env.local/api/hooks/id/tok", {
          method: "POST",
          body: chunked,
          // Node's fetch needs duplex for streamed bodies.
          duplex: "half",
        }),
      );
      expect(streamed.status).toBe(413);
      expect(calls).toBe(0);
    } finally {
      await dispose();
    }
  });

  it("refuses HEAD probes without triggering the hook", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor(() => {
      calls += 1;
      return Effect.succeed({
        _tag: "accepted",
        deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
        outcome: "accepted",
      });
    });
    try {
      const response = await handler(
        new Request("http://env.local/api/hooks/id/tok", { method: "HEAD" }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST, PUT, PATCH");
      expect(response.headers.get("x-houston-hook-outcome")).toBe("method_not_allowed");
      expect(calls).toBe(0);
      const get = await handler(new Request("http://env.local/api/hooks/id/tok"));
      expect(get.status).toBe(202);
      expect(calls).toBe(1);
    } finally {
      await dispose();
    }
  });

  it("hides service failures and defects behind a fixed 500", async () => {
    const failures = [
      Effect.fail(new ScheduledTaskError({ message: "database locked" })),
      Effect.die(new Error("database exploded")),
    ];
    for (const failure of failures) {
      const { handler, dispose } = handlerFor(() => failure);
      try {
        const response = await handler(post("/api/hooks/id/tok", "{}"));
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "internal_error" });
      } finally {
        await dispose();
      }
    }
  });

  it("a workflow hook starts a run only on POST, and a GET starts nothing", async () => {
    const before = workflowDeliveries.length;
    const { handler, dispose } = handlerFor(() => Effect.succeed({ _tag: "not_found" }));
    try {
      for (const method of ["GET", "HEAD", "PUT", "PATCH"]) {
        const response = await handler(
          new Request("http://env.local/api/hooks/wf-inbound.push/tok", { method }),
        );
        expect([method, response.status, response.headers.get("allow")]).toEqual([
          method,
          405,
          "POST",
        ]);
      }
      expect(workflowDeliveries.length).toBe(before);
    } finally {
      await dispose();
    }
  });

  it("a workflow hook checks the token before it reads the body", async () => {
    const before = workflowDeliveries.length;
    const { handler, dispose } = handlerFor(() => Effect.succeed({ _tag: "not_found" }));
    try {
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1024));
          if (pulled > 8) controller.close();
        },
      });
      const response = await handler(
        new Request("http://env.local/api/hooks/wf-inbound.push/wrong", {
          method: "POST",
          body,
          duplex: "half",
        }),
      );
      expect(response.status).toBe(404);
      expect(workflowDeliveries.length).toBe(before);
      expect(verified).toContain("wf-inbound.push:wrong");
      // A hook that does not exist answers as a wrong token does.
      const unknown = await handler(post("/api/hooks/wf-nothing.here/wrong", "{}"));
      expect([unknown.status, await unknown.json()]).toEqual([404, { error: "hook_not_found" }]);
    } finally {
      await dispose();
    }
  });

  it("a workflow hook names the limit, the size and the request when it refuses", async () => {
    const before = workflowDeliveries.length;
    const { handler, dispose } = handlerFor(() => Effect.succeed({ _tag: "not_found" }));
    try {
      const big = await handler(
        post("/api/hooks/wf-inbound.push/tok", new Uint8Array(WORKFLOW_HOOK_MAX_BODY_BYTES + 1)),
      );
      expect(big.status).toBe(413);
      const problem = ((await big.json()) as { problem: string }).problem;
      expect(problem).toContain(String(WORKFLOW_HOOK_MAX_BODY_BYTES));
      const long = await handler(
        post(`/api/hooks/wf-inbound.push/tok?q=${"a".repeat(WORKFLOW_HOOK_MAX_QUERY_BYTES)}`, "{}"),
      );
      expect(long.status).toBe(414);
      expect(((await long.json()) as { problem: string }).problem).toContain(
        String(WORKFLOW_HOOK_MAX_QUERY_BYTES),
      );
      expect(workflowDeliveries.length).toBe(before);
    } finally {
      await dispose();
    }
  });
});
