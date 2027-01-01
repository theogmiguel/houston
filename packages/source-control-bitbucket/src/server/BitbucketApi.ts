import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  NonNegativeInt,
  requireSettingsSecretLiteral,
  SettingsSecretUnresolvedError,
  SourceControlProviderKind,
  TrimmedNonEmptyString,
  type ServerSettings,
  type SourceControlProviderAuth,
  type SourceControlProviderInfo,
  type SourceControlRepositoryCloneUrls,
  type SourceControlRepositoryVisibility,
} from "@houston-app/contracts";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { sanitizeBranchFragment } from "@houston-app/shared/git";
import { isSshRemoteUrl } from "@houston-app/shared/sourceControl";
import { recognizeRemoteWith } from "@houston-app/source-control-core/shared/definition";
import { definition } from "../shared/definition.ts";

import {
  BitbucketPullRequestListSchema,
  BitbucketPullRequestSchema,
  normalizeBitbucketPullRequestRecord,
  type NormalizedBitbucketPullRequestRecord,
} from "./bitbucketPullRequests.ts";
import { collectUint8StreamText } from "@houston-app/provider-core/server/collectStreamText";
import * as SourceControlProvider from "@houston-app/source-control-core/server/SourceControlProvider";
import * as SourceControlHost from "@houston-app/source-control-core/server/SourceControlHost";
import { readSourceControlHostSettings } from "@houston-app/source-control-core/shared/definition";

import * as BitbucketClient from "../shared/definition.ts";
import { makeBitbucketNotFoundMemory } from "./bitbucketNotFoundMemory.ts";
import * as SourceControlRateLimit from "@houston-app/source-control-core/server/SourceControlRateLimit";

const DEFAULT_API_BASE_URL = "https://api.bitbucket.org/2.0";
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const BITBUCKET_API_REQUEST_TIMEOUT = "30 seconds";
/** A sweep over many branches would otherwise reach Bitbucket as one burst of lookups. */
const CONCURRENCY = 4;
/** Twenty branch names keep the filter, and so the request URL, within a few kilobytes. */
const BRANCH_LOOKUPS_PER_REQUEST = 20;
/** A user waiting on a lookup waits at most this long for others to share its request. */
const BRANCH_LOOKUP_BATCH_WINDOW = "50 millis";
/** Git reads stagger a sweep's lookups by a few hundred milliseconds; gather them first. */
const BACKGROUND_BRANCH_LOOKUP_BATCH_WINDOW = "500 millis";
/** Room for two busy branches in a batch before the rest are each asked about alone. */
const SHARED_BRANCH_LOOKUP_REQUESTS = 3;
const MAX_PAGE_SIZE = 50;

const BitbucketApiEnvConfig = Config.all({
  baseUrl: Config.String("HOUSTON_BITBUCKET_API_BASE_URL").pipe(
    Config.withDefault(DEFAULT_API_BASE_URL),
  ),
  accessToken: Config.String("HOUSTON_BITBUCKET_ACCESS_TOKEN").pipe(Config.option),
  email: Config.String("HOUSTON_BITBUCKET_EMAIL").pipe(Config.option),
  apiToken: Config.String("HOUSTON_BITBUCKET_API_TOKEN").pipe(Config.option),
});

// Server and Data Center use a different API; a custom Cloud endpoint must be explicit.
export const BitbucketServesHost = Config.String("HOUSTON_BITBUCKET_API_BASE_URL").pipe(
  Config.option,
  Config.map(
    (baseUrl) => (host: string) =>
      Option.isSome(baseUrl) || host === "bitbucket.org" || host.endsWith(".bitbucket.org"),
  ),
);

const BitbucketApiOperation = Schema.Literals([
  "resolveRepository",
  "getRepository",
  "getBranchingModel",
  "getPullRequest",
  "listPullRequests",
  "createRepository",
  "createPullRequest",
  "probeAuth",
  "checkoutPullRequest",
  "request",
]);
type BitbucketApiOperation = typeof BitbucketApiOperation.Type;

function isoTime(epochMillis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(epochMillis));
}

function resumeText(retryAt: number | undefined): string {
  return retryAt === undefined
    ? "requests resume after a backoff"
    : `requests resume at ${isoTime(retryAt)}`;
}

export class BitbucketRepositoryLocatorError extends Schema.TaggedError<BitbucketRepositoryLocatorError>()(
  "BitbucketRepositoryLocatorError",
  {
    repository: Schema.String,
  },
) {
  static readonly detail = "Bitbucket repositories must be specified as workspace/repository.";

  get detail(): string {
    return BitbucketRepositoryLocatorError.detail;
  }

  get userFacingDetail(): string {
    return BitbucketRepositoryLocatorError.detail;
  }

  override get message(): string {
    return `Bitbucket API failed: ${this.detail}`;
  }
}

export class BitbucketRequestError extends Schema.TaggedError<BitbucketRequestError>()(
  "BitbucketRequestError",
  {
    operation: BitbucketApiOperation,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return "Failed to send the Bitbucket request.";
  }

  override get message(): string {
    return `Bitbucket API failed in ${this.operation}: ${this.detail}`;
  }
}

export class BitbucketResponseError extends Schema.TaggedError<BitbucketResponseError>()(
  "BitbucketResponseError",
  {
    operation: BitbucketApiOperation,
    status: Schema.Int,
    responseBodyLength: NonNegativeInt,
    retryAt: Schema.optional(Schema.Number),
    /** Bitbucket's `X-RateLimit-Limit` and `X-RateLimit-Remaining` on a 429, when it sends them. */
    rateLimit: Schema.optional(Schema.Int),
    rateLimitRemaining: Schema.optional(Schema.Int),
    /**
     * The request carried no credential. Bitbucket answers 404 for a private repository it hides
     * from anonymous callers, so such a 404 means "add credentials", not "no such pull request".
     */
    anonymous: Schema.optional(Schema.Boolean),
  },
) {
  get detail(): string {
    return this.status === 429
      ? `Bitbucket's API rate limit was reached (HTTP 429); ${resumeText(this.retryAt)}.`
      : `Bitbucket returned HTTP ${this.status}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in ${this.operation}: ${this.detail}`;
  }
}

export class BitbucketResponseBodyReadError extends Schema.TaggedError<BitbucketResponseBodyReadError>()(
  "BitbucketResponseBodyReadError",
  {
    operation: BitbucketApiOperation,
    status: Schema.Int,
    retryAt: Schema.optional(Schema.Number),
    cause: Schema.Defect(),
    /** The request carried no credential, as on `BitbucketResponseError`. */
    anonymous: Schema.optional(Schema.Boolean),
  },
) {
  get detail(): string {
    return `Bitbucket returned HTTP ${this.status}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in ${this.operation}: ${this.detail}`;
  }
}

export class BitbucketResponseDecodeError extends Schema.TaggedError<BitbucketResponseDecodeError>()(
  "BitbucketResponseDecodeError",
  {
    operation: BitbucketApiOperation,
    status: Schema.Int,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return "Bitbucket returned invalid JSON for the requested resource.";
  }

  override get message(): string {
    return `Bitbucket API failed in ${this.operation}: ${this.detail}`;
  }
}

export class BitbucketRepositoryVcsResolveError extends Schema.TaggedError<BitbucketRepositoryVcsResolveError>()(
  "BitbucketRepositoryVcsResolveError",
  {
    cwd: Schema.String,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return `Failed to resolve VCS repository for ${this.cwd}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in resolveRepository: ${this.detail}`;
  }
}

export class BitbucketRepositoryRemotesListError extends Schema.TaggedError<BitbucketRepositoryRemotesListError>()(
  "BitbucketRepositoryRemotesListError",
  {
    cwd: Schema.String,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return `Failed to list remotes for ${this.cwd}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in resolveRepository: ${this.detail}`;
  }
}

export class BitbucketRepositoryRemoteNotFoundError extends Schema.TaggedError<BitbucketRepositoryRemoteNotFoundError>()(
  "BitbucketRepositoryRemoteNotFoundError",
  {
    cwd: Schema.String,
  },
) {
  get detail(): string {
    return `No Bitbucket repository remote was detected for ${this.cwd}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in resolveRepository: ${this.detail}`;
  }
}

export class BitbucketPullRequestBodyReadError extends Schema.TaggedError<BitbucketPullRequestBodyReadError>()(
  "BitbucketPullRequestBodyReadError",
  {
    cwd: Schema.String,
    bodyFile: Schema.String,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return `Failed to read pull request body file ${this.bodyFile}.`;
  }

  override get message(): string {
    return `Bitbucket API failed in createPullRequest: ${this.detail}`;
  }
}

export class BitbucketCheckoutError extends Schema.TaggedError<BitbucketCheckoutError>()(
  "BitbucketCheckoutError",
  {
    cwd: Schema.String,
    reference: Schema.String,
    cause: Schema.Defect(),
  },
) {
  get detail(): string {
    return "Failed to check out the Bitbucket pull request.";
  }

  override get message(): string {
    return `Bitbucket API failed in checkoutPullRequest: ${this.detail}`;
  }
}

/** Reject response-supplied URLs that could leak credentials. */
export class BitbucketUntrustedUrlError extends Schema.TaggedError<BitbucketUntrustedUrlError>()(
  "BitbucketUntrustedUrlError",
  {
    /** Host only; signed URL queries can contain credentials. */
    host: Schema.String,
  },
) {
  get detail(): string {
    return `The response pointed at ${this.host}, outside the configured Bitbucket.`;
  }

  override get message(): string {
    return `Bitbucket API failed in request: ${this.detail}`;
  }
}

export const BitbucketApiError = Schema.Union([
  BitbucketUntrustedUrlError,
  BitbucketRepositoryLocatorError,
  BitbucketRequestError,
  BitbucketResponseError,
  BitbucketResponseBodyReadError,
  BitbucketResponseDecodeError,
  BitbucketRepositoryVcsResolveError,
  BitbucketRepositoryRemotesListError,
  BitbucketRepositoryRemoteNotFoundError,
  BitbucketPullRequestBodyReadError,
  BitbucketCheckoutError,
  SourceControlRateLimit.SourceControlRateLimitPausedError,
  SettingsSecretUnresolvedError,
]);
export type BitbucketApiError = typeof BitbucketApiError.Type;
const isBitbucketApiError = Schema.is(BitbucketApiError);

const RawBitbucketRepositorySchema = Schema.Struct({
  full_name: TrimmedNonEmptyString,
  links: Schema.Struct({
    html: Schema.optional(
      Schema.Struct({
        href: TrimmedNonEmptyString,
      }),
    ),
    clone: Schema.optional(
      Schema.Array(
        Schema.Struct({
          name: TrimmedNonEmptyString,
          href: TrimmedNonEmptyString,
        }),
      ),
    ),
  }),
  mainbranch: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: TrimmedNonEmptyString,
      }),
    ),
  ),
});

const RawBitbucketBranchingModelSchema = Schema.Struct({
  development: Schema.optional(
    Schema.Struct({
      branch: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            name: Schema.optional(TrimmedNonEmptyString),
          }),
        ),
      ),
      is_valid: Schema.optional(Schema.Boolean),
      name: Schema.optional(Schema.NullOr(Schema.String)),
      use_mainbranch: Schema.optional(Schema.Boolean),
    }),
  ),
});

const BitbucketUserSchema = Schema.Struct({
  username: Schema.optional(TrimmedNonEmptyString),
  display_name: Schema.optional(TrimmedNonEmptyString),
  account_id: Schema.optional(TrimmedNonEmptyString),
});

export interface BitbucketRepositoryLocator {
  readonly workspace: string;
  readonly repoSlug: string;
}

export class BitbucketApi extends Context.Service<
  BitbucketApi,
  {
    readonly probeAuth: Effect.Effect<SourceControlProviderAuth, never>;

    readonly request: (input: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE";
      readonly url: string;
      readonly body?: string;
      readonly maxBytes?: number;
    }) => Effect.Effect<{ readonly body: string; readonly truncated: boolean }, BitbucketApiError>;
    readonly listPullRequests: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly headSelector: string;
      readonly source?: SourceControlProvider.SourceControlRefSelector;
      readonly state: "open" | "closed" | "merged" | "all";
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<NormalizedBitbucketPullRequestRecord>, BitbucketApiError>;
    readonly getPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly reference: string;
    }) => Effect.Effect<NormalizedBitbucketPullRequestRecord, BitbucketApiError>;
    readonly getRepositoryCloneUrls: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly repository: string;
    }) => Effect.Effect<SourceControlRepositoryCloneUrls, BitbucketApiError>;
    readonly createRepository: (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly visibility: SourceControlRepositoryVisibility;
    }) => Effect.Effect<SourceControlRepositoryCloneUrls, BitbucketApiError>;
    readonly createPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly baseBranch: string;
      readonly headSelector: string;
      readonly source?: SourceControlProvider.SourceControlRefSelector;
      readonly target?: SourceControlProvider.SourceControlRefSelector;
      readonly title: string;
      readonly bodyFile: string;
    }) => Effect.Effect<void, BitbucketApiError>;
    readonly getDefaultBranch: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
    }) => Effect.Effect<string | null, BitbucketApiError>;
    readonly checkoutPullRequest: (input: {
      readonly cwd: string;
      readonly context?: SourceControlProvider.SourceControlProviderContext;
      readonly reference: string;
      readonly force?: boolean;
    }) => Effect.Effect<void, BitbucketApiError>;
  }
>()("@houston-app/source-control-bitbucket/server/BitbucketApi") {}

function nonEmpty(value: string | undefined): Option.Option<string> {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? Option.none() : Option.some(trimmed);
}

const LEADING_HASH = /^#/;
const URL_MATCH_PATTERN = /(?:pull-requests|pullrequests|pull-request|pull|pr)\/(\d+)(?:\D.*)?$/i;

function normalizeChangeRequestId(reference: string): string {
  const trimmed = reference.trim().replace(LEADING_HASH, "");
  const urlMatch = URL_MATCH_PATTERN.exec(trimmed);
  return urlMatch?.[1] ?? trimmed;
}

function sourceWorkspace(input: {
  readonly headSelector: string;
  readonly source?: SourceControlProvider.SourceControlRefSelector;
}): string | undefined {
  if (input.source?.owner) return input.source.owner;
  return SourceControlProvider.parseSourceControlOwnerRef(input.headSelector)?.owner;
}

function toBitbucketStates(state: "open" | "closed" | "merged" | "all"): ReadonlyArray<string> {
  switch (state) {
    case "open":
      return ["OPEN"];
    case "closed":
      return ["DECLINED", "SUPERSEDED"];
    case "merged":
      return ["MERGED"];
    case "all":
      return ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"];
  }
}

function bitbucketQueryString(filters: ReadonlyArray<string>): string {
  return filters.join(" AND ");
}

/** The backslash goes first, or an escaped quote would become a backslash and a live quote. */
function filterLiteral(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function bitbucketBranchFilter(branches: ReadonlyArray<string>): string {
  const filters = branches.map((branch) => `source.branch.name = "${filterLiteral(branch)}"`);
  return filters.length === 1 ? filters[0]! : `(${filters.join(" OR ")})`;
}

function bitbucketStateFilter(states: ReadonlyArray<string>): string {
  return states.length === 1
    ? `state = "${states[0]}"`
    : `(${states.map((state) => `state = "${state}"`).join(" OR ")})`;
}

const GIT_SUFFIX = /\.git$/u;

function parseBitbucketRepositorySlug(value: string): BitbucketRepositoryLocator | null {
  const normalized = value.trim().replace(GIT_SUFFIX, "");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  if (parts.length < 2) return null;
  const workspace = parts.at(-2);
  const repoSlug = parts.at(-1);
  return workspace && repoSlug ? { workspace, repoSlug } : null;
}

function requireRepositoryLocator(
  repository: string,
): Effect.Effect<BitbucketRepositoryLocator, BitbucketApiError> {
  const locator = parseBitbucketRepositorySlug(repository);
  return locator
    ? Effect.succeed(locator)
    : Effect.fail(
        new BitbucketRepositoryLocatorError({
          repository,
        }),
      );
}

const SCP_MATCH_PATTERN = /^[a-zA-Z0-9._-]+@[^:/]+:(.+)$/;

function parseBitbucketRemoteUrl(remoteUrl: string): BitbucketRepositoryLocator | null {
  const trimmed = remoteUrl.trim();
  const scpMatch = SCP_MATCH_PATTERN.exec(trimmed);
  if (scpMatch?.[1]) {
    return parseBitbucketRepositorySlug(scpMatch[1]);
  }

  try {
    return parseBitbucketRepositorySlug(new URL(trimmed).pathname);
  } catch {
    return null;
  }
}

function normalizeRepositoryCloneUrls(
  raw: typeof RawBitbucketRepositorySchema.Type,
): SourceControlRepositoryCloneUrls {
  const httpClone =
    raw.links.clone?.find((entry) => entry.name.toLowerCase() === "https")?.href ??
    raw.links.html?.href;
  const sshClone = raw.links.clone?.find((entry) => entry.name.toLowerCase() === "ssh")?.href;

  return {
    nameWithOwner: raw.full_name,
    url: httpClone ?? raw.links.html?.href ?? raw.full_name,
    sshUrl: sshClone ?? httpClone ?? raw.full_name,
  };
}

function defaultChangeRequestTargetBranch(input: {
  readonly repository: typeof RawBitbucketRepositorySchema.Type;
  readonly branchingModel: typeof RawBitbucketBranchingModelSchema.Type | null;
}): string | null {
  const repositoryMainBranch = input.repository.mainbranch?.name ?? null;
  const development = input.branchingModel?.development;
  if (!development || development.use_mainbranch === true || development.is_valid === false) {
    return repositoryMainBranch;
  }

  const developmentBranch = development.branch?.name?.trim() ?? development.name?.trim() ?? "";
  if (developmentBranch.length === 0 || developmentBranch === "null") {
    return repositoryMainBranch;
  }

  return developmentBranch;
}

function shouldPreferSshRemote(originRemoteUrl: string | null): boolean {
  if (!originRemoteUrl) return false;
  return isSshRemoteUrl(originRemoteUrl);
}

function selectCloneUrl(input: {
  readonly cloneUrls: SourceControlRepositoryCloneUrls;
  readonly originRemoteUrl: string | null;
}): string {
  return shouldPreferSshRemote(input.originRemoteUrl)
    ? input.cloneUrls.sshUrl
    : input.cloneUrls.url;
}

function checkoutBranchName(input: {
  readonly pullRequestId: number;
  readonly headBranch: string;
  readonly isCrossRepository: boolean;
}): string {
  if (!input.isCrossRepository) {
    return input.headBranch;
  }

  return `houston/pr-${input.pullRequestId}/${sanitizeBranchFragment(input.headBranch)}`;
}

function repositoryNameWithOwner(
  repository: Schema.Schema.Type<typeof BitbucketPullRequestSchema>["source"]["repository"],
): string | null {
  const fullName = repository?.full_name?.trim() ?? "";
  return fullName.length > 0 ? fullName : null;
}

function repositoryOwnerName(repositoryName: string): string {
  return repositoryName.split("/")[0]?.trim() || "bitbucket";
}

type BitbucketCredential =
  | { readonly kind: "access-token"; readonly accessToken: string }
  | { readonly kind: "api-token"; readonly email: string; readonly apiToken: string };

/** Invalid header values can throw errors containing credentials; treat them as unset. */
const HEADER_SAFE = /^[\x21-\x7e]+$/u;

function credentialFrom(input: {
  readonly accessToken: string;
  readonly email: string;
  readonly apiToken: string;
}): BitbucketCredential | null {
  if (HEADER_SAFE.test(input.accessToken)) {
    return { kind: "access-token", accessToken: input.accessToken };
  }
  if (HEADER_SAFE.test(input.email) && HEADER_SAFE.test(input.apiToken)) {
    return { kind: "api-token", email: input.email, apiToken: input.apiToken };
  }
  return null;
}

const resolveCredential = Effect.fn("BitbucketApi.resolveCredential")(function* (
  settings: BitbucketClient.BitbucketSettings,
  secretProviders: ServerSettings["secretProviders"],
  env: Config.Success<typeof BitbucketApiEnvConfig>,
) {
  const accessToken = yield* requireSettingsSecretLiteral(settings.accessToken, secretProviders);
  const apiToken = HEADER_SAFE.test(accessToken)
    ? ""
    : yield* requireSettingsSecretLiteral(settings.apiToken, secretProviders);
  return (
    credentialFrom({ accessToken, email: settings.email, apiToken }) ??
    credentialFrom({
      accessToken: Option.getOrElse(env.accessToken, () => ""),
      email: Option.getOrElse(env.email, () => ""),
      apiToken: Option.getOrElse(env.apiToken, () => ""),
    })
  );
});

function authFromCredential(credential: BitbucketCredential | null): SourceControlProviderAuth {
  if (credential?.kind === "access-token") {
    return {
      status: "unknown",
      account: Option.none(),
      host: Option.some("bitbucket.org"),
      detail: Option.some("An access token is configured."),
    };
  }

  if (credential?.kind === "api-token") {
    return {
      status: "unknown",
      account: Option.some(credential.email),
      host: Option.some("bitbucket.org"),
      detail: Option.some("An API token is configured."),
    };
  }

  return {
    status: "unauthenticated",
    account: Option.none(),
    host: Option.some("bitbucket.org"),
    detail: Option.some(
      "Add a Bitbucket token in Settings → Connections → Source control and issue trackers, or set the HOUSTON_BITBUCKET_* environment variables on the server.",
    ),
  };
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

const RATE_LIMIT_HEADER = /^\d{1,9}$/u;

/** Anonymous-hold fallback when Bitbucket names no retry time: 30 s doubling to 15 minutes. */
const ANONYMOUS_FALLBACK_COOLDOWN_MS = 30_000;
const ANONYMOUS_FALLBACK_MAX_MS = 15 * 60_000;

function rateLimitHeader(
  response: HttpClientResponse.HttpClientResponse,
  name: string,
): number | undefined {
  const value = response.status === 429 ? response.headers[name]?.trim() : undefined;
  return value !== undefined && RATE_LIMIT_HEADER.test(value) ? Number(value) : undefined;
}

const responseError = Effect.fn("BitbucketApi.responseError")(function* (
  operation: BitbucketApiOperation,
  response: HttpClientResponse.HttpClientResponse,
  anonymous: boolean,
): Effect.fn.Return<never, BitbucketApiError> {
  const now = yield* Clock.currentTimeMillis;
  const retryAt = SourceControlRateLimit.retryAtFromHeader(response.headers["retry-after"], now);
  const collected = yield* collectUint8StreamText({
    stream: response.stream,
    maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new BitbucketResponseBodyReadError({
          operation,
          status: response.status,
          retryAt,
          cause,
          ...(anonymous ? { anonymous } : {}),
        }),
    ),
  );
  const rateLimit = rateLimitHeader(response, "x-ratelimit-limit");
  const rateLimitRemaining = rateLimitHeader(response, "x-ratelimit-remaining");
  return yield* new BitbucketResponseError({
    operation,
    status: response.status,
    responseBodyLength: collected.text.length,
    retryAt,
    ...(rateLimit === undefined ? {} : { rateLimit }),
    ...(rateLimitRemaining === undefined ? {} : { rateLimitRemaining }),
    ...(anonymous ? { anonymous } : {}),
  });
});

type PullRequestRow = Schema.Schema.Type<typeof BitbucketPullRequestSchema>;

/** Names the limit, when it was reached, and how many lookups it failed. */
const logRateLimited = (cause: Cause.Cause<BitbucketApiError>, lookups: number) => {
  const [error] = cause.reasons.flatMap((reason) => (reason._tag === "Fail" ? [reason.error] : []));
  // An anonymous 429 is a missing credential, already reported to the reader; repeating it
  // per held lookup would be a warning storm.
  return error?._tag === "BitbucketResponseError" &&
    error.status === 429 &&
    error.anonymous !== true
    ? Effect.logWarning(
        `Bitbucket API rate limit reached (HTTP 429) during branch pull-request lookup; ${lookups} lookups paused`,
        {
          operation: "listPullRequests",
          status: error.status,
          lookups,
          retryAt: error.retryAt === undefined ? null : isoTime(error.retryAt),
          rateLimit: error.rateLimit ?? null,
          rateLimitRemaining: error.rateLimitRemaining ?? null,
        },
      )
    : Effect.void;
};

/** One branch's share of a batched pull-request lookup. */
interface BranchPullRequestLookup extends Request.Request<
  ReadonlyArray<NormalizedBitbucketPullRequestRecord>,
  BitbucketApiError
> {
  readonly _tag: "BranchPullRequestLookup";
  readonly repository: BitbucketRepositoryLocator;
  readonly branch: string;
  readonly states: ReadonlyArray<string>;
  readonly limit: number;
  /** Repository, state filter, credential scope and interactivity: what one request can share. */
  readonly batchKey: string;
}
const BranchPullRequestLookup = Request.tagged<BranchPullRequestLookup>("BranchPullRequestLookup");

const TRAILING_SLASHES = /\/+$/u;
const QUERY_OR_FRAGMENT = /[?#]/u;
const HTTP_URL_PREFIX = /^https?:\/\//u;

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* BitbucketApiEnvConfig;
  const host = yield* SourceControlHost.SourceControlHost;
  const git = host.git;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const limits = yield* SourceControlRateLimit.SourceControlRateLimit;
  const slots = yield* Semaphore.make(CONCURRENCY);
  // The repository host PullRequestService keys its own backoff under, so both share one pause.
  const rateLimitKey = {
    provider: SourceControlProviderKind.make("bitbucket"),
    host: "bitbucket.org",
  };

  const servesHost = yield* BitbucketServesHost;

  const servesProvider = (provider: SourceControlProviderInfo | null) =>
    provider?.kind === "bitbucket" && servesHost(URL.parse(provider.baseUrl)?.hostname ?? "");

  const apiUrl = (path: string) => `${config.baseUrl.replace(TRAILING_SLASHES, "")}${path}`;

  const currentCredential = host.settings.getWithSecrets(BitbucketClient.definition.kind).pipe(
    Effect.map((settings) => ({
      bitbucket: readSourceControlHostSettings(
        BitbucketClient.settings,
        settings.sourceControlHosts[BitbucketClient.definition.kind],
      ),
      secretProviders: settings.secretProviders,
    })),
    Effect.catch((error) =>
      // No cause: a settings decode error can quote a hand-edited token.
      Effect.logWarning("failed to read Bitbucket credentials from settings", {
        operation: error.operation,
      }).pipe(
        Effect.as({
          bitbucket: readSourceControlHostSettings(BitbucketClient.settings, {}),
          secretProviders: {},
        }),
      ),
    ),
    Effect.flatMap(({ bitbucket, secretProviders }) =>
      resolveCredential(bitbucket, secretProviders, config),
    ),
  );

  const authorize = (
    credential: BitbucketCredential | null,
    request: HttpClientRequest.HttpClientRequest,
  ) => ({
    request:
      credential === null
        ? request
        : credential.kind === "access-token"
          ? request.pipe(HttpClientRequest.bearerToken(credential.accessToken))
          : request.pipe(HttpClientRequest.basicAuth(credential.email, credential.apiToken)),
    anonymous: credential === null,
  });

  // Held in memory and compared, never logged: a changed credential is a changed answer.
  const signatureOf = (credential: BitbucketCredential | null) =>
    credential === null ? "anonymous" : JSON.stringify(credential);

  const notFound = makeBitbucketNotFoundMemory();

  // Repositories that answered a read sent without a credential, and one turn each to ask.
  const readable = new Set<string>();
  const asking = new Map<string, Semaphore.Semaphore>();
  const repositoriesUrl = apiUrl("/repositories/");

  /** The repository a URL reads inside of; null for the repository itself and anything else. */
  const repositoryAround = (url: string): string | null => {
    if (!url.startsWith(repositoriesUrl)) return null;
    const path = url.slice(repositoriesUrl.length).split(QUERY_OR_FRAGMENT, 1)[0] ?? "";
    const [workspace, repoSlug, resource] = path.split("/");
    // Bitbucket ignores case here, and a remote and a link may not agree on it.
    return resource === undefined
      ? null
      : `${repositoriesUrl}${`${workspace}/${repoSlug}`.toLowerCase()}`;
  };

  /**
   * A read Bitbucket answered 404 is not sent again until its wait passes, the credential
   * changes, or a write succeeds. A user waiting on the answer still asks the host, and a good
   * answer ends the wait. The refusal carries the host's own status, so callers classify it as
   * they did the first answer.
   */
  const remembering = Effect.fn("BitbucketApi.rememberNotFound")(function* <A, R>(
    input: {
      readonly method: string;
      readonly url: string;
      readonly operation: BitbucketApiOperation;
      readonly credential: BitbucketCredential | null;
    },
    run: Effect.Effect<A, BitbucketApiError, R>,
  ) {
    if (input.method !== "GET") {
      return yield* run.pipe(Effect.tap(() => Effect.sync(() => notFound.clear())));
    }
    const signature = signatureOf(input.credential);
    const path = input.url.split(QUERY_OR_FRAGMENT, 1)[0] ?? input.url;
    const interactive = yield* SourceControlRateLimit.Interactive;
    const refused = interactive
      ? null
      : notFound.refusal(signature, path, yield* Clock.currentTimeMillis);
    if (refused !== null) {
      return yield* new BitbucketResponseError({
        operation: input.operation,
        status: 404,
        responseBodyLength: 0,
        ...(refused.anonymous ? { anonymous: true } : {}),
      });
    }
    return yield* run.pipe(
      Effect.tap(() => Effect.sync(() => notFound.forget(path))),
      Effect.tapError((error) =>
        error._tag === "BitbucketResponseError" && error.status === 404
          ? Clock.currentTimeMillis.pipe(
              Effect.tap((now) =>
                Effect.sync(() => {
                  notFound.record(signature, path, now, input.credential === null);
                  // The repository may have turned private, so ask about it again.
                  if (input.credential === null) readable.delete(repositoryAround(path) ?? "");
                }),
              ),
            )
          : Effect.void,
      ),
    );
  });

  // An anonymous 429 records no shared pause, which would reclassify the next read as
  // rate-limited instead of unauthenticated; BitbucketApi holds anonymous background reads
  // itself until the retry time (or a fallback cooldown, in memory like the not-found memory).
  const anonymousHold = { retryAt: 0, attempt: 0 };
  const recordAnonymousRateLimit = (retryAt: number | undefined) =>
    Clock.currentTimeMillis.pipe(
      Effect.tap((now) =>
        Effect.sync(() => {
          anonymousHold.attempt += 1;
          const cooldown = Math.min(
            ANONYMOUS_FALLBACK_COOLDOWN_MS * 2 ** Math.max(0, anonymousHold.attempt - 1),
            ANONYMOUS_FALLBACK_MAX_MS,
          );
          anonymousHold.retryAt = retryAt !== undefined && retryAt > now ? retryAt : now + cooldown;
        }),
      ),
    );

  const refuseWhileHeld = Effect.fnUntraced(function* (operation: BitbucketApiOperation) {
    const now = yield* Clock.currentTimeMillis;
    if (anonymousHold.retryAt > now) {
      return yield* new BitbucketResponseError({
        operation,
        status: 429,
        responseBodyLength: 0,
        retryAt: anonymousHold.retryAt,
        anonymous: true,
      });
    }
  });

  /**
   * Every request waits for one of the shared slots and honors the pause a 429 starts for the
   * host, so queued lookups do not each spend a 429. A background read fails while paused; a write
   * or an interactive read has a user waiting, so it still goes out. An anonymous background
   * read is held by the anonymous hold above and answered with the same anonymous 429.
   */
  const throttled = Effect.fn("BitbucketApi.throttled")(function* <A, R>(
    method: string,
    operation: BitbucketApiOperation,
    use: (credential: BitbucketCredential | null) => Effect.Effect<A, BitbucketApiError, R>,
  ) {
    const interactive = yield* SourceControlRateLimit.Interactive;
    const options = interactive || method !== "GET" ? { allowPaused: true } : undefined;
    // A local settings read, not a host call: it stays outside the request timeout, which
    // bounds only the request itself.
    const credential = yield* currentCredential;
    const heldCheck =
      !interactive && method === "GET" && credential === null
        ? refuseWhileHeld(operation)
        : Effect.void;
    // Before the wait, a paused host fails at once; again with the slot held, since a pause or a
    // hold can start while a read queues.
    yield* heldCheck;
    yield* limits.check(rateLimitKey, options);
    return yield* slots.withPermit(
      heldCheck.pipe(
        Effect.andThen(limits.check(rateLimitKey, options)),
        Effect.flatMap((lease) =>
          use(credential).pipe(
            Effect.tap(() =>
              credential === null
                ? Effect.sync(() => {
                    anonymousHold.retryAt = 0;
                    anonymousHold.attempt = 0;
                  })
                : limits.recordSuccess({ ...rateLimitKey, lease }),
            ),
            Effect.tapError((error) =>
              (error._tag === "BitbucketResponseError" ||
                error._tag === "BitbucketResponseBodyReadError") &&
              error.status === 429
                ? error.anonymous === true
                  ? recordAnonymousRateLimit(error.retryAt)
                  : limits.recordRateLimit({ ...rateLimitKey, lease, retryAt: error.retryAt })
                : Effect.void,
            ),
          ),
        ),
      ),
    );
  });

  const decodeResponse = <S extends Schema.Top>(
    operation: BitbucketApiOperation,
    schema: S,
    response: HttpClientResponse.HttpClientResponse,
    anonymous: boolean,
  ): Effect.Effect<S["Type"], BitbucketApiError, S["DecodingServices"]> =>
    HttpClientResponse.matchStatus({
      "2xx": (success) =>
        HttpClientResponse.schemaBodyJson(schema)(success).pipe(
          Effect.mapError(
            (cause) =>
              new BitbucketResponseDecodeError({
                operation,
                status: success.status,
                cause,
              }),
          ),
        ),
      orElse: (failed) => responseError(operation, failed, anonymous),
    })(response);

  const executeJson = <S extends Schema.Top>(
    operation: BitbucketApiOperation,
    request: HttpClientRequest.HttpClientRequest,
    schema: S,
  ): Effect.Effect<S["Type"], BitbucketApiError, S["DecodingServices"]> =>
    askRepositoryFirst(request.method, request.url).pipe(
      Effect.andThen(
        throttled(request.method, operation, (credential) => {
          const authed = authorize(credential, request.pipe(HttpClientRequest.acceptJson));
          return remembering(
            { method: request.method, url: request.url, operation, credential },
            httpClient.execute(authed.request).pipe(
              Effect.mapError((cause) => new BitbucketRequestError({ operation, cause })),
              Effect.flatMap((response) =>
                decodeResponse(operation, schema, response, authed.anonymous),
              ),
            ),
          ).pipe(
            Effect.timeout(BITBUCKET_API_REQUEST_TIMEOUT),
            Effect.catchTags({
              TimeoutError: (cause) => Effect.fail(new BitbucketRequestError({ operation, cause })),
            }),
          );
        }),
      ),
    );

  const resolveRepository = Effect.fn("BitbucketApi.resolveRepository")(function* (input: {
    readonly cwd: string;
    readonly reference?: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly repository?: string;
  }) {
    if (input.context?.provider.kind === "bitbucket" && !servesProvider(input.context.provider)) {
      // Falling back to another remote could act on a different repository.
      return yield* new BitbucketRepositoryRemoteNotFoundError({ cwd: input.cwd });
    }
    if (input.repository !== undefined) {
      return yield* requireRepositoryLocator(input.repository);
    }

    const url = input.reference ? URL.parse(input.reference) : null;
    const link = url ? definition.parseChangeRequestUrl(url) : null;
    if (link) return yield* requireRepositoryLocator(link.repository);

    const fromContext =
      input.context?.provider.kind === "bitbucket"
        ? parseBitbucketRemoteUrl(input.context.remoteUrl)
        : null;
    if (fromContext) return fromContext;

    const listRemotes = yield* git.remotes(input.cwd).pipe(
      Effect.mapError(
        (cause) =>
          new BitbucketRepositoryVcsResolveError({
            cwd: input.cwd,
            cause,
          }),
      ),
    );
    const remotes = yield* listRemotes.pipe(
      Effect.mapError(
        (cause) =>
          new BitbucketRepositoryRemotesListError({
            cwd: input.cwd,
            cause,
          }),
      ),
    );

    for (const remote of remotes.remotes) {
      if (!servesProvider(recognizeRemoteWith(definition, remote.url))) continue;
      const parsed = parseBitbucketRemoteUrl(remote.url);
      if (parsed) return parsed;
    }

    return yield* new BitbucketRepositoryRemoteNotFoundError({
      cwd: input.cwd,
    });
  });

  const getRepositoryFromLocator = (repository: BitbucketRepositoryLocator) =>
    executeJson(
      "getRepository",
      HttpClientRequest.get(
        apiUrl(
          `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}`,
        ),
      ),
      RawBitbucketRepositorySchema,
    );

  const getRepository = (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly repository?: string;
  }) => resolveRepository(input).pipe(Effect.flatMap(getRepositoryFromLocator));

  const getBranchingModelFromLocator = (repository: BitbucketRepositoryLocator) =>
    executeJson(
      "getBranchingModel",
      HttpClientRequest.get(
        apiUrl(
          `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/branching-model`,
        ),
      ),
      RawBitbucketBranchingModelSchema,
    );

  const getRawPullRequestFromRepository = (
    repository: BitbucketRepositoryLocator,
    reference: string,
  ) =>
    executeJson(
      "getPullRequest",
      HttpClientRequest.get(
        apiUrl(
          `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests/${encodeURIComponent(normalizeChangeRequestId(reference))}`,
        ),
      ),
      BitbucketPullRequestSchema,
    );

  const getRawPullRequest = (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly reference: string;
  }) =>
    resolveRepository(input).pipe(
      Effect.flatMap((repository) => getRawPullRequestFromRepository(repository, input.reference)),
    );

  const readConfigValueNullable = (cwd: string, key: string) =>
    git.readConfigValue(cwd, key).pipe(Effect.orElseSucceed(() => null));

  const resolveCheckoutRemote = Effect.fn("BitbucketApi.resolveCheckoutRemote")(function* (input: {
    readonly cwd: string;
    readonly context?: SourceControlProvider.SourceControlProviderContext;
    readonly destinationRepository: BitbucketRepositoryLocator;
    readonly sourceRepositoryName: string;
    readonly isCrossRepository: boolean;
  }) {
    if (!input.isCrossRepository) {
      const context = input.context?.provider.kind === "bitbucket" ? input.context : undefined;
      const remoteName =
        context?.remoteName ??
        (yield* git.resolvePrimaryRemoteName(input.cwd).pipe(Effect.orElseSucceed(() => null)));
      if (remoteName) {
        const remoteUrl =
          context?.remoteUrl ??
          (yield* readConfigValueNullable(input.cwd, `remote.${remoteName}.url`));
        const repository =
          remoteUrl && (context || recognizeRemoteWith(definition, remoteUrl))
            ? parseBitbucketRemoteUrl(remoteUrl)
            : null;
        if (
          repository &&
          `${repository.workspace}/${repository.repoSlug}`.toLowerCase() ===
            input.sourceRepositoryName.toLowerCase()
        ) {
          return remoteName;
        }
      }
    }

    const cloneUrls = yield* getRepository({
      cwd: input.cwd,
      repository: input.sourceRepositoryName,
      ...(input.context ? { context: input.context } : {}),
    }).pipe(Effect.map(normalizeRepositoryCloneUrls));
    const originRemoteUrl = yield* readConfigValueNullable(input.cwd, "remote.origin.url");
    return yield* git.ensureRemote({
      cwd: input.cwd,
      preferredName: input.isCrossRepository
        ? repositoryOwnerName(input.sourceRepositoryName)
        : input.destinationRepository.workspace,
      url: selectCloneUrl({ cloneUrls, originRemoteUrl }),
    });
  });

  const apiOrigin = originOf(config.baseUrl);

  const trustedUrl = (value: string): string | null => {
    if (!HTTP_URL_PREFIX.test(value)) return apiUrl(value);
    const origin = originOf(value);
    return origin !== null && origin === apiOrigin ? value : null;
  };

  /** Redirects forward auth headers; restrict them to the configured Bitbucket. */
  const send = (input: {
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly url: string;
    readonly body?: string;
    readonly redirects: number;
    readonly credential: BitbucketCredential | null;
  }): Effect.Effect<
    { readonly response: HttpClientResponse.HttpClientResponse; readonly anonymous: boolean },
    BitbucketApiError
  > => {
    const url = trustedUrl(input.url);
    if (url === null) {
      return Effect.fail(
        new BitbucketUntrustedUrlError({ host: originOf(input.url) ?? "an unreadable url" }),
      );
    }
    const base =
      input.method === "GET"
        ? HttpClientRequest.get(url)
        : input.method === "POST"
          ? HttpClientRequest.post(url)
          : input.method === "DELETE"
            ? HttpClientRequest.make("DELETE")(url)
            : HttpClientRequest.put(url);
    // Diff endpoints return patches, not JSON.
    const withBody =
      input.body === undefined
        ? base
        : base.pipe(HttpClientRequest.bodyText(input.body, "application/json"));
    return Effect.succeed(authorize(input.credential, withBody)).pipe(
      Effect.flatMap((authed) =>
        httpClient.execute(authed.request).pipe(
          Effect.mapError(
            (cause): BitbucketApiError =>
              new BitbucketRequestError({ operation: "request", cause }),
          ),
          Effect.map((response) => ({ response, anonymous: authed.anonymous })),
        ),
      ),
      Effect.flatMap(({ response, anonymous }) => {
        const location = response.headers.location;
        if (
          response.status >= 300 &&
          response.status < 400 &&
          location !== undefined &&
          input.redirects < MAX_REDIRECTS
        ) {
          return send({
            ...input,
            url: new URL(location, url).toString(),
            redirects: input.redirects + 1,
          });
        }
        return Effect.succeed({ response, anonymous });
      }),
    );
  };

  // Concurrent lookups in one repository share a request, and rows go back by source branch. Only
  // first pages are read: offset pages taken at different moments can skip a row. A branch is
  // answered when its query's first page has no next page or holds its limit of newest rows; the
  // rest are asked about again together, and then each with the request a lone lookup makes.
  const lookUpBranchPullRequests = Effect.fn("BitbucketApi.lookUpBranchPullRequests")(function* (
    entries: ReadonlyArray<Request.Entry<BranchPullRequestLookup>>,
  ) {
    const [first] = entries;
    if (first === undefined) return;
    const { repository, states } = first.request;
    const limits = new Map<string, number>();
    for (const { request } of entries) {
      limits.set(request.branch, Math.max(limits.get(request.branch) ?? 0, request.limit));
    }
    const limitOf = (branch: string) => limits.get(branch) ?? 0;
    const listRequest = (branches: ReadonlyArray<string>) =>
      HttpClientRequest.get(
        apiUrl(
          `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests`,
        ),
        {
          urlParams: {
            pagelen: String(
              Math.min(
                MAX_PAGE_SIZE,
                branches.reduce((total, branch) => total + limitOf(branch), 0),
              ),
            ),
            sort: "-updated_on",
            q: bitbucketQueryString([
              bitbucketBranchFilter(branches),
              bitbucketStateFilter(states),
            ]),
            state: states,
          },
        },
      );
    const answers = new Map<string, Exit.Exit<ReadonlyArray<PullRequestRow>, BitbucketApiError>>();

    const shared = yield* Effect.exit(
      Effect.gen(function* () {
        let pending = [...limits.keys()];
        for (let sent = 0; sent < SHARED_BRANCH_LOOKUP_REQUESTS; sent += 1) {
          const list = yield* executeJson(
            "listPullRequests",
            listRequest(pending),
            BitbucketPullRequestListSchema,
          );
          const rowsByBranch = new Map<string, Array<PullRequestRow>>(
            pending.map((branch) => [branch, []]),
          );
          for (const row of list.values) rowsByBranch.get(row.source.branch.name)?.push(row);
          const unanswered: Array<string> = [];
          for (const branch of pending) {
            const rows = rowsByBranch.get(branch) ?? [];
            // Newest first, so a branch with its limit of rows has its newest ones.
            if (list.next === undefined || rows.length >= limitOf(branch)) {
              answers.set(branch, Exit.succeed(rows));
            } else {
              unanswered.push(branch);
            }
          }
          // A query that answered nobody would answer nobody again.
          if (unanswered.length === pending.length) return unanswered;
          pending = unanswered;
          if (pending.length === 0) break;
        }
        return pending;
      }),
    );

    if (Exit.isFailure(shared)) {
      const unanswered = entries.filter(({ request }) => !answers.has(request.branch));
      yield* logRateLimited(shared.cause, unanswered.length);
      for (const { request } of unanswered)
        answers.set(request.branch, Exit.failCause(shared.cause));
    } else {
      // The request a lone lookup has always made, so its answer is as complete as before.
      yield* Effect.forEach(
        shared.value,
        (branch) =>
          executeJson(
            "listPullRequests",
            listRequest([branch]),
            BitbucketPullRequestListSchema,
          ).pipe(
            Effect.map((list): ReadonlyArray<PullRequestRow> => list.values),
            Effect.exit,
            Effect.tap((exit) =>
              Exit.isFailure(exit)
                ? logRateLimited(
                    exit.cause,
                    entries.filter(({ request }) => request.branch === branch).length,
                  )
                : Effect.void,
            ),
            Effect.map((exit) => answers.set(branch, exit)),
          ),
        { concurrency: CONCURRENCY, discard: true },
      );
    }

    for (const entry of entries) {
      const answer = answers.get(entry.request.branch)!;
      entry.completeUnsafe(
        Exit.map(answer, (rows) =>
          rows.slice(0, entry.request.limit).map(normalizeBitbucketPullRequestRecord),
        ),
      );
    }
  });

  const branchLookups = RequestResolver.makeGrouped<BranchPullRequestLookup, string>({
    key: ({ request }) => request.batchKey,
    resolver: lookUpBranchPullRequests,
  }).pipe(RequestResolver.batchN(BRANCH_LOOKUPS_PER_REQUEST));
  const branchLookupResolver = branchLookups.pipe(
    RequestResolver.setDelay(BRANCH_LOOKUP_BATCH_WINDOW),
  );
  const backgroundBranchLookupResolver = branchLookups.pipe(
    RequestResolver.setDelay(BACKGROUND_BRANCH_LOOKUP_BATCH_WINDOW),
  );

  const sendRequest: BitbucketApi["Service"]["request"] = (input) =>
    throttled(input.method, "request", (credential) =>
      remembering(
        {
          method: input.method,
          url: trustedUrl(input.url) ?? input.url,
          operation: "request",
          credential,
        },
        send({ ...input, redirects: 0, credential }).pipe(
          Effect.flatMap(({ response, anonymous }) =>
            HttpClientResponse.matchStatus({
              // Read through the body stream rather than `text`, so an oversized diff is stopped as
              // it arrives instead of being materialized whole and then cut.
              "2xx": (success) =>
                collectUint8StreamText({
                  stream: success.stream,
                  maxBytes: input.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
                }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new BitbucketResponseBodyReadError({
                        operation: "request",
                        status: success.status,
                        cause,
                        ...(anonymous ? { anonymous } : {}),
                      }),
                  ),
                  Effect.map((collected) => ({
                    body: collected.text,
                    truncated: collected.truncated,
                  })),
                ),
              orElse: (failed) => responseError("request", failed, anonymous),
            })(response),
          ),
        ),
      ).pipe(
        // This also caps redirect hops: no request can finish headers then stall its body forever.
        Effect.timeout(BITBUCKET_API_REQUEST_TIMEOUT),
        Effect.catchTags({
          TimeoutError: (cause) =>
            Effect.fail(new BitbucketRequestError({ operation: "request", cause })),
        }),
      ),
    );

  /**
   * Without a credential a private repository answers 404 to everything in it. So a read inside
   * one first asks about the repository, one caller at a time: its refusal is held by the 404
   * memory and answers every pull request and branch lookup there until the wait passes.
   */
  const askRepositoryFirst = Effect.fnUntraced(function* (method: string, url: string) {
    const repository = method === "GET" ? repositoryAround(url) : null;
    if (repository === null || readable.has(repository)) return;
    if ((yield* currentCredential) !== null) return;
    const turn = asking.get(repository) ?? Semaphore.makeUnsafe(1);
    asking.set(repository, turn);
    yield* turn.withPermit(
      Effect.suspend(() =>
        readable.has(repository)
          ? Effect.void
          : sendRequest({ method: "GET", url: repository }).pipe(
              Effect.tap(() => Effect.sync(() => readable.add(repository))),
            ),
      ),
    );
  });

  const request: BitbucketApi["Service"]["request"] = (input) =>
    askRepositoryFirst(input.method, trustedUrl(input.url) ?? input.url).pipe(
      Effect.andThen(sendRequest(input)),
    );

  return BitbucketApi.of({
    request,
    // Bitbucket answers anonymous /user with 401, so without a credential there is nothing to ask.
    probeAuth: currentCredential.pipe(
      Effect.flatMap((credential) =>
        credential === null
          ? Effect.succeed(authFromCredential(null))
          : executeJson(
              "probeAuth",
              HttpClientRequest.get(apiUrl("/user")),
              BitbucketUserSchema,
            ).pipe(
              Effect.map((user) => ({
                status: "authenticated" as const,
                account: nonEmpty(user.username ?? user.display_name ?? user.account_id),
                host: Option.some("bitbucket.org"),
                detail: Option.none<string>(),
              })),
              Effect.catch(() => currentCredential.pipe(Effect.map(authFromCredential))),
            ),
      ),
      Effect.catchTags({
        SettingsSecretUnresolvedError: (error) =>
          Effect.succeed<SourceControlProviderAuth>({
            status: "unauthenticated",
            account: Option.none(),
            host: Option.some("bitbucket.org"),
            detail: Option.some(error.message),
          }),
      }),
    ),
    listPullRequests: Effect.fn("BitbucketApi.listPullRequests")(function* (input) {
      const repository = yield* resolveRepository(input);
      const states = toBitbucketStates(input.state);
      const interactive = yield* SourceControlRateLimit.Interactive;
      const credentialScope = yield* SourceControlRateLimit.CredentialScope;
      return yield* Effect.request(
        BranchPullRequestLookup({
          repository,
          branch: SourceControlProvider.sourceBranch(input),
          states,
          limit: Math.max(1, Math.min(input.limit ?? 20, MAX_PAGE_SIZE)),
          batchKey: [
            repository.workspace,
            repository.repoSlug,
            states.join(","),
            credentialScope,
            String(interactive),
          ].join("\u0000"),
        }),
        interactive ? branchLookupResolver : backgroundBranchLookupResolver,
      );
    }),
    getPullRequest: Effect.fn("BitbucketApi.getPullRequest")(function (input) {
      return getRawPullRequest(input).pipe(Effect.map(normalizeBitbucketPullRequestRecord));
    }),
    getRepositoryCloneUrls: Effect.fn("BitbucketApi.getRepositoryCloneUrls")(function (input) {
      return getRepository(input).pipe(Effect.map(normalizeRepositoryCloneUrls));
    }),
    createRepository: Effect.fn("BitbucketApi.createRepository")(function (input) {
      return requireRepositoryLocator(input.repository).pipe(
        Effect.flatMap((repository) =>
          executeJson(
            "createRepository",
            HttpClientRequest.post(
              apiUrl(
                `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}`,
              ),
            ).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                scm: "git",
                is_private: input.visibility === "private",
              }),
            ),
            RawBitbucketRepositorySchema,
          ),
        ),
        Effect.map(normalizeRepositoryCloneUrls),
      );
    }),
    createPullRequest: Effect.fn("BitbucketApi.createPullRequest")(function* (input) {
      const repository = yield* resolveRepository(input);
      const description = yield* fileSystem.readFileString(input.bodyFile).pipe(
        Effect.mapError(
          (cause) =>
            new BitbucketPullRequestBodyReadError({
              cwd: input.cwd,
              bodyFile: input.bodyFile,
              cause,
            }),
        ),
      );
      const sourceOwner = sourceWorkspace(input);
      const body = {
        title: input.title,
        description,
        source: {
          branch: {
            name: SourceControlProvider.sourceBranch(input),
          },
          ...(sourceOwner
            ? {
                repository: {
                  full_name: `${sourceOwner}/${input.source?.repository ?? repository.repoSlug}`,
                },
              }
            : {}),
        },
        destination: {
          branch: {
            name: input.target?.refName ?? input.baseBranch,
          },
        },
      };

      yield* executeJson(
        "createPullRequest",
        HttpClientRequest.post(
          apiUrl(
            `/repositories/${encodeURIComponent(repository.workspace)}/${encodeURIComponent(repository.repoSlug)}/pullrequests`,
          ),
        ).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
        BitbucketPullRequestSchema,
      );
    }),
    getDefaultBranch: Effect.fn("BitbucketApi.getDefaultBranch")(function (input) {
      return resolveRepository(input).pipe(
        Effect.flatMap((locator) =>
          Effect.all(
            {
              repository: getRepositoryFromLocator(locator),
              branchingModel: getBranchingModelFromLocator(locator).pipe(
                Effect.orElseSucceed(
                  (): typeof RawBitbucketBranchingModelSchema.Type | null => null,
                ),
              ),
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.map(defaultChangeRequestTargetBranch),
      );
    }),
    checkoutPullRequest: Effect.fn("BitbucketApi.checkoutPullRequest")(
      function* (input) {
        const destinationRepository = yield* resolveRepository(input);
        const pullRequest = yield* getRawPullRequestFromRepository(
          destinationRepository,
          input.reference,
        );
        const destinationRepositoryName =
          repositoryNameWithOwner(pullRequest.destination.repository) ??
          `${destinationRepository.workspace}/${destinationRepository.repoSlug}`;
        const sourceRepositoryName =
          repositoryNameWithOwner(pullRequest.source.repository) ?? destinationRepositoryName;
        const isCrossRepository = sourceRepositoryName !== destinationRepositoryName;
        const remoteName = yield* resolveCheckoutRemote({
          cwd: input.cwd,
          destinationRepository,
          sourceRepositoryName,
          isCrossRepository,
          ...(input.context ? { context: input.context } : {}),
        });
        const remoteBranch = pullRequest.source.branch.name;
        const localBranch = checkoutBranchName({
          pullRequestId: pullRequest.id,
          headBranch: remoteBranch,
          isCrossRepository,
        });
        const localBranchNames = yield* git.listLocalBranchNames(input.cwd);
        const localBranchExists = localBranchNames.includes(localBranch);

        if (input.force === true || !localBranchExists) {
          yield* git.fetchRemoteBranch({
            cwd: input.cwd,
            remoteName,
            remoteBranch,
            localBranch,
          });
        } else {
          yield* git.fetchRemoteTrackingBranch({
            cwd: input.cwd,
            remoteName,
            remoteBranch,
          });
        }

        yield* git.setBranchUpstream({
          cwd: input.cwd,
          branch: localBranch,
          remoteName,
          remoteBranch,
        });
        yield* Effect.scoped(git.switchRef({ cwd: input.cwd, refName: localBranch }));
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError((cause) =>
            isBitbucketApiError(cause)
              ? cause
              : new BitbucketCheckoutError({
                  cwd: input.cwd,
                  reference: input.reference,
                  cause,
                }),
          ),
        ),
    ),
  });
});

export const layer = Layer.effect(BitbucketApi, make);
