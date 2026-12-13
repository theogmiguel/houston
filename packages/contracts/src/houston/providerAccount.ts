import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/**
 * The account a provider instance is signed into. Houston derives it from the instance's own
 * local files; `id` is an opaque server-computed digest, never the provider's raw account uuid
 * or the email, so it is safe to compare and to send to clients.
 */
export const ServerProviderAccount = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  email: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(320))),
  plan: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  organization: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type ServerProviderAccount = typeof ServerProviderAccount.Type;

/** What a driver's local reader returns: the account with its id already made opaque. */
export type ProviderAccountIdentity = ServerProviderAccount;

/**
 * The account named in one line: its email, then its plan and organization when the provider
 * records them. Nothing to show is stated, never guessed. `formatEmail` lets a surface redact the
 * email the way it does elsewhere while the plan and organization stay visible.
 */
export function providerAccountLabel(
  account: ServerProviderAccount | undefined,
  options: { readonly formatEmail?: (email: string) => string } = {},
): string {
  if (account === undefined) return "Account unknown";
  const email = account.email?.trim();
  const details = [account.plan?.trim(), account.organization?.trim()].filter(
    (value): value is string => value !== undefined && value.length > 0,
  );
  if (email !== undefined && email.length > 0) {
    const shownEmail = options.formatEmail?.(email) ?? email;
    return details.length === 0 ? shownEmail : `${shownEmail} · ${details.join(" · ")}`;
  }
  return details.length === 0 ? "Account unknown" : details.join(" · ");
}
