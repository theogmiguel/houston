import { describe, expect, it } from "@effect/vitest";
import { InferenceServerId } from "@houston-app/contracts/houston/inference";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import type { InferenceServerSnapshot } from "@houston-app/contracts/houston/inference";

import * as ServerSettings from "../../serverSettings.ts";
import * as InferenceDiscovery from "./InferenceDiscovery.ts";
import * as InferenceServerRegistry from "./InferenceServerRegistry.ts";

const rtx = InferenceServerId.make("rtx");
const spark1 = InferenceServerId.make("spark1");

// Listeners on 8030 (any address), 22 (below 1024), and 5432 (loopback).
const PROC_NET_TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:1F5E 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5001 1 0000000000000000 100 0 0 10 0
   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 5002 1 0000000000000000 100 0 0 10 0
   2: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 5003 1 0000000000000000 100 0 0 10 0
`;

/** A 401 reply, as a model server or an unrelated service sends it. */
class Refusal {
  readonly body: string;
  readonly headers: Record<string, string>;
  constructor(
    body: string,
    headers: Record<string, string> = { "content-type": "application/json" },
  ) {
    this.body = body;
    this.headers = headers;
  }
}
const OPENAI_REFUSAL = new Refusal(
  JSON.stringify({
    error: { message: "invalid or missing API key", type: "authentication_error" },
  }),
);

const glm = {
  object: "list",
  data: [{ id: "GLM-5.3-Flash", owned_by: "tensorfold", context_length: 702464 }],
};

function discover(
  input: Parameters<InferenceDiscovery.InferenceDiscovery["Service"]["discover"]>[0],
  routes: Readonly<Record<string, unknown>>,
  inferenceServers: Record<string, { baseUrl: string; enabled: boolean }>,
  snapshots: ReadonlyArray<InferenceServerSnapshot> = [],
) {
  const seen: Array<{ url: string; auth: string | undefined }> = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.suspend(() => {
        seen.push({ url: request.url, auth: request.headers["authorization"] });
        const route = routes[request.url];
        if (route === undefined) {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new TypeError("fetch failed"),
              }),
            }),
          );
        }
        const response =
          route instanceof Response
            ? route
            : typeof route === "number"
              ? new Response("", { status: route })
              : route instanceof Refusal
                ? new Response(route.body, { status: 401, headers: route.headers })
                : Response.json(route, { status: 200 });
        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      }),
    ),
  );
  const missing = FileSystem.makeNoop({});
  return Effect.gen(function* () {
    const discovery = yield* InferenceDiscovery.make;
    const result = yield* discovery.discover(input);
    return { result, seen };
  }).pipe(
    Effect.provide([
      ServerSettings.layerTest({ inferenceServers }),
      FileSystem.layerNoop({
        readFileString: (path) =>
          path === "/proc/net/tcp" ? Effect.succeed(PROC_NET_TCP) : missing.readFileString(path),
      }),
      http,
      Layer.mock(InferenceServerRegistry.InferenceServerRegistry)({
        current: Effect.succeed(snapshots),
      }),
    ]),
  );
}

describe("InferenceDiscovery", () => {
  it.effect("finds a server that moved to an unlisted port, without sending a key", () =>
    Effect.gen(function* () {
      const { result, seen } = yield* discover(
        {},
        {
          "http://localhost:8030/v1/models": glm,
          "http://localhost:8030/v1/chat/completions": 400,
          "http://localhost:8030/v1/responses": 404,
        },
        { [rtx]: { baseUrl: "http://localhost:8888/v1", enabled: true } },
      );
      expect(result).toEqual({
        servers: [
          {
            baseUrl: "http://localhost:8030/v1",
            status: "ready",
            engine: "TensorFold",
            models: [{ id: "GLM-5.3-Flash", servedContextWindow: 702464 }],
            apiProtocols: ["chat-completions"],
          },
        ],
        searchedListeningPorts: true,
      });
      expect(seen.some((request) => request.url.includes(":22/"))).toBe(false);
      expect(seen.some((request) => request.url === "http://localhost:5432/v1/models")).toBe(true);
      expect(seen.every((request) => request.auth === undefined)).toBe(true);
    }),
  );

  it.effect(
    "counts the routes llama-swap serves, though it refuses a request naming no model",
    () =>
      Effect.gen(function* () {
        const { result } = yield* discover(
          {},
          {
            "http://localhost:8030/v1/models": {
              object: "list",
              data: [{ id: "qwen4-35b-a3b", owned_by: "llama-swap" }],
            },
            // One reply per route: each is requested once.
            "http://localhost:8030/v1/chat/completions": Response.json(
              {
                src: "llama-swap",
                error: {
                  message: "no model id could be identified",
                  type: "invalid_request_error",
                },
              },
              { status: 404 },
            ),
            "http://localhost:8030/v1/responses": new Response("404 page not found\n", {
              status: 404,
            }),
          },
          {},
        );
        expect(result.servers).toEqual([
          {
            baseUrl: "http://localhost:8030/v1",
            status: "ready",
            models: [{ id: "qwen4-35b-a3b" }],
            apiProtocols: ["chat-completions"],
          },
        ]);
      }),
  );

  it.effect("reports a server that wants a key, and marks one already registered", () =>
    Effect.gen(function* () {
      const { result } = yield* discover(
        {},
        {
          "http://localhost:11434/v1/models": OPENAI_REFUSAL,
          "http://127.0.0.1:1234/v1/models": glm,
        },
        { [rtx]: { baseUrl: "http://127.0.0.1:1234/v1", enabled: true } },
      );
      expect(
        result.servers.map(({ baseUrl, status, registeredServerId }) => ({
          baseUrl,
          status,
          registeredServerId,
        })),
      ).toEqual([
        { baseUrl: "http://127.0.0.1:1234/v1", status: "ready", registeredServerId: rtx },
        {
          baseUrl: "http://localhost:11434/v1",
          status: "needs-key",
          registeredServerId: undefined,
        },
      ]);
    }),
  );

  it.effect("ignores a service that refuses without saying it is a model server", () =>
    Effect.gen(function* () {
      const { result } = yield* discover(
        {},
        {
          // A network agent's local API answers every unknown path with 401 and an empty object.
          "http://localhost:8030/v1/models": new Refusal("{}"),
          "http://localhost:5432/v1/models": 401,
          "http://localhost:1234/v1/models": new Refusal('{"error":null}'),
          "http://localhost:8000/v1/models": new Refusal("unauthorized", {
            "www-authenticate": 'Basic realm="models"',
          }),
          "http://localhost:11434/v1/models": OPENAI_REFUSAL,
        },
        {},
      );
      expect(result.servers.map(({ baseUrl, status }) => ({ baseUrl, status }))).toEqual([
        { baseUrl: "http://localhost:11434/v1", status: "needs-key" },
        { baseUrl: "http://localhost:8000/v1", status: "needs-key" },
      ]);
    }),
  );

  it.effect("offers the models of a registered server that requires a key", () =>
    Effect.gen(function* () {
      const { result, seen } = yield* discover(
        {},
        { "http://localhost:8030/v1/models": OPENAI_REFUSAL },
        { [rtx]: { baseUrl: "http://localhost:8030/v1", enabled: true } },
        [
          {
            id: rtx,
            displayName: "rtx",
            baseUrl: "http://localhost:8030/v1",
            enabled: true,
            status: "ready",
            checkedAt: null,
            engine: "llama.cpp",
            models: [{ id: "qwen", servedContextWindow: 131072 }],
            apiProtocols: ["chat-completions", "messages"],
            hasApiKey: true,
          },
        ],
      );
      expect(result.servers).toEqual([
        {
          baseUrl: "http://localhost:8030/v1",
          status: "ready",
          registeredServerId: rtx,
          engine: "llama.cpp",
          models: [{ id: "qwen", servedContextWindow: 131072 }],
          apiProtocols: ["chat-completions"],
        },
      ]);
      expect(seen.some((request) => request.url.startsWith("http://localhost:8030/"))).toBe(false);
    }),
  );
});

describe("discoveryCandidates", () => {
  const registered = [
    [rtx, "http://rtx:8888/v1"],
    [spark1, "http://spark1:8888/v1"],
  ] as const;

  it("searches a remote host by its saved and well-known ports only", () => {
    expect(
      InferenceDiscovery.discoveryCandidates({
        host: "spark1",
        registered,
        listeningPorts: [8030],
        hostname: "rtx",
      }).map((candidate) => candidate.base),
    ).toEqual([
      "http://spark1:8888/v1",
      ...InferenceDiscovery.WELL_KNOWN_PORTS.map((port) => `http://spark1:${port}/v1`),
    ]);
  });

  it("treats every name of this machine as one, keeping the name a repair used", () => {
    const bases = InferenceDiscovery.discoveryCandidates({
      host: "rtx",
      registered,
      listeningPorts: [8030],
      hostname: "rtx",
    });
    expect(bases).toContainEqual({ base: "http://rtx:8888/v1", registeredServerId: rtx });
    expect(bases).toContainEqual({ base: "http://rtx:8030/v1" });
    expect(bases.some((candidate) => candidate.base.includes("spark1"))).toBe(false);
  });
});
