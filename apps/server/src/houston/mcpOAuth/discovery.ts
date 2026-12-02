import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";

import { describeBoundedBodyFailure, readBoundedText } from "./boundedBody.ts";

/** Discovery talks to a remote server, so a hung endpoint must not hold the sign-in forever. */
const DISCOVERY_TIMEOUT = "10 seconds";
// Metadata and registration documents are a few kilobytes; this leaves room for long scope lists.
const MAX_DISCOVERY_RESPONSE_BYTES = 256 * 1024;

const CHALLENGE_PARAM = /(?:^|[,\s])resource_metadata\s*=\s*"([^"]+)"/iu;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const TRAILING_PATH_SLASHES = /\/+$/u;

export class McpOAuthDiscoveryError extends Error {
  readonly _tag = "McpOAuthDiscoveryError";
}

const failure = (message: string) => new McpOAuthDiscoveryError(message);

const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

/** RFC 9728 puts the well-known segment before the resource path; many servers also answer at the root. */
const wellKnownUrl = (base: string, segment: string): string => {
  const url = new URL(base);
  const path = url.pathname.replace(TRAILING_PATH_SLASHES, "");
  return `${url.origin}/.well-known/${segment}${path}`;
};

const oidcConfigUrl = (issuer: string): string => {
  const url = new URL(issuer);
  const path = url.pathname.replace(TRAILING_PATH_SLASHES, "");
  return `${url.origin}${path}/.well-known/openid-configuration`;
};

const ProtectedResourceMetadata = Schema.Struct({
  resource: Schema.optionalKey(Schema.String),
  authorization_servers: Schema.optionalKey(Schema.Array(Schema.String)),
  scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});
type ProtectedResourceMetadata = typeof ProtectedResourceMetadata.Type;

const AuthorizationServerMetadata = Schema.Struct({
  issuer: Schema.optionalKey(Schema.String),
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.optionalKey(Schema.String),
  revocation_endpoint: Schema.optionalKey(Schema.String),
  scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_methods_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type AuthorizationServerMetadata = typeof AuthorizationServerMetadata.Type;

const RegistrationResponse = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});

export interface McpOAuthDiscovery {
  readonly resource: string;
  readonly scopes: ReadonlyArray<string>;
  readonly metadata: AuthorizationServerMetadata;
}

/** The `resource_metadata` a 401 challenge advertises, if any. */
export const resourceMetadataFromChallenge = (
  wwwAuthenticate: string | undefined,
): Option.Option<string> => {
  if (wwwAuthenticate === undefined) return Option.none();
  const match = CHALLENGE_PARAM.exec(wwwAuthenticate);
  if (match?.[1] === undefined || !isHttpUrl(match[1])) return Option.none();
  return Option.some(match[1]);
};

const readJson = <A>(
  response: HttpClientResponse.HttpClientResponse,
  decode: (input: unknown) => Option.Option<A>,
  expected: string,
): Effect.Effect<A, McpOAuthDiscoveryError> =>
  response.status >= 200 && response.status < 300
    ? readBoundedText(response, MAX_DISCOVERY_RESPONSE_BYTES).pipe(
        Effect.mapError((cause) =>
          failure(`Reading ${expected} returned ${describeBoundedBodyFailure(cause)}.`),
        ),
        Effect.flatMap((text) =>
          Effect.mapError(Effect.fromOption(decodeJson(text)), () =>
            failure(`Reading ${expected} returned a body that is not JSON.`),
          ),
        ),
        Effect.flatMap((body) =>
          Effect.mapError(Effect.fromOption(decode(body)), () =>
            failure(`${expected} did not have the shape it must.`),
          ),
        ),
      )
    : readBoundedText(response, MAX_DISCOVERY_RESPONSE_BYTES).pipe(
        Effect.ignore,
        Effect.andThen(
          Effect.fail(failure(`Reading ${expected} returned HTTP ${response.status}.`)),
        ),
      );

const getJson = <A>(
  http: HttpClient.HttpClient,
  url: string,
  decode: (input: unknown) => Option.Option<A>,
  expected: string,
): Effect.Effect<A, McpOAuthDiscoveryError> =>
  http.get(url, { headers: { accept: "application/json" } }).pipe(
    Effect.mapError((cause) => failure(`Reaching ${new URL(url).origin} failed: ${cause.message}`)),
    Effect.flatMap((response) => readJson(response, decode, expected)),
    Effect.timeout(DISCOVERY_TIMEOUT),
    Effect.catchTags({
      TimeoutError: () =>
        Effect.fail(failure(`Reading ${expected} timed out after ${DISCOVERY_TIMEOUT}.`)),
    }),
  );

const probeChallenge = (
  http: HttpClient.HttpClient,
  resource: string,
): Effect.Effect<Option.Option<string>> =>
  http
    .post(resource, {
      headers: { accept: "application/json" },
      body: HttpBody.text("{}", "application/json"),
    })
    .pipe(
      Effect.map((response) =>
        response.status === 401
          ? resourceMetadataFromChallenge(response.headers["www-authenticate"])
          : Option.none(),
      ),
      Effect.timeout(DISCOVERY_TIMEOUT),
      Effect.orElseSucceed(() => Option.none()),
    );

const findProtectedResource = Effect.fn("McpOAuthDiscovery.findProtectedResource")(function* (
  http: HttpClient.HttpClient,
  resource: string,
): Effect.fn.Return<ProtectedResourceMetadata | undefined> {
  const challenged = yield* probeChallenge(http, resource);
  const candidates = [
    ...(Option.isSome(challenged) ? [challenged.value] : []),
    wellKnownUrl(resource, "oauth-protected-resource"),
    wellKnownUrl(new URL(resource).origin, "oauth-protected-resource"),
  ];
  for (const candidate of new Set(candidates)) {
    const found = yield* getJson(
      http,
      candidate,
      Schema.decodeUnknownOption(ProtectedResourceMetadata),
      `the protected resource metadata of ${new URL(resource).origin}`,
    ).pipe(Effect.option);
    if (Option.isSome(found)) return found.value;
  }
  return undefined;
});

const findAuthorizationServer = Effect.fn("McpOAuthDiscovery.findAuthorizationServer")(function* (
  http: HttpClient.HttpClient,
  issuer: string,
): Effect.fn.Return<Option.Option<AuthorizationServerMetadata>> {
  const candidates = [
    wellKnownUrl(issuer, "oauth-authorization-server"),
    wellKnownUrl(new URL(issuer).origin, "oauth-authorization-server"),
    oidcConfigUrl(issuer),
  ];
  for (const candidate of new Set(candidates)) {
    const found = yield* getJson(
      http,
      candidate,
      Schema.decodeUnknownOption(AuthorizationServerMetadata),
      `the authorization server metadata of ${new URL(issuer).origin}`,
    ).pipe(Effect.option);
    if (Option.isSome(found)) {
      const metadata = found.value;
      if (
        !isHttpUrl(metadata.authorization_endpoint) ||
        !isHttpUrl(metadata.token_endpoint) ||
        (metadata.registration_endpoint !== undefined &&
          !isHttpUrl(metadata.registration_endpoint)) ||
        (metadata.revocation_endpoint !== undefined && !isHttpUrl(metadata.revocation_endpoint))
      ) {
        continue;
      }
      return Option.some(metadata);
    }
  }
  return Option.none();
});

/**
 * RFC 9728 then RFC 8414, with the OpenID configuration as the fallback many servers still
 * publish. A server that publishes no protected-resource metadata is treated as its own
 * authorization server, which is what the header-less deployments in the wild do.
 */
export const discoverMcpOAuth = Effect.fn("McpOAuthDiscovery.discoverMcpOAuth")(function* (
  http: HttpClient.HttpClient,
  resource: string,
): Effect.fn.Return<McpOAuthDiscovery, McpOAuthDiscoveryError> {
  if (!isHttpUrl(resource)) {
    return yield* Effect.fail(failure(`The server URL ${resource} is not an http or https URL.`));
  }
  const protectedResource = yield* findProtectedResource(http, resource);
  const issuers =
    protectedResource?.authorization_servers?.filter(isHttpUrl) ??
    (protectedResource === undefined ? [new URL(resource).origin] : []);
  if (issuers.length === 0) {
    return yield* Effect.fail(
      failure(
        `The protected resource metadata for ${new URL(resource).origin} names no authorization server.`,
      ),
    );
  }
  for (const issuer of issuers) {
    const metadata = yield* findAuthorizationServer(http, issuer);
    if (Option.isSome(metadata)) {
      return {
        resource,
        scopes: protectedResource?.scopes_supported ?? metadata.value.scopes_supported ?? [],
        metadata: metadata.value,
      };
    }
  }
  return yield* Effect.fail(
    failure(
      `Couldn't find authorization server metadata for ${issuers.map((issuer) => new URL(issuer).origin).join(", ")}.`,
    ),
  );
});

/** RFC 7591 dynamic client registration, open to public PKCE clients by default. */
export const registerClient = Effect.fn("McpOAuthDiscovery.registerClient")(function* (
  http: HttpClient.HttpClient,
  input: {
    readonly registrationEndpoint: string;
    readonly redirectUri: string;
    readonly scopes: ReadonlyArray<string>;
  },
): Effect.fn.Return<
  {
    readonly clientId: string;
    readonly clientSecret: string | undefined;
    readonly authMethod: "none" | "client_secret_basic";
  },
  McpOAuthDiscoveryError
> {
  const body = {
    client_name: "Houston",
    redirect_uris: [input.redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...(input.scopes.length === 0 ? {} : { scope: input.scopes.join(" ") }),
  };
  const response = yield* http
    .post(input.registrationEndpoint, {
      headers: { accept: "application/json" },
      body: HttpBody.text(encodeJson(body), "application/json"),
    })
    .pipe(
      Effect.mapError((cause) =>
        failure(
          `Registering Houston with ${new URL(input.registrationEndpoint).origin} failed: ${cause.message}`,
        ),
      ),
      Effect.timeout(DISCOVERY_TIMEOUT),
      Effect.catchTags({
        TimeoutError: () =>
          Effect.fail(
            failure(
              `Registering Houston with ${new URL(input.registrationEndpoint).origin} timed out after ${DISCOVERY_TIMEOUT}.`,
            ),
          ),
      }),
    );
  if (response.status !== 200 && response.status !== 201) {
    return yield* readBoundedText(response, MAX_DISCOVERY_RESPONSE_BYTES).pipe(
      Effect.ignore,
      Effect.andThen(
        Effect.fail(
          failure(
            `Registering Houston with ${new URL(input.registrationEndpoint).origin} returned HTTP ${response.status}.`,
          ),
        ),
      ),
    );
  }
  const registered = yield* readJson(
    response,
    Schema.decodeUnknownOption(RegistrationResponse),
    "the registration response",
  );
  const method = registered.token_endpoint_auth_method ?? "none";
  return {
    clientId: registered.client_id,
    clientSecret: registered.client_secret,
    authMethod: method === "client_secret_basic" ? "client_secret_basic" : "none",
  };
});
