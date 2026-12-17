// Houston: the account behind a provider instance, read only from that instance's own local
// files. Nothing here performs network I/O, and nothing about a failed read is logged: these
// files can hold credentials and tokens.
import type {
  ClaudeSettings,
  ProviderInstanceEnvironment,
  ServerProviderAuth,
} from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { mergeProviderInstanceEnvironment } from "@houston-app/provider-core/server/instanceEnvironment";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { claudeAccountConfigPath } from "../../provider/claudeResetCredits.ts";
import { claudeSubscriptionLabel } from "../../provider/ClaudeProvider.ts";
import { resolveClaudeHomePath } from "../../provider/Drivers/ClaudeHome.ts";

const MAX_IDENTITY_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Reads one identity file and decodes only the fields the caller's schema names. A missing,
 * unreadable, oversized or malformed file is no identity; the cause and the contents are not
 * logged, because the same file can hold a token.
 */
export const readIdentityDocument = Effect.fn("ProviderAccountIdentity.readDocument")(function* <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  filePath: string,
  schema: S,
): Effect.fn.Return<Option.Option<S["Type"]>, never, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  if (contents.length === 0 || contents.length > MAX_IDENTITY_FILE_BYTES) {
    return Option.none<S["Type"]>();
  }
  return Schema.decodeOption(Schema.fromJsonString(schema))(contents);
});

export const trimmed = (value: string | undefined): string | undefined => {
  const result = value?.trim();
  return result === undefined || result.length === 0 ? undefined : result;
};

/**
 * The instance environment as a process environment, over the host's: the CLI the probe and the
 * reader describe runs with both, so a host `CLAUDE_CONFIG_DIR` or `XAI_API_KEY` selects the
 * login the reader must name.
 */
export const instanceEnvironment = Effect.fn("ProviderAccountIdentity.instanceEnvironment")(
  function* (environment: ProviderInstanceEnvironment): Effect.fn.Return<NodeJS.ProcessEnv> {
    return yield* mergeProviderInstanceEnvironment(environment, yield* HostProcess.Environment);
  },
);

const NON_SUBSCRIPTION_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apiKey",
  "bedrock",
  "vertex",
  "customEndpoint",
]);

/**
 * The plan a Claude subscription login reports, or undefined when this instance does not
 * authenticate with a subscription: an API key, OAuth token, Bedrock, Vertex or a custom
 * endpoint can still leave an `oauthAccount` behind in `.claude.json`.
 */
export function claudeSubscriptionPlan(auth: ServerProviderAuth): string | undefined {
  if (auth.status !== "authenticated") return undefined;
  const type = trimmed(auth.type);
  if (type === undefined || NON_SUBSCRIPTION_AUTH_TYPES.has(type)) return undefined;
  return claudeSubscriptionLabel(type);
}

const ClaudeAccountConfig = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      accountUuid: Schema.optional(Schema.String),
      emailAddress: Schema.optional(Schema.String),
      organizationUuid: Schema.optional(Schema.String),
      organizationName: Schema.optional(Schema.String),
    }),
  ),
});

export type ClaudeAccountConfig = typeof ClaudeAccountConfig.Type;

const NOT_ALPHANUMERIC = /[^a-z0-9]+/;

/**
 * Whether an organization name carries the login itself. Claude names a personal organization
 * after the account (`<email>'s Organization`), so the name would show the email, or its local
 * part, in clear text beside the masked one. The check errs on the private side: it also hides an
 * ordinary name that happens to contain the local part, with or without its separators.
 */
export function organizationEmbedsLogin(organization: string, email: string): boolean {
  const normalizedOrganization = organization.toLowerCase();
  const normalizedEmail = email.toLowerCase();
  if (normalizedEmail.length > 0 && normalizedOrganization.includes(normalizedEmail)) return true;
  const at = normalizedEmail.indexOf("@");
  const localPart = at === -1 ? normalizedEmail : normalizedEmail.slice(0, at);
  if (localPart.length === 0) return false;
  const tokens = new Set(normalizedOrganization.split(NOT_ALPHANUMERIC));
  // The whole local part, even short (`jd`), can name the organization on its own.
  if (tokens.has(localPart)) return true;
  // A name may drop the local part's separators (`john.smith` becomes `johnsmith`).
  const compactLocalPart = localPart.replace(NOT_ALPHANUMERIC, "");
  if (
    compactLocalPart.length >= 3 &&
    normalizedOrganization.replace(NOT_ALPHANUMERIC, "").includes(compactLocalPart)
  ) {
    return true;
  }
  return localPart
    .split(NOT_ALPHANUMERIC)
    .some((segment) => segment.length >= 3 && tokens.has(segment));
}

/** The account one `.claude.json` document names, gated on a subscription login. */
export function claudeAccountIdentity(input: {
  readonly auth: ServerProviderAuth;
  readonly config: ClaudeAccountConfig;
}): ProviderAccountIdentity | undefined {
  const plan = claudeSubscriptionPlan(input.auth);
  if (plan === undefined) return undefined;
  const account = input.config.oauthAccount;
  const accountUuid = trimmed(account?.accountUuid);
  const organizationUuid = trimmed(account?.organizationUuid);
  if (accountUuid === undefined || organizationUuid === undefined) return undefined;
  const email = trimmed(account?.emailAddress);
  // The probe can name the login when the account file does not; it is only used to compare.
  const login = email ?? trimmed(input.auth.email);
  const organizationName = trimmed(account?.organizationName);
  const organization =
    organizationName === undefined ||
    (login === undefined
      ? organizationName.includes("@")
        ? undefined
        : organizationName
      : !organizationEmbedsLogin(organizationName, login))
      ? organizationName
      : undefined;
  return {
    // One login can hold several organizations with separate allowances, so both ids are keyed.
    id: providerAccountId(`claude:${accountUuid}:${organizationUuid}`),
    ...(email === undefined ? {} : { email }),
    plan,
    ...(organization === undefined ? {} : { organization }),
  };
}

/** The config directory Claude reads, `<configDir>/.claude.json` or the home one without one. */
export const claudeAccountPath = Effect.fn("ProviderAccountIdentity.claudeAccountPath")(function* (
  config: Pick<ClaudeSettings, "homePath">,
  environment: ProviderInstanceEnvironment,
): Effect.fn.Return<string, never, Path.Path> {
  const processEnvironment = yield* instanceEnvironment(environment);
  const configDir = yield* resolveClaudeHomePath(config, processEnvironment);
  const customHome =
    config.homePath.trim().length > 0 || processEnvironment.CLAUDE_CONFIG_DIR?.trim();
  return yield* claudeAccountConfigPath(customHome ? configDir : undefined);
});

export const readClaudeAccountIdentity = Effect.fn("ProviderAccountIdentity.readClaudeAccount")(
  function* (input: {
    readonly auth: ServerProviderAuth;
    readonly config: Pick<ClaudeSettings, "homePath">;
    readonly environment: ProviderInstanceEnvironment;
  }): Effect.fn.Return<
    ProviderAccountIdentity | undefined,
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const processEnvironment = yield* instanceEnvironment(input.environment);
    // An OAuth-token login is not a subscription even when the CLI still reports a plan:
    // never stamp the leftover `oauthAccount` on it.
    if (processEnvironment.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return undefined;
    if (claudeSubscriptionPlan(input.auth) === undefined) return undefined;
    const filePath = yield* claudeAccountPath(input.config, input.environment);
    const document = yield* readIdentityDocument(filePath, ClaudeAccountConfig);
    return Option.isNone(document)
      ? undefined
      : claudeAccountIdentity({ auth: input.auth, config: document.value });
  },
);
