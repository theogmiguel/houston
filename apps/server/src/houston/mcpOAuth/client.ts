// @effect-diagnostics nodeBuiltinImport:off -- the loopback callback listener is a plain `node:http` server.
// @effect-diagnostics globalTimers:off -- the listener's TTL timer lives outside the Effect runtime.
// @effect-diagnostics runEffectInsideEffect:off -- the listener's HTTP callback runs the completion itself.
import {
  HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH,
  HoustonMcpOAuthError,
  type HoustonMcpOAuthCompleteSignInInput,
  type HoustonMcpOAuthCompleteSignInResult,
  type HoustonMcpOAuthSignInInput,
  type HoustonMcpOAuthSignInResult,
  type HoustonMcpOAuthSignOutInput,
  type HoustonMcpOAuthSignOutResult,
  type HoustonMcpOAuthStatus,
  type HoustonMcpOAuthStatusInput,
} from "@houston-app/contracts";
import { oauthCallbackUrl } from "@houston-app/shared/oauthCallback";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as NodeHttp from "node:http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import {
  type AuthorizationServerMetadata,
  discoverMcpOAuth,
  McpOAuthDiscoveryError,
  registerClient,
} from "./discovery.ts";
import { describeBoundedBodyFailure, readBoundedText } from "./boundedBody.ts";
import { makeCodeVerifier, s256Challenge } from "./pkce.ts";
import {
  readAccess,
  readClient,
  readRefresh,
  removeSecret,
  type StoredAccess,
  type StoredClient,
  type StoredRefresh,
  writeAccess,
  writeClient,
  writeRefresh,
} from "./storage.ts";
import { McpUpstreamServers } from "./servers.ts";

/**
 * A stable loopback redirect keeps one client registration valid across sign-ins and across
 * both callback paths. A browser on another machine shows an error page at this address and
 * the user pastes it back.
 */
const LOOPBACK_REDIRECT_URI = "http://127.0.0.1:27184/oauth/callback";
const LOOPBACK_CALLBACK_PATH = "/oauth/callback";

/** A sign-in left half-finished is forgotten after ten minutes; the user starts it again. */
const SIGN_IN_FLOW_TTL_MS = 10 * 60 * 1000;

/** Refresh a little before expiry so a request is not sent with a token about to lapse. */
const REFRESH_LEEWAY_MS = 30_000;

/** A token response above this size is pathological; bound it before parsing or logging. */
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const ERROR_CODE_PATTERN = /^[a-z_]{1,64}$/u;

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  refresh_token: Schema.optionalKey(Schema.String),
});
type TokenResponse = typeof TokenResponse.Type;

const SuccessPage =
  "<!doctype html><meta charset=utf-8><title>Signed in</title><p>Houston is signed in to this MCP server. You can close this tab.";

interface PendingFlow {
  readonly owner: string;
  readonly server: string;
  readonly resource: string;
  readonly verifier: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly scopes: ReadonlyArray<string>;
  readonly metadata: AuthorizationServerMetadata;
  readonly client: StoredClient;
  readonly expiresAtMs: number;
  closeListener?: () => void;
}

export interface McpOAuthAuthorization {
  readonly authorization: string;
}

/** What a background refresh pass found for one sign-in. */
export type McpOAuthRefreshAhead =
  | { readonly state: "not-signed-in" }
  | { readonly state: "fresh"; readonly expiresAtMs: number | null }
  | { readonly state: "refreshed"; readonly expiresAtMs: number | null }
  | { readonly state: "failed"; readonly reason: string };

export class McpOAuthClient extends Context.Service<
  McpOAuthClient,
  {
    readonly status: (
      input: HoustonMcpOAuthStatusInput,
    ) => Effect.Effect<HoustonMcpOAuthStatus, HoustonMcpOAuthError>;
    readonly signIn: (
      input: HoustonMcpOAuthSignInInput,
    ) => Effect.Effect<HoustonMcpOAuthSignInResult, HoustonMcpOAuthError>;
    readonly completeSignIn: (
      input: HoustonMcpOAuthCompleteSignInInput,
    ) => Effect.Effect<HoustonMcpOAuthCompleteSignInResult, HoustonMcpOAuthError>;
    readonly signOut: (
      input: HoustonMcpOAuthSignOutInput,
    ) => Effect.Effect<HoustonMcpOAuthSignOutResult, HoustonMcpOAuthError>;
    /** The bearer to send upstream, refreshing first when the stored access token has expired. */
    readonly accessToken: (input: {
      readonly owner: string;
      readonly server: string;
    }) => Effect.Effect<Option.Option<McpOAuthAuthorization>, HoustonMcpOAuthError>;
    /** A forced refresh after the upstream rejected the current token; callers share one. */
    readonly refreshAfterRejection: (input: {
      readonly owner: string;
      readonly server: string;
    }) => Effect.Effect<Option.Option<McpOAuthAuthorization>, HoustonMcpOAuthError>;
    /**
     * Refreshes a stored sign-in whose access token expires within `leadMs` (or already has),
     * with no request in flight. It shares one refresh with any request-triggered caller and
     * leaves a failed sign-in in the same needs-sign-in state a request would.
     */
    readonly refreshAhead: (input: {
      readonly owner: string;
      readonly server: string;
      readonly leadMs: number;
    }) => Effect.Effect<McpOAuthRefreshAhead, HoustonMcpOAuthError>;
  }
>()("@houston-app/cli/houston/mcpOAuth/client/McpOAuthClient") {}

const keyOf = (owner: string, server: string) => `${owner}\u0000${server}`;

/** Tokens are bound to the server URL they were issued for; compare the normalized form. */
const normalizeResource = (raw: string): string | undefined => {
  try {
    return new URL(raw).toString();
  } catch {
    return undefined;
  }
};

const tokenEndpointAuth = (client: StoredClient): Record<string, string> =>
  client.authMethod === "client_secret_basic" && client.clientSecret !== undefined
    ? {
        authorization: `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")}`,
      }
    : {};

const decodeTokenJson = Schema.decodeUnknownOption(Schema.fromJsonString(TokenResponse));
const decodeErrorJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

/**
 * Why a token endpoint reply was not usable. `rejectsGrant` is true only when the server said
 * the credential itself is dead; every other failure may pass, so the tokens stay.
 */
interface TokenResponseFailure {
  readonly reason: string;
  readonly rejectsGrant: boolean;
}

/** RFC 6749 §5.2: the two error codes that mean the refresh token or client is permanently bad. */
const GRANT_REJECTING_ERRORS: ReadonlySet<string> = new Set(["invalid_grant", "invalid_client"]);

const rejectsGrant = (status: number, text: string): boolean => {
  if (status !== 400 && status !== 401) return false;
  const body = decodeErrorJson(text);
  if (Option.isSome(body)) return GRANT_REJECTING_ERRORS.has(body.value.error);
  const error = new URLSearchParams(text).get("error");
  return error !== null && GRANT_REJECTING_ERRORS.has(error);
};

const readTokenResponse = Effect.fn("McpOAuth.readTokenResponse")(function* (
  response: HttpClientResponse.HttpClientResponse,
): Effect.fn.Return<TokenResponse, TokenResponseFailure> {
  const transient = (reason: string): TokenResponseFailure => ({ reason, rejectsGrant: false });
  const text = yield* readBoundedText(response, MAX_TOKEN_RESPONSE_BYTES).pipe(
    Effect.mapError((failure) =>
      transient(
        failure._tag === "Unreadable"
          ? `HTTP ${response.status}`
          : describeBoundedBodyFailure(failure),
      ),
    ),
    Effect.timeout("10 seconds"),
    Effect.catchTags({
      TimeoutError: () => Effect.fail(transient("a timed-out response")),
    }),
  );
  if (response.status !== 200) {
    return yield* Effect.fail({
      reason: `HTTP ${response.status}`,
      rejectsGrant: rejectsGrant(response.status, text),
    });
  }
  const json = decodeTokenJson(text);
  if (Option.isSome(json) && json.value.access_token.length > 0) return json.value;
  const form = new URLSearchParams(text);
  const access = form.get("access_token");
  if (access === null || access.length === 0) {
    return yield* Effect.fail(transient("a body without an access token"));
  }
  const expiresIn = form.get("expires_in");
  const parsedExpiry = expiresIn === null ? undefined : Number(expiresIn);
  const tokenType = form.get("token_type");
  const refreshToken = form.get("refresh_token");
  return {
    access_token: access,
    ...(tokenType === null ? {} : { token_type: tokenType }),
    ...(parsedExpiry === undefined || !Number.isFinite(parsedExpiry)
      ? {}
      : { expires_in: parsedExpiry }),
    ...(refreshToken === null ? {} : { refresh_token: refreshToken }),
  } satisfies TokenResponse;
});

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const servers = yield* McpUpstreamServers;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digester = yield* Digest.Digest;

  const pending = yield* Ref.make<ReadonlyMap<string, PendingFlow>>(new Map());
  const refreshes = yield* Ref.make<
    ReadonlyMap<string, Deferred.Deferred<Option.Option<McpOAuthAuthorization>>>
  >(new Map());
  const failures = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

  const failed = (
    kind: HoustonMcpOAuthError["kind"],
    owner: string,
    server: string,
    message: string,
  ) => new HoustonMcpOAuthError({ kind, owner, server, message });

  const discoveryFailure = (owner: string, server: string) => (cause: McpOAuthDiscoveryError) =>
    failed("discovery-failed", owner, server, cause.message);

  const resolveServer = Effect.fn("McpOAuth.resolveServer")(function* (
    owner: string,
    server: string,
  ) {
    if (owner.length > HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH) {
      return yield* failed(
        "not-configured",
        owner,
        server,
        `The owner ${owner} is ${owner.length} characters, over the ${HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH}-character limit.`,
      );
    }
    const resolved = yield* servers.resolve(owner, server);
    if (resolved === undefined) {
      return yield* failed(
        "not-configured",
        owner,
        server,
        `No remote MCP server is configured as ${owner}/${server}.`,
      );
    }
    const normalized = yield* Effect.sync(() => {
      const url = normalizeResource(resolved.url);
      if (url === undefined) return undefined;
      const protocol = new URL(url).protocol;
      return protocol === "https:" || protocol === "http:" ? url : undefined;
    });
    if (normalized === undefined) {
      return yield* failed(
        "not-configured",
        owner,
        server,
        `The configured URL for ${server} is not an http or https URL.`,
      );
    }
    return normalized;
  });

  const rememberFailure = (owner: string, server: string, reason: string) =>
    Ref.update(failures, (current) => new Map(current).set(keyOf(owner, server), reason));

  const clearFailure = (owner: string, server: string) =>
    Ref.update(failures, (current) => {
      const next = new Map(current);
      next.delete(keyOf(owner, server));
      return next;
    });

  const currentResource = (owner: string, server: string) =>
    servers.resolve(owner, server).pipe(
      Effect.map((resolved) =>
        resolved === undefined ? undefined : normalizeResource(resolved.url),
      ),
      Effect.orElseSucceed(() => undefined),
    );

  const urlChangedReason = (server: string) =>
    `The URL configured for ${server} changed since sign-in. Sign in again.`;

  /** Deletes tokens issued for another URL, so they are never sent to the new one. */
  const discardTokensForChangedUrl = Effect.fn("McpOAuth.discardTokensForChangedUrl")(function* (
    owner: string,
    server: string,
  ) {
    yield* removeSecret(store, owner, server, "access");
    yield* removeSecret(store, owner, server, "refresh");
    return yield* authorizationForRejection(owner, server, urlChangedReason(server));
  });

  /** True when stored tokens exist but were issued for another (or an unknown) URL. */
  const tokensBoundElsewhere = Effect.fn("McpOAuth.tokensBoundElsewhere")(function* (
    owner: string,
    server: string,
    storedResource: string | undefined,
  ) {
    const current = yield* currentResource(owner, server);
    return current === undefined || storedResource !== current;
  });

  const storeTokens = Effect.fn("McpOAuth.storeTokens")(function* (
    owner: string,
    server: string,
    tokens: TokenResponse,
    previousRefresh: Option.Option<StoredRefresh>,
    resource: string,
    signedInAtMs: number | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const signedIn = signedInAtMs === undefined ? {} : { signedInAtMs };
    const access: StoredAccess = {
      token: tokens.access_token,
      expiresAtMs:
        tokens.expires_in === undefined
          ? null
          : now + Math.max(0, Math.floor(tokens.expires_in * 1000)),
      tokenType:
        tokens.token_type !== undefined && tokens.token_type.length > 0
          ? tokens.token_type
          : "Bearer",
      resource,
      ...signedIn,
    };
    yield* writeAccess(store, owner, server, access);
    const refresh =
      tokens.refresh_token !== undefined && tokens.refresh_token.length > 0
        ? Option.some({ token: tokens.refresh_token, resource, ...signedIn })
        : previousRefresh;
    if (Option.isSome(refresh)) yield* writeRefresh(store, owner, server, refresh.value);
    yield* clearFailure(owner, server);
    return `${access.tokenType} ${access.token}`;
  });

  const authorizationForRejection = Effect.fn("McpOAuth.authorizationForRejection")(function* (
    owner: string,
    server: string,
    message: string,
  ) {
    yield* rememberFailure(owner, server, message);
    return Option.none<McpOAuthAuthorization>();
  });

  const performRefresh = Effect.fn("McpOAuth.performRefresh")(function* (
    owner: string,
    server: string,
  ): Effect.fn.Return<Option.Option<McpOAuthAuthorization>, HoustonMcpOAuthError> {
    const client = yield* readClient(store, owner, server);
    if (Option.isNone(client)) {
      return yield* authorizationForRejection(
        owner,
        server,
        `${server} has no client registration. Sign in again.`,
      );
    }
    const refresh = yield* readRefresh(store, owner, server);
    if (Option.isNone(refresh)) {
      return yield* authorizationForRejection(
        owner,
        server,
        `${server} has no refresh token. Sign in again.`,
      );
    }
    const boundResource = refresh.value.resource;
    if (
      boundResource === undefined ||
      (yield* tokensBoundElsewhere(owner, server, boundResource))
    ) {
      return yield* discardTokensForChangedUrl(owner, server);
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh.value.token,
      client_id: client.value.clientId,
    });
    const response = yield* http
      .post(client.value.tokenEndpoint, {
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          ...tokenEndpointAuth(client.value),
        },
        body: HttpBody.text(form.toString(), "application/x-www-form-urlencoded"),
      })
      .pipe(Effect.option);
    if (Option.isNone(response)) {
      return yield* authorizationForRejection(
        owner,
        server,
        `Refreshing ${server}'s sign-in could not reach the authorization server. Sign in again.`,
      );
    }
    const parsed = yield* readTokenResponse(response.value).pipe(Effect.result);
    if (parsed._tag === "Failure") {
      if (!parsed.failure.rejectsGrant) {
        // A 5xx, a 429 or a garbled reply says nothing about the refresh token; keep it so the
        // next attempt can succeed.
        return yield* authorizationForRejection(
          owner,
          server,
          `Refreshing ${server}'s sign-in failed (${parsed.failure.reason}). Houston will try again.`,
        );
      }
      yield* removeSecret(store, owner, server, "access");
      yield* removeSecret(store, owner, server, "refresh");
      return yield* authorizationForRejection(
        owner,
        server,
        `Refreshing ${server}'s sign-in was refused (HTTP ${response.value.status}). Sign in again.`,
      );
    }
    const authorization = yield* storeTokens(
      owner,
      server,
      parsed.success,
      refresh,
      boundResource,
      refresh.value.signedInAtMs,
    );
    return Option.some({ authorization });
  });

  /** Two callers asking at once share one refresh; the winner's result reaches both. */
  const refreshShared = Effect.fn("McpOAuth.refreshShared")(function* (
    owner: string,
    server: string,
  ): Effect.fn.Return<Option.Option<McpOAuthAuthorization>, HoustonMcpOAuthError> {
    const key = keyOf(owner, server);
    const mine = yield* Deferred.make<Option.Option<McpOAuthAuthorization>>();
    const role = yield* Ref.modify(refreshes, (current) => {
      const existing = current.get(key);
      if (existing !== undefined) return [existing, current] as const;
      return [mine, new Map(current).set(key, mine)] as const;
    });
    if (role !== mine) return yield* Deferred.await(role);
    const outcome = yield* Ref.make(Option.none<McpOAuthAuthorization>());
    return yield* performRefresh(owner, server).pipe(
      Effect.tap((value) => Ref.set(outcome, value)),
      Effect.catchCause(() => Effect.succeed(Option.none<McpOAuthAuthorization>())),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Deferred.succeed(mine, yield* Ref.get(outcome));
          yield* Ref.update(refreshes, (current) => {
            const next = new Map(current);
            next.delete(key);
            return next;
          });
        }),
      ),
    );
  });

  const accessToken: McpOAuthClient["Service"]["accessToken"] = Effect.fn("McpOAuth.accessToken")(
    function* (input: { readonly owner: string; readonly server: string }) {
      const access = yield* readAccess(store, input.owner, input.server);
      const startedRefresh = yield* readRefresh(store, input.owner, input.server);
      const storedResource = Option.isSome(access)
        ? access.value.resource
        : Option.isSome(startedRefresh)
          ? startedRefresh.value.resource
          : undefined;
      if (
        (Option.isSome(access) || Option.isSome(startedRefresh)) &&
        (yield* tokensBoundElsewhere(input.owner, input.server, storedResource))
      ) {
        return yield* discardTokensForChangedUrl(input.owner, input.server);
      }
      const now = yield* Clock.currentTimeMillis;
      if (
        Option.isSome(access) &&
        (access.value.expiresAtMs === null || access.value.expiresAtMs > now + REFRESH_LEEWAY_MS)
      ) {
        return Option.some({ authorization: `${access.value.tokenType} ${access.value.token}` });
      }
      const refresh = yield* readRefresh(store, input.owner, input.server);
      if (Option.isSome(refresh)) return yield* refreshShared(input.owner, input.server);
      if (Option.isSome(access)) {
        return Option.some({ authorization: `${access.value.tokenType} ${access.value.token}` });
      }
      return Option.none<McpOAuthAuthorization>();
    },
  );

  const refreshAfterRejection: McpOAuthClient["Service"]["refreshAfterRejection"] = Effect.fn(
    "McpOAuth.refreshAfterRejection",
  )(function* (input: { readonly owner: string; readonly server: string }) {
    return yield* refreshShared(input.owner, input.server);
  });

  const refreshAhead: McpOAuthClient["Service"]["refreshAhead"] = Effect.fn(
    "McpOAuth.refreshAhead",
  )(function* (input: {
    readonly owner: string;
    readonly server: string;
    readonly leadMs: number;
  }): Effect.fn.Return<McpOAuthRefreshAhead, HoustonMcpOAuthError> {
    const { owner, server, leadMs } = input;
    const refresh = yield* readRefresh(store, owner, server);
    if (Option.isNone(refresh)) return { state: "not-signed-in" };
    const access = yield* readAccess(store, owner, server);
    const now = yield* Clock.currentTimeMillis;
    // A refresh token without an access token has nothing to send, so it is due now.
    const expiresAtMs = Option.isSome(access) ? access.value.expiresAtMs : now;
    if (expiresAtMs === null || expiresAtMs - now > leadMs) {
      return { state: "fresh", expiresAtMs };
    }
    const refreshed = yield* refreshShared(owner, server);
    if (Option.isNone(refreshed)) {
      const reason = (yield* Ref.get(failures)).get(keyOf(owner, server));
      return {
        state: "failed",
        reason: reason ?? `Refreshing ${server}'s sign-in failed unexpectedly.`,
      };
    }
    const renewed = yield* readAccess(store, owner, server);
    return {
      state: "refreshed",
      expiresAtMs: Option.isSome(renewed) ? renewed.value.expiresAtMs : null,
    };
  });

  const ensureClient = Effect.fn("McpOAuth.ensureClient")(function* (
    owner: string,
    server: string,
    metadata: AuthorizationServerMetadata,
    scopes: ReadonlyArray<string>,
    manual: HoustonMcpOAuthSignInInput["client"],
    resource: string,
  ): Effect.fn.Return<StoredClient, HoustonMcpOAuthError> {
    if (manual !== undefined) {
      const client: StoredClient = {
        clientId: manual.clientId,
        ...(manual.clientSecret === undefined ? {} : { clientSecret: manual.clientSecret }),
        tokenEndpoint: metadata.token_endpoint,
        ...(metadata.revocation_endpoint === undefined
          ? {}
          : { revocationEndpoint: metadata.revocation_endpoint }),
        authMethod: manual.clientSecret === undefined ? "none" : "client_secret_basic",
        resource,
      };
      yield* writeClient(store, owner, server, client);
      return client;
    }
    const stored = yield* readClient(store, owner, server);
    if (Option.isSome(stored) && stored.value.tokenEndpoint === metadata.token_endpoint) {
      if (stored.value.resource !== resource) {
        const updated: StoredClient = { ...stored.value, resource };
        yield* writeClient(store, owner, server, updated);
        return updated;
      }
      return stored.value;
    }
    if (metadata.registration_endpoint !== undefined) {
      const registered = yield* registerClient(http, {
        registrationEndpoint: metadata.registration_endpoint,
        redirectUri: LOOPBACK_REDIRECT_URI,
        scopes,
      }).pipe(Effect.mapError(discoveryFailure(owner, server)));
      const client: StoredClient = {
        clientId: registered.clientId,
        ...(registered.clientSecret === undefined ? {} : { clientSecret: registered.clientSecret }),
        tokenEndpoint: metadata.token_endpoint,
        ...(metadata.revocation_endpoint === undefined
          ? {}
          : { revocationEndpoint: metadata.revocation_endpoint }),
        authMethod: registered.authMethod,
        resource,
      };
      yield* writeClient(store, owner, server, client);
      return client;
    }
    return yield* failed(
      "registration-failed",
      owner,
      server,
      `${new URL(metadata.token_endpoint).origin} offers no client registration, so supply a client id and secret for ${server}.`,
    );
  });

  const exchangeCode = Effect.fn("McpOAuth.exchangeCode")(function* (
    flow: PendingFlow,
    code: string,
  ): Effect.fn.Return<number, HoustonMcpOAuthError> {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.client.clientId,
      code_verifier: flow.verifier,
      resource: flow.resource,
    });
    const response = yield* http
      .post(flow.metadata.token_endpoint, {
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          ...tokenEndpointAuth(flow.client),
        },
        body: HttpBody.text(form.toString(), "application/x-www-form-urlencoded"),
      })
      .pipe(
        Effect.mapError(() =>
          failed(
            "failed",
            flow.owner,
            flow.server,
            `Signing in to ${flow.server} could not reach the authorization server.`,
          ),
        ),
        Effect.timeout("10 seconds"),
        Effect.catchTags({
          TimeoutError: () =>
            Effect.fail(
              failed("failed", flow.owner, flow.server, `Signing in to ${flow.server} timed out.`),
            ),
        }),
      );
    const tokens = yield* readTokenResponse(response).pipe(
      Effect.mapError(({ reason }) =>
        failed(
          "failed",
          flow.owner,
          flow.server,
          `Signing in to ${flow.server} was refused (${reason}).`,
        ),
      ),
    );
    const signedInAtMs = yield* Clock.currentTimeMillis;
    yield* storeTokens(flow.owner, flow.server, tokens, Option.none(), flow.resource, signedInAtMs);
    return signedInAtMs;
  });

  const closePending = Effect.fn("McpOAuth.closePending")(function* (key: string) {
    const flow = yield* Ref.modify(pending, (current) => {
      const found = current.get(key);
      if (found === undefined) return [undefined, current] as const;
      const next = new Map(current);
      next.delete(key);
      return [found, next] as const;
    });
    if (flow !== undefined) flow.closeListener?.();
  });

  const completeWithCallbackUrl = Effect.fn("McpOAuth.completeWithCallbackUrl")(function* (
    owner: string,
    server: string,
    callbackUrl: string,
  ): Effect.fn.Return<HoustonMcpOAuthCompleteSignInResult, HoustonMcpOAuthError> {
    const key = keyOf(owner, server);
    const flow = (yield* Ref.get(pending)).get(key);
    const now = yield* Clock.currentTimeMillis;
    if (flow === undefined || flow.expiresAtMs <= now) {
      yield* closePending(key);
      return yield* failed(
        "callback-rejected",
        owner,
        server,
        `No sign-in to ${server} is pending. Start it again.`,
      );
    }
    const callback = yield* Effect.try({
      try: () => oauthCallbackUrl(callbackUrl, flow.redirectUri, flow.state),
      catch: (cause) =>
        failed(
          "callback-rejected",
          owner,
          server,
          cause instanceof Error
            ? cause.message
            : "This redirect URL does not belong to the current sign-in.",
        ),
    });
    const refusal = callback.searchParams.get("error");
    if (refusal !== null) {
      yield* closePending(key);
      return yield* failed(
        "callback-rejected",
        owner,
        server,
        `The authorization server refused signing in to ${server} (${ERROR_CODE_PATTERN.test(refusal) ? refusal : "error"}).`,
      );
    }
    const code = callback.searchParams.get("code");
    if (code === null || code.length === 0) {
      return yield* failed(
        "callback-rejected",
        owner,
        server,
        "The redirect URL carried no authorization code.",
      );
    }
    const signedInAtMs = yield* exchangeCode(flow, code);
    yield* closePending(key);
    return { signedInAt: DateTime.formatIso(DateTime.makeUnsafe(signedInAtMs)) };
  });

  const callbackResponse = (exit: Exit.Exit<unknown, HoustonMcpOAuthError>) =>
    Exit.isSuccess(exit)
      ? { status: 200, body: SuccessPage }
      : {
          status: 400,
          body: "<!doctype html><meta charset=utf-8><title>Sign-in failed</title><p>Houston could not finish this sign-in. Return to Houston and try again.",
        };

  const startLoopbackListener = Effect.fn("McpOAuth.startLoopbackListener")(function* (
    key: string,
    flow: PendingFlow,
  ): Effect.fn.Return<boolean> {
    // The listener answers outside any fiber; run the completion with the same Clock and
    // services the sign-in used, so its expiry check sees the same time.
    const services = yield* Effect.context<never>();
    return yield* Effect.callback<boolean>((resume) => {
      const server = NodeHttp.createServer((request, response) => {
        const url = new URL(request.url ?? "/", LOOPBACK_REDIRECT_URI);
        if (url.pathname !== LOOPBACK_CALLBACK_PATH) {
          response.writeHead(404).end();
          return;
        }
        void Effect.runPromiseExitWith(services)(
          completeWithCallbackUrl(flow.owner, flow.server, url.toString()),
        ).then((exit) => {
          const result = callbackResponse(exit);
          response.writeHead(result.status, { "content-type": "text/html; charset=utf-8" });
          response.end(result.body);
        });
      });
      server.once("error", () => {
        resume(Effect.succeed(false));
      });
      server.listen(Number(new URL(LOOPBACK_REDIRECT_URI).port), "127.0.0.1", () => {
        server.unref();
        const timer = setTimeout(() => {
          server.close();
          void Effect.runPromise(closePending(key));
        }, SIGN_IN_FLOW_TTL_MS);
        timer.unref();
        flow.closeListener = () => {
          clearTimeout(timer);
          server.close();
        };
        resume(Effect.succeed(true));
      });
      return Effect.sync(() => server.close());
    });
  });

  const signIn: McpOAuthClient["Service"]["signIn"] = Effect.fn("McpOAuth.signIn")(function* (
    input: HoustonMcpOAuthSignInInput,
  ) {
    const { owner, server } = input;
    const resource = yield* resolveServer(owner, server);
    const discovery = yield* discoverMcpOAuth(http, resource).pipe(
      Effect.mapError(discoveryFailure(owner, server)),
    );
    const client = yield* ensureClient(
      owner,
      server,
      discovery.metadata,
      discovery.scopes,
      input.client,
      resource,
    );
    const verifier = yield* makeCodeVerifier(random);
    const challenge = yield* s256Challenge(digester, verifier);
    const state = Base64Url.encode(Uint8Array.from(yield* random.randomBytes(32)));
    const authorizationUrl = new URL(discovery.metadata.authorization_endpoint);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("client_id", client.clientId);
    authorizationUrl.searchParams.set("redirect_uri", LOOPBACK_REDIRECT_URI);
    authorizationUrl.searchParams.set("state", state);
    authorizationUrl.searchParams.set("code_challenge", challenge);
    authorizationUrl.searchParams.set("code_challenge_method", "S256");
    authorizationUrl.searchParams.set("resource", resource);
    if (discovery.scopes.length > 0) {
      authorizationUrl.searchParams.set("scope", discovery.scopes.join(" "));
    }
    const now = yield* Clock.currentTimeMillis;
    const flow: PendingFlow = {
      owner,
      server,
      resource,
      verifier,
      state,
      redirectUri: LOOPBACK_REDIRECT_URI,
      scopes: discovery.scopes,
      metadata: discovery.metadata,
      client,
      expiresAtMs: now + SIGN_IN_FLOW_TTL_MS,
    };
    yield* Ref.update(pending, (current) => new Map(current).set(keyOf(owner, server), flow));
    yield* clearFailure(owner, server);
    const requestedMode = input.callbackMode ?? "loopback";
    if (requestedMode === "loopback") {
      const listening = yield* startLoopbackListener(keyOf(owner, server), flow);
      return {
        authorizationUrl: authorizationUrl.toString(),
        callbackMode: listening ? "loopback" : "paste",
      } satisfies HoustonMcpOAuthSignInResult;
    }
    return {
      authorizationUrl: authorizationUrl.toString(),
      callbackMode: "paste",
    } satisfies HoustonMcpOAuthSignInResult;
  });

  const completeSignIn: McpOAuthClient["Service"]["completeSignIn"] = (input) =>
    completeWithCallbackUrl(input.owner, input.server, input.callbackUrl);

  const revoke = (
    client: StoredClient,
    token: string,
    hint: "access_token" | "refresh_token",
  ): Effect.Effect<void> => {
    const endpoint = client.revocationEndpoint;
    if (endpoint === undefined) return Effect.void;
    return http
      .post(endpoint, {
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          ...tokenEndpointAuth(client),
        },
        body: HttpBody.text(
          new URLSearchParams({
            token,
            token_type_hint: hint,
            client_id: client.clientId,
          }).toString(),
          "application/x-www-form-urlencoded",
        ),
      })
      .pipe(Effect.timeout("5 seconds"), Effect.ignore);
  };

  const signOut: McpOAuthClient["Service"]["signOut"] = Effect.fn("McpOAuth.signOut")(function* (
    input: HoustonMcpOAuthSignOutInput,
  ) {
    const { owner, server } = input;
    const client = yield* readClient(store, owner, server);
    const refresh = yield* readRefresh(store, owner, server);
    const access = yield* readAccess(store, owner, server);
    if (Option.isSome(client)) {
      if (Option.isSome(refresh)) {
        yield* revoke(client.value, refresh.value.token, "refresh_token");
      }
      if (Option.isSome(access)) {
        yield* revoke(client.value, access.value.token, "access_token");
      }
    }
    yield* closePending(keyOf(owner, server));
    yield* removeSecret(store, owner, server, "access");
    yield* removeSecret(store, owner, server, "refresh");
    yield* removeSecret(store, owner, server, "client");
    yield* clearFailure(owner, server);
    return { signedOut: true } satisfies HoustonMcpOAuthSignOutResult;
  });

  const status: McpOAuthClient["Service"]["status"] = Effect.fn("McpOAuth.status")(function* (
    input: HoustonMcpOAuthStatusInput,
  ) {
    const { owner, server } = input;
    const access = yield* readAccess(store, owner, server);
    const refresh = yield* readRefresh(store, owner, server);
    if (Option.isSome(access) || Option.isSome(refresh)) {
      const storedResource = Option.isSome(access)
        ? access.value.resource
        : Option.isSome(refresh)
          ? refresh.value.resource
          : undefined;
      if (yield* tokensBoundElsewhere(owner, server, storedResource)) {
        // The URL changed under a saved token; it is never sent to the new host.
        yield* removeSecret(store, owner, server, "access");
        yield* removeSecret(store, owner, server, "refresh");
        yield* rememberFailure(owner, server, urlChangedReason(server));
      } else {
        const signedInAtMs = Option.isSome(access)
          ? access.value.signedInAtMs
          : Option.isSome(refresh)
            ? refresh.value.signedInAtMs
            : undefined;
        const expiresAtMs = Option.isSome(access) ? access.value.expiresAtMs : null;
        return {
          owner,
          server,
          state: "signed-in",
          expiresAt:
            expiresAtMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
          ...(signedInAtMs === undefined
            ? {}
            : { signedInAt: DateTime.formatIso(DateTime.makeUnsafe(signedInAtMs)) }),
        } satisfies HoustonMcpOAuthStatus;
      }
    }
    const client = yield* readClient(store, owner, server);
    if (Option.isSome(client)) {
      const reason =
        (yield* Ref.get(failures)).get(keyOf(owner, server)) ??
        `Sign in to ${server} to let agents use it.`;
      return { owner, server, state: "needs-sign-in", reason } satisfies HoustonMcpOAuthStatus;
    }
    return { owner, server, state: "signed-out" } satisfies HoustonMcpOAuthStatus;
  });

  const service: McpOAuthClient["Service"] = {
    status,
    signIn,
    completeSignIn,
    signOut,
    accessToken,
    refreshAfterRejection,
    refreshAhead,
  };
  return McpOAuthClient.of(service);
});

export const layer = Layer.effect(McpOAuthClient, make);
