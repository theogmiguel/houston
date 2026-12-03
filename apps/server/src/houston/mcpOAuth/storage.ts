import { HoustonMcpOAuthError } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES,
  McpOAuthSecretNameError,
  mcpOAuthSecretName,
} from "./secretNames.ts";

/**
 * Determines how the token endpoint authenticates Houston. Dynamic registration only offers
 * a secret when the authorization server does not accept public clients.
 */
export const StoredClient = Schema.Struct({
  clientId: Schema.String,
  clientSecret: Schema.optionalKey(Schema.String),
  tokenEndpoint: Schema.String,
  revocationEndpoint: Schema.optionalKey(Schema.String),
  authMethod: Schema.Literals(["none", "client_secret_basic"]),
  /** The server URL this registration was made for, so a later URL change cannot reuse it. */
  resource: Schema.optionalKey(Schema.String),
});
export type StoredClient = typeof StoredClient.Type;

export const StoredAccess = Schema.Struct({
  token: Schema.String,
  expiresAtMs: Schema.NullOr(Schema.Number),
  tokenType: Schema.String,
  /** The server URL the token was issued for; a token is never sent to a different one. */
  resource: Schema.optionalKey(Schema.String),
  /** When the user signed in; a refresh keeps it, so a client can tell which prompts it answers. */
  signedInAtMs: Schema.optionalKey(Schema.Number),
});
export type StoredAccess = typeof StoredAccess.Type;

export const StoredRefresh = Schema.Struct({
  token: Schema.String,
  resource: Schema.optionalKey(Schema.String),
  signedInAtMs: Schema.optionalKey(Schema.Number),
});
export type StoredRefresh = typeof StoredRefresh.Type;

const decodeClient = Schema.decodeUnknownOption(Schema.fromJsonString(StoredClient));
const decodeAccess = Schema.decodeUnknownOption(Schema.fromJsonString(StoredAccess));
const decodeRefresh = Schema.decodeUnknownOption(Schema.fromJsonString(StoredRefresh));

const encodeAccess = Schema.encodeSync(Schema.fromJsonString(StoredAccess));
const encodeClient = Schema.encodeSync(Schema.fromJsonString(StoredClient));
const encodeRefresh = Schema.encodeSync(Schema.fromJsonString(StoredRefresh));

export const readAccess = Effect.fn("McpOAuthStorage.readAccess")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
) {
  const stored = yield* readSecret(store, owner, server, "access");
  return Option.flatMap(stored, (text) =>
    decodeAccess(text).pipe(
      Option.filter((access) => access.token.length > 0),
      Option.map((access) => ({
        ...access,
        tokenType: access.tokenType.length > 0 ? access.tokenType : "Bearer",
      })),
    ),
  );
});

export const readRefresh = Effect.fn("McpOAuthStorage.readRefresh")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
) {
  const stored = yield* readSecret(store, owner, server, "refresh");
  return Option.flatMap(stored, (text) => {
    if (text.length === 0) return Option.none();
    // A record written before tokens were bound to a URL is a bare token with no resource.
    return Option.match(decodeRefresh(text), {
      onNone: () => Option.some<StoredRefresh>({ token: text }),
      onSome: (refresh) =>
        refresh.token.length === 0 ? Option.none<StoredRefresh>() : Option.some(refresh),
    });
  });
});

export const readClient = Effect.fn("McpOAuthStorage.readClient")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
) {
  const stored = yield* readSecret(store, owner, server, "client");
  return Option.flatMap(stored, decodeClient);
});

export const writeAccess = Effect.fn("McpOAuthStorage.writeAccess")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  access: StoredAccess,
) {
  yield* writeSecret(store, owner, server, "access", encodeAccess(access));
});

export const writeRefresh = Effect.fn("McpOAuthStorage.writeRefresh")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  refresh: StoredRefresh,
) {
  yield* writeSecret(store, owner, server, "refresh", encodeRefresh(refresh));
});

export const writeClient = Effect.fn("McpOAuthStorage.writeClient")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  client: StoredClient,
) {
  yield* writeSecret(store, owner, server, "client", encodeClient(client));
});

export const removeSecret = Effect.fn("McpOAuthStorage.removeSecret")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  kind: "client" | "access" | "refresh",
) {
  const name = yield* secretName(owner, server, kind);
  yield* store.remove(name).pipe(
    Effect.mapError(
      () =>
        new HoustonMcpOAuthError({
          kind: "storage-failed",
          owner,
          server,
          message: `Couldn't remove the stored ${kind} token for ${server}.`,
        }),
    ),
  );
});

const secretName = Effect.fn("McpOAuthStorage.secretName")(function* (
  owner: string,
  server: string,
  kind: "client" | "access" | "refresh",
) {
  return yield* Effect.try({
    try: () => mcpOAuthSecretName(owner, server, kind),
    catch: (cause) =>
      new HoustonMcpOAuthError({
        kind: "storage-failed",
        owner,
        server,
        message:
          cause instanceof McpOAuthSecretNameError
            ? cause.message
            : `Couldn't name the stored ${kind} token for ${server}.`,
      }),
  });
});

const readSecret = Effect.fn("McpOAuthStorage.readSecret")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  kind: "client" | "access" | "refresh",
) {
  const name = yield* secretName(owner, server, kind);
  const bytes = yield* store.get(name).pipe(
    Effect.mapError(
      () =>
        new HoustonMcpOAuthError({
          kind: "storage-failed",
          owner,
          server,
          message: `Couldn't read the stored ${kind} token for ${server}.`,
        }),
    ),
  );
  if (Option.isNone(bytes)) return Option.none<string>();
  if (bytes.value.byteLength > HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES) {
    return yield* new HoustonMcpOAuthError({
      kind: "storage-failed",
      owner,
      server,
      message: `The stored ${kind} value for ${server} is ${bytes.value.byteLength} bytes, over the ${HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES}-byte limit. Sign in again.`,
    });
  }
  return Option.some(new TextDecoder().decode(bytes.value));
});

const writeSecret = Effect.fn("McpOAuthStorage.writeSecret")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  owner: string,
  server: string,
  kind: "client" | "access" | "refresh",
  value: string,
) {
  const name = yield* secretName(owner, server, kind);
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength > HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES) {
    return yield* new HoustonMcpOAuthError({
      kind: "storage-failed",
      owner,
      server,
      message: `The ${kind} value for ${server} is ${bytes.byteLength} bytes, over the ${HOUSTON_MCP_OAUTH_SECRET_VALUE_MAX_BYTES}-byte limit.`,
    });
  }
  yield* store.set(name, bytes).pipe(
    Effect.mapError(
      () =>
        new HoustonMcpOAuthError({
          kind: "storage-failed",
          owner,
          server,
          message: `Couldn't store the ${kind} token for ${server}.`,
        }),
    ),
  );
});
