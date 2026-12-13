// Houston: Codex's account, read from the effective home's auth.json or from a managed
// profile's id token. Only the identity fields are decoded; the tokens around them are never
// returned, logged or put on a snapshot.
import type {
  CodexSettings,
  ProviderInstanceEnvironment,
  ServerProviderAuth,
} from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { mergeProviderInstanceEnvironment } from "@houston-app/provider-core/server/instanceEnvironment";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { codexPlanLabel } from "../../provider/CodexProvider.ts";
import { resolveCodexHomeLayout } from "../../provider/Drivers/CodexHomeLayout.ts";
import { readIdentityDocument, trimmed } from "./ProviderAccountIdentity.ts";

const CodexAuthFile = Schema.Struct({
  OPENAI_API_KEY: Schema.optional(Schema.NullOr(Schema.String)),
  tokens: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        account_id: Schema.optional(Schema.String),
        id_token: Schema.optional(Schema.String),
      }),
    ),
  ),
});

// The organization is shown only as a name from a provider's own claim, never as a raw id.
const CodexAuthClaims = Schema.Struct({
  email: Schema.optional(Schema.String),
  "https://api.openai.com/auth": Schema.optional(
    Schema.Struct({
      chatgpt_account_id: Schema.optional(Schema.String),
      chatgpt_plan_type: Schema.optional(Schema.String),
    }),
  ),
});
type CodexAuthClaims = typeof CodexAuthClaims.Type;

const decodeCodexAuthClaims = Schema.decodeUnknownOption(Schema.fromJsonString(CodexAuthClaims));

/** The claims an id token carries, or nothing. The token itself is never returned. */
export function decodeCodexIdToken(idToken: string | undefined): CodexAuthClaims | undefined {
  const token = idToken?.trim();
  if (!token) return undefined;
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  return Result.match(Base64Url.decodeString(payload), {
    onFailure: () => undefined,
    onSuccess: (json) => Option.getOrUndefined(decodeCodexAuthClaims(json)),
  });
}

/**
 * The account an id token names: the ChatGPT account id (one per account and workspace) is the
 * single key for both a managed profile and a file-based home, so the two compare equal.
 */
export function codexAccountIdentityFromIdToken(
  idToken: string | undefined,
  fallbackEmail?: string | undefined,
): ProviderAccountIdentity | undefined {
  const claims = decodeCodexIdToken(idToken);
  const auth = claims?.["https://api.openai.com/auth"];
  const accountId = trimmed(auth?.chatgpt_account_id);
  if (accountId === undefined) return undefined;
  const email = trimmed(claims?.email) ?? trimmed(fallbackEmail);
  const plan = codexPlanLabel(auth?.chatgpt_plan_type);
  return {
    id: providerAccountId(`codex:${accountId}`),
    ...(email === undefined ? {} : { email }),
    ...(plan === undefined ? {} : { plan }),
  };
}

/** ChatGPT logins only: an API key or Bedrock login has no account behind it to compare. */
export function codexAuthIsSubscription(auth: ServerProviderAuth): boolean {
  return auth.status === "authenticated" && auth.type !== "apiKey" && auth.type !== "amazonBedrock";
}

export const readCodexAccountIdentity = Effect.fn("CodexAccountIdentity.read")(function* (input: {
  readonly auth: ServerProviderAuth;
  readonly config: CodexSettings;
  readonly environment: ProviderInstanceEnvironment;
}): Effect.fn.Return<
  ProviderAccountIdentity | undefined,
  never,
  FileSystem.FileSystem | Path.Path
> {
  if (!codexAuthIsSubscription(input.auth)) return undefined;
  const path = yield* Path.Path;
  // The same home resolution as CodexDriver: an instance's CODEX_HOME applies when neither
  // configured path does, and the host environment is the base the CLI runs with.
  const processEnvironment = yield* mergeProviderInstanceEnvironment(
    input.environment,
    yield* HostProcess.Environment,
  );
  const environmentHome = processEnvironment.CODEX_HOME;
  const layout = yield* resolveCodexHomeLayout(
    !input.config.homePath.trim() && !input.config.shadowHomePath.trim() && environmentHome?.trim()
      ? { ...input.config, homePath: environmentHome }
      : input.config,
  );
  const home = layout.effectiveHomePath ?? layout.sharedHomePath;
  const document = yield* readIdentityDocument(path.join(home, "auth.json"), CodexAuthFile);
  if (Option.isNone(document)) return undefined;
  const tokens = document.value.tokens;
  // Keyring-only credentials leave no auth.json; an API-key file has no account either.
  if (!tokens) return undefined;
  const accountId = trimmed(tokens.account_id);
  if (accountId === undefined) {
    return codexAccountIdentityFromIdToken(tokens.id_token, input.auth.email);
  }
  const claims = decodeCodexIdToken(tokens.id_token);
  const auth = claims?.["https://api.openai.com/auth"];
  const email = trimmed(claims?.email) ?? trimmed(input.auth.email);
  const plan = codexPlanLabel(auth?.chatgpt_plan_type);
  return {
    id: providerAccountId(`codex:${accountId}`),
    ...(email === undefined ? {} : { email }),
    ...(plan === undefined ? {} : { plan }),
  };
});
