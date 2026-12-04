import {
  INFERENCE_FIRST_CONTENT_TIMEOUT_SECONDS,
  InferenceServerId,
  type InferenceServerConfig,
  type InferenceServerSaveInput,
  type InferenceServerSnapshot,
} from "@houston-app/contracts/houston/inference";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const decodeInferenceServerId = Schema.decodeOption(InferenceServerId);
const TRAILING_SLASHES = /\/+$/;
const NON_ALNUM_RUN = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;
const LEADING_LETTER = /^[a-z]/;
const TRAILING_DASHES = /-+$/;

/**
 * An OpenAI-compatible root the server can probe. A bare host gets `/v1`, the root every supported
 * engine serves. Credentials and query strings are refused: they would be stored and shown in plain
 * text, while the API key field is kept as a secret.
 */
export function normalizeInferenceServerBaseUrl(raw: string): Result.Result<string, string> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return Result.fail("Enter the server URL.");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return Result.fail("Enter a full URL, such as http://localhost:11434/v1.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return Result.fail("Use an http:// or https:// URL.");
  }
  if (url.username !== "" || url.password !== "") {
    return Result.fail("Remove the credentials from the URL and put the key in API key.");
  }
  if (url.search !== "" || trimmed.includes("?")) {
    return Result.fail("Remove the query string; put any key in API key.");
  }
  if (url.hash !== "" || trimmed.includes("#")) {
    return Result.fail("Remove the #fragment from the URL.");
  }
  const path = url.pathname.replace(TRAILING_SLASHES, "");
  return Result.succeed(`${url.origin}${path === "" ? "/v1" : path}`);
}

/** Stable and readable in settings, so re-adding a server under the same name keeps its id. */
export function inferenceServerIdFromName(name: string): InferenceServerId | null {
  const slug = name.toLowerCase().replace(NON_ALNUM_RUN, "-").replace(EDGE_DASHES, "");
  if (slug === "") return null;
  const id = (LEADING_LETTER.test(slug) ? slug : `server-${slug}`)
    .slice(0, 64)
    .replace(TRAILING_DASHES, "");
  return Option.getOrNull(decodeInferenceServerId(id));
}

export interface InferenceServerDraft {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly maxConcurrentRequests: string;
  readonly watchdogEnabled: boolean;
  /** Minutes the gateway waits for a reply's first token; empty keeps the default. */
  readonly firstReplyMinutes: string;
}

export const EMPTY_INFERENCE_SERVER_DRAFT: InferenceServerDraft = {
  name: "",
  baseUrl: "",
  apiKey: "",
  maxConcurrentRequests: "",
  watchdogEnabled: true,
  firstReplyMinutes: "",
};

export const FIRST_REPLY_MINUTES = {
  default: INFERENCE_FIRST_CONTENT_TIMEOUT_SECONDS.default / 60,
  minimum: INFERENCE_FIRST_CONTENT_TIMEOUT_SECONDS.minimum / 60,
  maximum: INFERENCE_FIRST_CONTENT_TIMEOUT_SECONDS.maximum / 60,
} as const;

export function draftFromInferenceServer(
  snapshot: Pick<
    InferenceServerSnapshot,
    "displayName" | "baseUrl" | "maxConcurrentRequests" | "watchdog"
  >,
): InferenceServerDraft {
  const firstReplySeconds = snapshot.watchdog?.firstContentTimeoutSeconds;
  return {
    name: snapshot.displayName,
    baseUrl: snapshot.baseUrl,
    // A saved key never reaches the client; leaving this blank keeps it.
    apiKey: "",
    maxConcurrentRequests:
      snapshot.maxConcurrentRequests === undefined ? "" : String(snapshot.maxConcurrentRequests),
    watchdogEnabled: snapshot.watchdog?.enabled !== false,
    firstReplyMinutes: firstReplySeconds === undefined ? "" : String(firstReplySeconds / 60),
  };
}

export type InferenceServerTarget =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly id: InferenceServerId; readonly enabled: boolean };

export type InferenceServerDraftIssues = {
  readonly [Field in keyof InferenceServerDraft]?: string;
};

/** The RPC input a draft adds or replaces, or every field that blocks it, one message each. */
export function inferenceServerFromDraft(
  draft: InferenceServerDraft,
  existingIds: ReadonlySet<string>,
  target: InferenceServerTarget,
): Result.Result<InferenceServerSaveInput, InferenceServerDraftIssues> {
  const issues: { -readonly [Field in keyof InferenceServerDraft]?: string } = {};
  const baseUrl = normalizeInferenceServerBaseUrl(draft.baseUrl);
  if (Result.isFailure(baseUrl)) issues.baseUrl = baseUrl.failure;

  const name = draft.name.trim();
  let id: InferenceServerId | null = null;
  if (target.mode === "edit") {
    id = target.id;
  } else {
    let host = "";
    if (Result.isSuccess(baseUrl)) host = new URL(baseUrl.success).hostname;
    id = inferenceServerIdFromName(name || host);
    if (id === null && name !== "") issues.name = "The name needs at least one letter or digit.";
    else if (id !== null && existingIds.has(id)) issues.name = "A server with this name exists.";
  }

  const concurrencyText = draft.maxConcurrentRequests.trim();
  const maxConcurrentRequests = concurrencyText === "" ? undefined : Number(concurrencyText);
  if (
    maxConcurrentRequests !== undefined &&
    (!Number.isInteger(maxConcurrentRequests) || maxConcurrentRequests < 1)
  ) {
    issues.maxConcurrentRequests = "Enter a whole number of 1 or more, or leave it empty.";
  }

  const firstReplyText = draft.firstReplyMinutes.trim();
  const firstReplyMinutes = firstReplyText === "" ? undefined : Number(firstReplyText);
  if (
    firstReplyMinutes !== undefined &&
    (!Number.isInteger(firstReplyMinutes) ||
      firstReplyMinutes < FIRST_REPLY_MINUTES.minimum ||
      firstReplyMinutes > FIRST_REPLY_MINUTES.maximum)
  ) {
    issues.firstReplyMinutes = `Enter whole minutes from ${FIRST_REPLY_MINUTES.minimum} to ${FIRST_REPLY_MINUTES.maximum}, or leave it empty for ${FIRST_REPLY_MINUTES.default}.`;
  }
  // An edit always sends it, so turning it back on or clearing the wait restores the defaults.
  const watchdog =
    target.mode === "add" && draft.watchdogEnabled && firstReplyMinutes === undefined
      ? undefined
      : {
          ...(draft.watchdogEnabled ? {} : { enabled: false }),
          ...(firstReplyMinutes === undefined
            ? {}
            : { firstContentTimeoutSeconds: firstReplyMinutes * 60 }),
        };

  const apiKey = draft.apiKey.trim();
  if (id === null || Result.isFailure(baseUrl) || Object.keys(issues).length > 0) {
    return Result.fail(issues);
  }
  return Result.succeed({
    id,
    ...(name === "" ? {} : { displayName: name }),
    baseUrl: baseUrl.success,
    ...(apiKey === "" ? {} : { apiKey }),
    enabled: target.mode === "edit" ? target.enabled : true,
    ...(maxConcurrentRequests === undefined ? {} : { maxConcurrentRequests }),
    ...(watchdog === undefined ? {} : { watchdog }),
  });
}

const LOOPBACK_HOSTS = new Set(["localhost", "0.0.0.0", "[::1]", "::1"]);
const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*$/i;

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname) || hostname.startsWith("127.");
}

/**
 * The name another machine reaches `label`'s machine by: its label when that reads as a host
 * name, else the address of its first LAN endpoint.
 */
export function inferenceServerOriginHost(
  label: string,
  directEndpoints: ReadonlyArray<{ readonly kind: string; readonly httpBaseUrl: string }> = [],
): string | null {
  if (HOSTNAME_PATTERN.test(label)) return label;
  for (const endpoint of directEndpoints) {
    try {
      const host = new URL(endpoint.httpBaseUrl).hostname;
      if (!isLoopbackHost(host)) return host;
    } catch {
      continue;
    }
  }
  return null;
}

/** A server's address as another machine sees it: loopback names become the origin's host. */
function shareInferenceServerBaseUrl(baseUrl: string, originHost: string | null): string {
  if (originHost === null) return baseUrl;
  try {
    const url = new URL(baseUrl);
    if (!isLoopbackHost(url.hostname)) return baseUrl;
    url.hostname = originHost;
    return url.toString().replace(TRAILING_SLASHES, "");
  } catch {
    return baseUrl;
  }
}

export interface InferenceServerOffer {
  readonly id: InferenceServerId;
  readonly name: string;
  readonly baseUrl: string;
  /** The origin keeps a key this machine cannot copy, so it must be entered again. */
  readonly needsKey: boolean;
}

/** Servers on another machine that this one lacks, at the address this one would use. */
export function inferenceServerOffers(
  current: Readonly<Record<string, InferenceServerConfig>> | undefined,
  origin: {
    readonly servers: Readonly<Record<string, InferenceServerConfig>> | undefined;
    readonly host: string | null;
    /** Ids whose origin snapshots report a saved key; keys never cross machines. */
    readonly keyedServerIds?: ReadonlySet<string>;
  },
): ReadonlyArray<InferenceServerOffer> {
  const present = Object.entries(current ?? {});
  const ids = new Set(present.map(([id]) => id));
  const urls = new Set(present.map(([, config]) => config.baseUrl));
  const offers: InferenceServerOffer[] = [];
  for (const [rawId, config] of Object.entries(origin.servers ?? {})) {
    const id = rawId as InferenceServerId;
    const baseUrl = shareInferenceServerBaseUrl(config.baseUrl, origin.host);
    if (ids.has(id) || urls.has(baseUrl)) continue;
    offers.push({
      id,
      name: config.displayName ?? id,
      baseUrl,
      needsKey: origin.keyedServerIds?.has(id) === true,
    });
  }
  return offers;
}
