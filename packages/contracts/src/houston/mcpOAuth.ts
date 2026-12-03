import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { HoustonMcpServerName } from "./mcpSignIn.ts";

/**
 * Whose settings own the server: this machine, or one project. A project id is a free
 * entity id, so the whole owner is bounded and must start with the literal scope.
 */
export const HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH = 264;
export const HoustonMcpOAuthOwner = TrimmedNonEmptyString.check(
  Schema.isMaxLength(HOUSTON_MCP_OAUTH_OWNER_MAX_LENGTH),
  Schema.isPattern(/^(?:environment|project:\S+)$/),
);
export type HoustonMcpOAuthOwner = typeof HoustonMcpOAuthOwner.Type;

/** The sign-in page is opened by clients, so a `javascript:` URL would run as the client. */
const HoustonMcpOAuthUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(16_384),
  Schema.isPattern(/^https?:\/\//i),
);

/**
 * How the browser's answer reaches Houston. Loopback keeps a listener on this machine and
 * finishes the sign-in itself; paste takes the address the browser ended on and is the only
 * path a window on another machine has.
 */
export const HoustonMcpOAuthCallbackMode = Schema.Literals(["loopback", "paste"]);
export type HoustonMcpOAuthCallbackMode = typeof HoustonMcpOAuthCallbackMode.Type;

const statusBase = {
  owner: HoustonMcpOAuthOwner,
  server: HoustonMcpServerName,
};

export const HoustonMcpOAuthStatus = Schema.Union([
  Schema.Struct({
    ...statusBase,
    state: Schema.Literal("signed-in"),
    /** When the stored access token expires; null when the server set no expiry. */
    expiresAt: Schema.NullOr(IsoDateTime),
    /** When the user signed in; absent for a sign-in stored before Houston recorded it. */
    signedInAt: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({
    ...statusBase,
    state: Schema.Literal("needs-sign-in"),
    /** Safe to show: never carries a token, a code or a response body. */
    reason: Schema.String,
  }),
  Schema.Struct({
    ...statusBase,
    state: Schema.Literal("signed-out"),
  }),
]);
export type HoustonMcpOAuthStatus = typeof HoustonMcpOAuthStatus.Type;

export const HoustonMcpOAuthStatusInput = Schema.Struct({
  owner: HoustonMcpOAuthOwner,
  server: HoustonMcpServerName,
});
export type HoustonMcpOAuthStatusInput = typeof HoustonMcpOAuthStatusInput.Type;

/** A manually registered client, used when the authorization server offers no registration endpoint. */
export const HoustonMcpOAuthManualClient = Schema.Struct({
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)),
  clientSecret: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
});
export type HoustonMcpOAuthManualClient = typeof HoustonMcpOAuthManualClient.Type;

export const HoustonMcpOAuthSignInInput = Schema.Struct({
  owner: HoustonMcpOAuthOwner,
  server: HoustonMcpServerName,
  /** Defaults to loopback, the path a window on this machine takes. */
  callbackMode: Schema.optionalKey(HoustonMcpOAuthCallbackMode),
  client: Schema.optionalKey(HoustonMcpOAuthManualClient),
});
export type HoustonMcpOAuthSignInInput = typeof HoustonMcpOAuthSignInInput.Type;

export const HoustonMcpOAuthSignInResult = Schema.Struct({
  /** The page to approve the sign-in on. */
  authorizationUrl: HoustonMcpOAuthUrl,
  callbackMode: HoustonMcpOAuthCallbackMode,
});
export type HoustonMcpOAuthSignInResult = typeof HoustonMcpOAuthSignInResult.Type;

export const HoustonMcpOAuthCompleteSignInInput = Schema.Struct({
  owner: HoustonMcpOAuthOwner,
  server: HoustonMcpServerName,
  /** The address the browser ended on after approving, as the user pasted it. */
  callbackUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type HoustonMcpOAuthCompleteSignInInput = typeof HoustonMcpOAuthCompleteSignInInput.Type;

export const HoustonMcpOAuthCompleteSignInResult = Schema.Struct({
  signedInAt: IsoDateTime,
});
export type HoustonMcpOAuthCompleteSignInResult = typeof HoustonMcpOAuthCompleteSignInResult.Type;

export const HoustonMcpOAuthSignOutInput = Schema.Struct({
  owner: HoustonMcpOAuthOwner,
  server: HoustonMcpServerName,
});
export type HoustonMcpOAuthSignOutInput = typeof HoustonMcpOAuthSignOutInput.Type;

export const HoustonMcpOAuthSignOutResult = Schema.Struct({
  signedOut: Schema.Boolean,
});
export type HoustonMcpOAuthSignOutResult = typeof HoustonMcpOAuthSignOutResult.Type;

export const HoustonMcpOAuthErrorKind = Schema.Literals([
  /** No server is configured for this owner and name, so there is nothing to sign in to. */
  "not-configured",
  /** The protected resource or its authorization server could not be discovered. */
  "discovery-failed",
  /** Dynamic client registration failed and no manual client was supplied. */
  "registration-failed",
  /** The pasted address does not belong to the current sign-in. */
  "callback-rejected",
  /** The refresh token was rejected; the server needs a new sign-in. */
  "refresh-failed",
  /** The secret store refused the write. */
  "storage-failed",
  /** Anything else, without a cause that could echo a token. */
  "failed",
]);
export type HoustonMcpOAuthErrorKind = typeof HoustonMcpOAuthErrorKind.Type;

/** Safe to show: never carries a token, a code, a callback address or a cause. */
export class HoustonMcpOAuthError extends Schema.TaggedError<HoustonMcpOAuthError>()(
  "HoustonMcpOAuthError",
  {
    kind: HoustonMcpOAuthErrorKind,
    owner: Schema.String,
    server: Schema.String,
    message: Schema.String,
  },
) {}
