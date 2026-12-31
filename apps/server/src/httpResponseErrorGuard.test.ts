// Exercise the raw Node HTTP boundary before Effect attaches serving handlers.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { it as effectIt } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { afterEach, describe, expect, it } from "vite-plus/test";

import * as HttpResponseErrorGuard from "./httpResponseErrorGuard.ts";

const { guardHttpResponseWriteErrors } = HttpResponseErrorGuard;

const servers: NodeHttp.Server[] = [];
const requests: NodeHttp.ClientRequest[] = [];
const sockets: NodeNet.Socket[] = [];

function listen(server: NodeHttp.Server): Promise<number> {
  servers.push(server);
  server.on("connection", (socket) => sockets.push(socket));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as NodeNet.AddressInfo).port);
    });
  });
}

function fetchResponse(
  port: number,
  path: string,
  upgrade = false,
): Promise<NodeHttp.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = NodeHttp.get(
      {
        host: "127.0.0.1",
        port,
        path,
        agent: false,
        headers: upgrade
          ? {
              connection: "Upgrade",
              upgrade: "websocket",
              "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
              "sec-websocket-version": "13",
            }
          : {},
      },
      (response) => {
        response.on("error", reject);
        response.on("end", () => resolve(response));
        response.resume();
      },
    );
    requests.push(request);
    request.on("error", reject);
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response);
    });
  });
}

function fetchStatus(port: number, path: string): Promise<number> {
  return fetchResponse(port, path).then((response) => response.statusCode ?? 0);
}

function sendExpectContinue(
  port: number,
  path: string,
  body: string,
): Promise<{ readonly statusCode: number; readonly body: string; readonly sawContinue: boolean }> {
  return new Promise((resolve, reject) => {
    let sawContinue = false;
    const request = NodeHttp.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        agent: false,
        headers: {
          expect: "100-continue",
          "content-length": Buffer.byteLength(body),
          "content-type": "text/plain",
        },
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("error", reject);
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            sawContinue,
          }),
        );
      },
    );
    requests.push(request);
    request.on("error", reject);
    request.on("continue", () => {
      sawContinue = true;
      request.end(body);
    });
    request.flushHeaders();
  });
}

afterEach(async () => {
  for (const request of requests.splice(0)) {
    request.destroy();
  }
  for (const socket of sockets.splice(0)) {
    socket.destroy();
  }
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

describe("guardHttpResponseWriteErrors", () => {
  it("contains an upgrade socket write failure instead of crashing the process", async () => {
    const writeErrors: unknown[] = [];
    const failureObserved = Promise.withResolvers<void>();
    const server = guardHttpResponseWriteErrors(NodeHttp.createServer(), (error) => {
      writeErrors.push(error);
      failureObserved.resolve();
    });

    server.on("upgrade", (_request, socket) => {
      // Node's HTTP server no longer listens for errors on an upgraded socket.
      socket.destroy(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    });

    const port = await listen(server);

    const client = NodeNet.connect(port, "127.0.0.1", () => {
      client.write(
        [
          "GET /rpc HTTP/1.1",
          "Host: 127.0.0.1",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
      );
    });
    sockets.push(client);
    client.on("error", () => {});

    await failureObserved.promise;
    client.destroy();

    expect(writeErrors).toHaveLength(1);
    expect(writeErrors[0]).toBeInstanceOf(Error);
    expect((writeErrors[0] as NodeJS.ErrnoException).code).toBe("EPIPE");

    server.on("request", (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    });
    await expect(fetchStatus(port, "/")).resolves.toBe(200);
  });
});

describe("rejectRequestsUntilServing", () => {
  it("rejects early HTTP and upgrades, then hands each off to its serving handler", async () => {
    const writeErrors: unknown[] = [];
    const server = HttpResponseErrorGuard.rejectRequestsUntilServing(
      guardHttpResponseWriteErrors(NodeHttp.createServer(), (error) => writeErrors.push(error)),
    );
    const port = await listen(server);

    const earlyHttp = await fetchResponse(port, "/");
    expect(earlyHttp.statusCode).toBe(503);
    expect(earlyHttp.headers["retry-after"]).toBe("1");

    const earlyUpgrade = await fetchResponse(port, "/rpc", true);
    expect(earlyUpgrade.statusCode).toBe(503);
    expect(earlyUpgrade.headers["retry-after"]).toBe("1");

    server.on("request", (_request, response) => response.writeHead(204).end());

    const servingHttp = await fetchResponse(port, "/");
    expect(servingHttp.statusCode).toBe(204);
    expect(servingHttp.headers["retry-after"]).toBeUndefined();

    const pendingUpgrade = await fetchResponse(port, "/rpc", true);
    expect(pendingUpgrade.statusCode).toBe(503);
    expect(pendingUpgrade.headers["retry-after"]).toBe("1");

    server.on("upgrade", (_request, socket) => {
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });

    const servingUpgrade = await fetchResponse(port, "/rpc", true);
    expect(servingUpgrade.statusCode).toBe(101);
    expect(servingUpgrade.headers["retry-after"]).toBeUndefined();
    expect(writeErrors).toEqual([]);
  });
});

describe("observeFirstHttpAnswer", () => {
  it("fires once after the first served HTTP response and ignores early 503 rejections", async () => {
    let calls = 0;
    const server = HttpResponseErrorGuard.observeFirstHttpAnswer(
      HttpResponseErrorGuard.rejectRequestsUntilServing(
        guardHttpResponseWriteErrors(NodeHttp.createServer()),
      ),
      () => {
        calls += 1;
      },
    );
    const port = await listen(server);

    const earlyHttp = await fetchResponse(port, "/");
    expect(earlyHttp.statusCode).toBe(503);
    expect(calls).toBe(0);

    server.on("request", (_request, response) => response.writeHead(200).end("ok"));

    const firstServed = await fetchResponse(port, "/");
    expect(firstServed.statusCode).toBe(200);
    expect(calls).toBe(1);

    const secondServed = await fetchResponse(port, "/");
    expect(secondServed.statusCode).toBe(200);
    expect(calls).toBe(1);
  });

  effectIt.live(
    "fires once on a normal first served request through real NodeHttpServer wiring",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let calls = 0;
          let rawServer: NodeHttp.Server | undefined;
          const httpServer = yield* NodeHttpServer.make(
            () => {
              rawServer = HttpResponseErrorGuard.observeFirstHttpAnswer(
                HttpResponseErrorGuard.rejectRequestsUntilServing(
                  guardHttpResponseWriteErrors(NodeHttp.createServer()),
                ),
                () => {
                  calls += 1;
                },
              );
              return rawServer;
            },
            { host: "127.0.0.1", port: 0 },
          );
          yield* httpServer.serve(Effect.succeed(HttpServerResponse.text("ok")));
          if (!("port" in httpServer.address)) {
            throw new Error(`Expected inet address with port, got ${httpServer.address._tag}`);
          }
          const { port } = httpServer.address;

          const first = yield* Effect.promise(() => fetchResponse(port, "/"));
          expect(first.statusCode).toBe(200);
          expect(calls).toBe(1);

          const second = yield* Effect.promise(() => fetchResponse(port, "/"));
          expect(second.statusCode).toBe(200);
          expect(calls).toBe(1);

          const afterContinue = yield* Effect.promise(() =>
            sendExpectContinue(port, "/continue", "second"),
          );
          expect(afterContinue.statusCode).toBe(200);
          expect(calls).toBe(1);
          expect(rawServer?.listenerCount("checkContinue")).toBe(1);
        }),
      ),
  );

  effectIt.live(
    "fires once when the first served request uses Expect: 100-continue through NodeHttpServer",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let calls = 0;
          let rawServer: NodeHttp.Server | undefined;
          const httpServer = yield* NodeHttpServer.make(
            () => {
              rawServer = HttpResponseErrorGuard.observeFirstHttpAnswer(
                HttpResponseErrorGuard.rejectRequestsUntilServing(
                  guardHttpResponseWriteErrors(NodeHttp.createServer()),
                ),
                () => {
                  calls += 1;
                },
              );
              return rawServer;
            },
            { host: "127.0.0.1", port: 0 },
          );
          yield* httpServer.serve(
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest;
              const body = yield* request.text;
              return HttpServerResponse.text(body || "ok");
            }),
          );
          if (!("port" in httpServer.address)) {
            throw new Error(`Expected inet address with port, got ${httpServer.address._tag}`);
          }
          const { port } = httpServer.address;

          const first = yield* Effect.promise(() =>
            sendExpectContinue(port, "/upload", "hello-continue"),
          );
          expect(first.sawContinue).toBe(true);
          expect(first.statusCode).toBe(200);
          expect(first.body).toBe("hello-continue");
          expect(calls).toBe(1);

          const second = yield* Effect.promise(() => fetchResponse(port, "/"));
          expect(second.statusCode).toBe(200);
          expect(calls).toBe(1);
          expect(rawServer?.listenerCount("checkContinue")).toBe(1);
        }),
      ),
  );
});
