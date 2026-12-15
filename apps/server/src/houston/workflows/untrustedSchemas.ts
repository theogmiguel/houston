// The issue, pull request and request types a workflow file is handed, with the prose a stranger
// wrote as `Untrusted`. Encoded, they are the plain shapes the journal and the trackers use.
import { IssueDetail, IssueListEntry, PullRequestListEntry } from "@houston-app/contracts";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { WebhookRequest as PlainWebhookRequest } from "../../workflows/triggers.ts";
import { withoutUntrusted, withUntrusted, type WithUntrusted } from "./untrusted.ts";

/** `inner` as a file sees it: prose fields `Untrusted` once decoded, plain once encoded. */
export const untrustedView = <S extends Schema.Top>(
  what: string,
  inner: S,
): Schema.Codec<WithUntrusted<S["Type"]>, S["Encoded"]> =>
  inner.pipe(
    Schema.decodeTo(
      Schema.Any,
      SchemaTransformation.transform({
        decode: (value: unknown) => withUntrusted(what, value),
        encode: (value: unknown) => withoutUntrusted(value),
      }),
    ),
  ) as unknown as Schema.Codec<WithUntrusted<S["Type"]>, S["Encoded"]>;

/** What an issue trigger gives its run, and what `issues.list` returns rows of. */
export const Issue = untrustedView("issue", IssueListEntry);
export type Issue = typeof Issue.Type;
/** What `issues.read` returns. */
export const IssueDetailView = untrustedView("issue", IssueDetail);
export type IssueDetailView = typeof IssueDetailView.Type;
/** What a pull request trigger gives its run, and what `pullRequests.list` returns rows of. */
export const PullRequest = untrustedView("pull request", PullRequestListEntry);
export type PullRequest = typeof PullRequest.Type;
/** A request to a workflow's hook URL as a file reads it: its body and query are `Untrusted`. */
export const WebhookRequestView = untrustedView("webhook request", PlainWebhookRequest);
export type WebhookRequestView = typeof WebhookRequestView.Type;
