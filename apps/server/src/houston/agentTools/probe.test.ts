// The fake servers are local Node processes and a loopback HTTP listener, never a real service.
// @effect-diagnostics nodeBuiltinImport:off - local fake MCP servers for the probe tests.
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

import {
  DEFAULT_SERVER_SETTINGS,
  type McpServerConfig,
  type McpServerVariable,
  type ServerSettings,
} from "@houston-app/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { makeAgentToolsProbe } from "./probe.ts";

const fakeScript = NodeURL.fileURLToPath(new URL("./fixtures/fake-mcp-stdio.mjs", import.meta.url));

const variable = (name: string, value: string, sensitive = false): McpServerVariable => ({
  name,
  value,
  sensitive,
});

const stdio = (mode: string, env: ReadonlyArray<McpServerVariable> = []): McpServerConfig => ({
  enabled: true,
  transport: {
    type: "stdio",
    command: process.execPath,
    args: [fakeScript],
    env: [variable("FAKE_MCP_MODE", mode), ...env],
  },
});

const http = (url: string, headers: ReadonlyArray<McpServerVariable> = []): McpServerConfig => ({
  enabled: true,
  transport: { type: "http", url, headers },
});

const settingsWith = (mcpServers: ServerSettings["mcpServers"]): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers,
});

const probeFor = (settings: ServerSettings, timeoutMs = 5_000) =>
  makeAgentToolsProbe({
    getSettings: Effect.succeed(settings),
    environment: { PATH: process.env.PATH, HOME: process.env.HOME },
    platform: "linux",
    timeoutMs,
  });

interface HttpFixture {
  readonly server: NodeHttp.Server;
  readonly url: string;
}

const startHttp = (
  handler: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void,
): Promise<HttpFixture> =>
  new Promise((resolve) => {
    const server = NodeHttp.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}/mcp` });
    });
  });

const respond = (response: NodeHttp.ServerResponse, body: unknown, status = 200) => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
};

const readMessage = (
  request: NodeHttp.IncomingMessage,
  onMessage: (message: { id?: unknown; method?: unknown }) => void,
) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => onMessage(JSON.parse(body)));
};

const mcpHandler =
  (onInitialize: () => void) =>
  (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) =>
    readMessage(request, (message) => {
      if (message.method === "initialize") {
        onInitialize();
        respond(response, {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-http", version: "0.0.0" },
          },
        });
        return;
      }
      if (message.method === "notifications/initialized") {
        response.statusCode = 202;
        response.end();
        return;
      }
      if (message.method === "tools/list") {
        respond(response, {
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: [{ name: "ping", description: "Ping the server" }] },
        });
        return;
      }
      response.statusCode = 404;
      response.end();
    });

const withHttp = <A, E, R>(
  handler: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void,
  use: (url: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireRelease(
        Effect.promise(() => startHttp(handler)),
        (value) => Effect.sync(() => value.server.close()),
      );
      return yield* use(fixture.url);
    }),
  );

it.effect("probes a stdio server and lists its tools", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ docs: stdio("ok") }));
    const result = yield* probe.probe({ name: "docs" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tools.map((tool) => tool.name)).toEqual(["search", "fetch"]);
    expect(result.tools[0]?.description).toBe("Search the knowledge base");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  }),
);

it.effect("reports a timeout when the server never answers", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ slow: stdio("timeout") }), 300);
    const result = yield* probe.probe({ name: "slow" });

    expect(result).toMatchObject({ ok: false, reason: "timeout" });
  }),
);

it.effect("reports a server that exits with stderr", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ broken: stdio("exit") }));
    const result = yield* probe.probe({ name: "broken" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("failed");
    expect(result.stderrTail).toContain("authentication failed");
  }),
);

it.effect("reports an HTTP 401 without a Bearer challenge as a failure, not a sign-in", () =>
  withHttp(
    (_request, response) => {
      response.statusCode = 401;
      response.end();
    },
    (url) =>
      Effect.gen(function* () {
        const probe = probeFor(settingsWith({ remote: http(url) }));
        const result = yield* probe.probe({ name: "remote" });
        expect(result).toMatchObject({ ok: false, reason: "failed" });
      }),
  ),
);

it.effect("does not follow a redirect with the configured headers", () => {
  const seenByTarget: Array<string | undefined> = [];
  return withHttp(
    (request, response) => {
      seenByTarget.push(request.headers.authorization);
      respond(response, {});
    },
    (targetUrl) =>
      withHttp(
        (_request, response) => {
          response.statusCode = 307;
          response.setHeader("location", targetUrl);
          response.end();
        },
        (url) =>
          Effect.gen(function* () {
            const probe = probeFor(
              settingsWith({
                remote: http(url, [
                  { name: "Authorization", value: "Bearer probe-secret", sensitive: false },
                ]),
              }),
            );
            const result = yield* probe.probe({ name: "remote" });
            expect(result).toMatchObject({ ok: false, reason: "failed" });
            expect(seenByTarget).toHaveLength(0);
          }),
      ),
  );
});

it.effect("reports needs-sign-in for an HTTP 401 with a Bearer challenge", () =>
  withHttp(
    (_request, response) => {
      response.statusCode = 401;
      response.setHeader("www-authenticate", "Bearer");
      response.end();
    },
    (url) =>
      Effect.gen(function* () {
        const probe = probeFor(settingsWith({ remote: http(url) }));
        const result = yield* probe.probe({ name: "remote" });
        expect(result).toMatchObject({ ok: false, reason: "needs-sign-in" });
      }),
  ),
);

it.effect("probes an HTTP server and lists its tools", () =>
  withHttp(
    mcpHandler(() => undefined),
    (url) =>
      Effect.gen(function* () {
        const probe = probeFor(settingsWith({ remote: http(url) }));
        const result = yield* probe.probe({ name: "remote" });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.tools).toEqual([{ name: "ping", description: "Ping the server" }]);
      }),
  ),
);

it.effect("names the variable that is missing", () =>
  Effect.gen(function* () {
    const probe = probeFor(
      settingsWith({
        docs: {
          enabled: true,
          transport: {
            type: "stdio",
            command: process.execPath,
            args: [fakeScript],
            env: [variable("TOKEN", "${MISSING_TOKEN}")],
          },
        },
      }),
    );
    const result = yield* probe.probe({ name: "docs" });

    expect(result).toMatchObject({ ok: false, reason: "missing-variable" });
    if (result.ok) return;
    expect(result.variable).toBe("MISSING_TOKEN");
    expect(result.message).toContain("MISSING_TOKEN");
  }),
);

it.effect("fails when a server lists more tools than the cap", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ many: stdio("many") }));
    const result = yield* probe.probe({ name: "many" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("501");
    expect(result.message).toContain("500");
  }),
);

it.effect("caps a tool description", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ long: stdio("long-description") }));
    const result = yield* probe.probe({ name: "long" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tools[0]?.description).toHaveLength(2_048);
  }),
);

it.effect("scrubs a configured secret from stderr and the message", () =>
  Effect.gen(function* () {
    const secret = "s3cr3t-token-value";
    const probe = probeFor(
      settingsWith({
        broken: stdio("exit", [variable("SECRET_VALUE", secret, true)]),
      }),
    );
    const result = yield* probe.probe({ name: "broken" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stderrTail).toContain("***");
    expect(result.stderrTail).not.toContain(secret);
    expect(result.message).not.toContain(secret);
  }),
);

it.effect("names the configured servers when the requested one is unknown", () =>
  Effect.gen(function* () {
    const probe = probeFor(settingsWith({ docs: stdio("ok") }));
    const result = yield* probe.probe({ name: "nope" });

    expect(result).toMatchObject({ ok: false, reason: "failed" });
    if (result.ok) return;
    expect(result.message).toContain("docs");
  }),
);

it.effect("reports off without probing and caches by config fingerprint", () => {
  let initializes = 0;
  return withHttp(
    mcpHandler(() => {
      initializes += 1;
    }),
    (url) =>
      Effect.gen(function* () {
        const settings = settingsWith({
          remote: http(url),
          disabled: { enabled: false, transport: stdio("exit").transport },
        });
        const ref = yield* Ref.make(settings);
        const probe = makeAgentToolsProbe({
          getSettings: Ref.get(ref),
          environment: { PATH: process.env.PATH, HOME: process.env.HOME },
          platform: "linux",
          timeoutMs: 5_000,
        });

        const first = yield* probe.status({});
        expect(first.servers.find((server) => server.name === "disabled")?.state).toBe("off");
        expect(first.servers.find((server) => server.name === "remote")).toMatchObject({
          state: "connected",
          toolCount: 1,
        });
        const afterFirst = initializes;

        yield* probe.status({});
        expect(initializes).toBe(afterFirst);

        const changed = settingsWith({
          remote: http(url, [variable("X-Test", "1")]),
          disabled: { enabled: false, transport: stdio("exit").transport },
        });
        yield* Ref.set(ref, changed);
        yield* probe.status({});
        expect(initializes).toBe(afterFirst + 1);
      }),
  );
});

it.effect("probes a managed server again after each sign-in", () => {
  const upstream = { rejects: false };
  const handler = mcpHandler(() => undefined);
  return withHttp(
    (request, response) => {
      if (!upstream.rejects) return handler(request, response);
      response.statusCode = 401;
      response.setHeader("www-authenticate", "Bearer");
      response.end();
    },
    (url) =>
      Effect.gen(function* () {
        const signedInAt = yield* Ref.make<string | undefined>(undefined);
        const probe = makeAgentToolsProbe({
          getSettings: Effect.succeed(
            settingsWith({
              remote: { enabled: true, transport: { type: "http", url, headers: [], oauth: true } },
            }),
          ),
          environment: { PATH: process.env.PATH, HOME: process.env.HOME },
          platform: "linux",
          timeoutMs: 5_000,
          oauth: {
            status: ({ owner, server }) =>
              Ref.get(signedInAt).pipe(
                Effect.map((at) =>
                  at === undefined
                    ? { owner, server, state: "signed-out" as const }
                    : {
                        owner,
                        server,
                        state: "signed-in" as const,
                        expiresAt: null,
                        signedInAt: at,
                      },
                ),
              ),
            accessToken: () =>
              Ref.get(signedInAt).pipe(
                Effect.map((at) =>
                  at === undefined ? Option.none() : Option.some({ authorization: "Bearer token" }),
                ),
              ),
            markManaged: () => Effect.void,
          },
        });
        const state = Effect.map(probe.status({}), (result) => result.servers[0]?.state);

        expect(yield* state).toBe("needs-sign-in");
        yield* Ref.set(signedInAt, "2026-03-17T19:00:00.000Z");
        expect(yield* state).toBe("connected");

        // The server forgets the token, which Houston still holds as signed in.
        upstream.rejects = true;
        yield* Ref.set(signedInAt, "2026-03-17T19:10:00.000Z");
        expect(yield* state).toBe("needs-sign-in");
        upstream.rejects = false;
        expect(yield* state).toBe("needs-sign-in");
        yield* Ref.set(signedInAt, "2026-03-17T19:20:00.000Z");
        expect(yield* state).toBe("connected");
      }),
  );
});
