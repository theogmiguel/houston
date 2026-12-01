import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { HttpClientResponse, HttpServerRequest } from "effect/http";
import { HttpClient, HttpClientRequest, HttpRouter, HttpServerResponse } from "effect/http";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { requestUrl } from "../../requestUrl.ts";
import { McpOAuthClient } from "./client.ts";
import { McpUpstreamServers } from "./servers.ts";

export const MCP_UPSTREAM_PREFIX = "/mcp/upstream/";

const OWNER_PATTERN = /^(?:environment|project:\S+)$/u;

/**
 * Headers that must not reach the upstream: hop-by-hop headers belong to one connection,
 * `authorization` is the caller's Houston credential, and `cookie` is the browser's, not the
 * configured server's.
 */
const REQUEST_HEADERS_TO_DROP = new Set([
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Hop-by-hop and length headers are recomputed by the response the agent receives. */
const RESPONSE_HEADERS_TO_DROP = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

interface UpstreamTarget {
  readonly owner: string;
  readonly server: string;
}

const parseTarget = (request: HttpServerRequest.HttpServerRequest): UpstreamTarget | undefined => {
  const url = requestUrl(request);
  if (Option.isNone(url) || !url.value.pathname.startsWith(MCP_UPSTREAM_PREFIX)) return undefined;
  const segments = url.value.pathname.slice(MCP_UPSTREAM_PREFIX.length).split("/");
  if (segments.length !== 2 || segments[0] === undefined || segments[1] === undefined) {
    return undefined;
  }
  try {
    const owner = decodeURIComponent(segments[0]);
    const server = decodeURIComponent(segments[1]);
    return OWNER_PATTERN.test(owner) && server.length > 0 ? { owner, server } : undefined;
  } catch {
    return undefined;
  }
};

const notFound = () =>
  HttpServerResponse.jsonUnsafe(
    {
      error: "mcp_upstream_not_found",
      message: `No remote MCP server is configured at this address. Expected ${MCP_UPSTREAM_PREFIX}<owner>/<server>.`,
    },
    { status: 404, headers: { "cache-control": "no-store" } },
  );

const needsSignIn = (server: string, reason: string) =>
  HttpServerResponse.jsonUnsafe(
    {
      error: "mcp_upstream_needs_sign_in",
      message: `${server} needs a sign-in in Houston before agents can use it. ${reason}`,
    },
    { status: 401, headers: { "cache-control": "no-store" } },
  );

const upstreamFailure = (server: string, cause: string) =>
  HttpServerResponse.jsonUnsafe(
    {
      error: "mcp_upstream_unreachable",
      message: `Houston could not reach ${server}: ${cause}`,
    },
    { status: 502, headers: { "cache-control": "no-store" } },
  );

const copyHeaders = (headers: Readonly<Record<string, string>>, drop: ReadonlySet<string>) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !drop.has(name.toLowerCase())));

const forward = Effect.fn("McpUpstreamProxy.forward")(function* (
  http: HttpClient.HttpClient,
  input: {
    readonly method: "POST" | "GET" | "DELETE";
    readonly target: string;
    readonly request: HttpServerRequest.HttpServerRequest;
    readonly authorization: string;
  },
) {
  const headers = {
    ...copyHeaders(input.request.headers, REQUEST_HEADERS_TO_DROP),
    authorization: input.authorization,
  };
  let outbound = HttpClientRequest.make(input.method)(input.target).pipe(
    HttpClientRequest.setHeaders(headers),
  );
  if (input.method === "POST") {
    outbound = HttpClientRequest.bodyStream(outbound, input.request.stream);
  }
  return yield* http.execute(outbound);
});

const streamThrough = (response: HttpClientResponse.HttpClientResponse) => {
  const headers = copyHeaders(response.headers, RESPONSE_HEADERS_TO_DROP);
  return response.status === 204 || response.status === 304
    ? HttpServerResponse.empty({ status: response.status, headers })
    : HttpServerResponse.stream(response.stream.pipe(Stream.orDie), {
        status: response.status,
        headers,
      });
};

/** `/mcp/upstream/<owner>/<server>`: Houston's credential in, the upstream's token on. */
export const makeProxyRouteLayer = () =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      const authenticator = yield* McpHttpServer.McpRequestAuthenticator;
      const servers = yield* McpUpstreamServers;
      const oauth = yield* McpOAuthClient;
      const http = yield* HttpClient.HttpClient;

      const handler = Effect.fn("McpUpstreamProxy.handler")(function* (
        request: HttpServerRequest.HttpServerRequest,
      ) {
        const target = parseTarget(request);
        const authenticated = yield* authenticator.authenticate(request);
        if (authenticated === undefined) {
          return McpHttpServer.mcpUnauthorized({
            request,
            presentedToken: (request.headers.authorization ?? "").length > 0,
            offerOAuth: false,
          });
        }
        if (target === undefined) return notFound();
        const method = request.method;
        if (method !== "POST" && method !== "GET" && method !== "DELETE") {
          return HttpServerResponse.jsonUnsafe(
            { error: "mcp_upstream_method_not_allowed", message: "Use POST, GET or DELETE." },
            { status: 405, headers: { "cache-control": "no-store", allow: "POST, GET, DELETE" } },
          );
        }
        const configured = yield* servers.resolve(target.owner, target.server);
        if (configured === undefined) return notFound();
        const token = yield* oauth.accessToken(target).pipe(Effect.option);
        if (Option.isNone(token) || Option.isNone(token.value)) {
          const status = yield* oauth.status(target).pipe(Effect.option);
          const reason =
            Option.isSome(status) && status.value.state === "needs-sign-in"
              ? status.value.reason
              : "Sign in again.";
          return needsSignIn(target.server, reason);
        }

        const send = (authorization: string) =>
          forward(http, { method, target: configured.url, request, authorization });
        const first = yield* send(token.value.value.authorization).pipe(Effect.option);
        if (Option.isNone(first)) {
          return upstreamFailure(target.server, "the request failed before a response arrived.");
        }
        if (first.value.status !== 401) return streamThrough(first.value);
        // A rejected token is refreshed once. The body is discarded; it may echo the token.
        yield* first.value.text.pipe(Effect.timeout("2 seconds"), Effect.ignore);
        const refreshed = yield* oauth.refreshAfterRejection(target).pipe(Effect.option);
        if (Option.isNone(refreshed) || Option.isNone(refreshed.value)) {
          const status = yield* oauth.status(target).pipe(Effect.option);
          const reason =
            Option.isSome(status) && status.value.state === "needs-sign-in"
              ? status.value.reason
              : "Sign in again.";
          return needsSignIn(target.server, reason);
        }
        const retried = yield* send(refreshed.value.value.authorization).pipe(Effect.option);
        return Option.isNone(retried)
          ? upstreamFailure(target.server, "the retry failed before a response arrived.")
          : streamThrough(retried.value);
      });

      yield* router.add("POST", `${MCP_UPSTREAM_PREFIX}*`, handler);
      yield* router.add("GET", `${MCP_UPSTREAM_PREFIX}*`, handler);
      yield* router.add("DELETE", `${MCP_UPSTREAM_PREFIX}*`, handler);
    }),
  );

export const routeLayer = makeProxyRouteLayer();
