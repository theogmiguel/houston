// These guards run on the raw Node HTTP server before Effect handles requests.
// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

export function guardHttpResponseWriteErrors<T extends NodeHttp.Server>(
  server: T,
  onError?: (error: unknown) => void,
): T {
  server.on("request", (_request, response) => {
    response.on("error", (error) => {
      onError?.(error);
    });
  });
  server.on("upgrade", (_request, socket) => {
    socket.on("error", (error) => {
      onError?.(error);
    });
  });
  return server;
}

/**
 * NodeHttpServer listens before serve() attaches its handlers, so requests in
 * between would hang. Install this after the write-error guards so only the
 * serving handlers trigger the handoff.
 */
export function rejectRequestsUntilServing<T extends NodeHttp.Server>(server: T): T {
  const rejectRequest = (_request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    response.writeHead(503, { "retry-after": "1", connection: "close" }).end();
  };
  const rejectUpgrade = (_request: NodeHttp.IncomingMessage, socket: NodeStream.Duplex) => {
    socket.end(
      "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
  };
  server.on("request", rejectRequest);
  server.on("upgrade", rejectUpgrade);
  // Node emits newListener before adding the handler, making the handoff synchronous.
  server.on("newListener", function onNewListener(event) {
    if (event === "request") server.off("request", rejectRequest);
    if (event === "upgrade") server.off("upgrade", rejectUpgrade);
    if (
      !server.listeners("request").includes(rejectRequest) &&
      !server.listeners("upgrade").includes(rejectUpgrade)
    ) {
      server.off("newListener", onNewListener);
    }
  });
  return server;
}

/**
 * Invokes `onFirstAnswer` once when the first HTTP response finishes after a downstream
 * `request` or `checkContinue` listener attaches (such as `NodeHttpServer`'s listeners).
 * Install after `rejectRequestsUntilServing` so it does not trigger the handoff early.
 */
export function observeFirstHttpAnswer<T extends NodeHttp.Server>(
  server: T,
  onFirstAnswer: () => void,
): T {
  let answered = false;
  let observingRequest = false;
  let observingCheckContinue = false;

  const detach = () => {
    server.off("newListener", onNewListener);
    if (observingRequest) {
      observingRequest = false;
      server.off("request", onResponse);
    }
    if (observingCheckContinue) {
      observingCheckContinue = false;
      server.off("checkContinue", onResponse);
    }
  };

  const onResponse = (_request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    response.once("finish", () => {
      if (answered) return;
      answered = true;
      detach();
      onFirstAnswer();
    });
  };

  function onNewListener(event: string | symbol, listener: (...args: Array<unknown>) => void) {
    if (answered || listener === onResponse) return;
    if (event === "request" && !observingRequest) {
      observingRequest = true;
      server.on("request", onResponse);
    } else if (event === "checkContinue" && !observingCheckContinue) {
      observingCheckContinue = true;
      server.on("checkContinue", onResponse);
    }
    if (observingRequest && observingCheckContinue) {
      server.off("newListener", onNewListener);
    }
  }

  server.on("newListener", onNewListener);
  return server;
}
