// What a workflow hook keeps of a request. A run's journal stores the request it started from,
// so anything kept here sits in the local database for as long as the run does.

/**
 * The largest body a workflow hook keeps. Event payloads are a few KiB to tens of KiB; 256 KiB
 * leaves room for a large push event and bounds what one request can put in the journal.
 */
export const WORKFLOW_HOOK_MAX_BODY_BYTES = 256 * 1024;

/** The longest query string a workflow hook keeps: a hook URL plus its query is a few hundred bytes, and 8 KiB is where most HTTP servers refuse a request line. */
export const WORKFLOW_HOOK_MAX_QUERY_BYTES = 8 * 1024;

/**
 * The only headers a hook keeps. They name the event and its delivery, never who sent it:
 * `authorization`, `cookie`, signature headers and any other header that may carry a credential
 * are dropped before the request is stored.
 */
const STORED_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "user-agent",
  "x-github-event",
  "x-github-delivery",
  "x-gitlab-event",
  "x-gitlab-event-uuid",
  "x-gitea-event",
  "x-gitea-delivery",
  "linear-event",
  "linear-delivery",
  "webhook-id",
  "webhook-timestamp",
  "idempotency-key",
  "x-request-id",
]);

/** Header names a workflow hook keeps, for documentation and tests. */
export const storedHeaderNames: ReadonlyArray<string> = [...STORED_HEADERS];

/** The request's headers reduced to the ones a hook keeps, names lower case. */
export const storedHeaders = (
  headers: Readonly<Record<string, string>>,
): Record<string, string> => {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (STORED_HEADERS.has(lower)) kept[lower] = value;
  }
  return kept;
};
