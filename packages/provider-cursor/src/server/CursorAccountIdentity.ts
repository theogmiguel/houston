import type { ServerProviderAuth } from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";

/**
 * Cursor's account, from the credential a browser sign-in stores. API-key mode has no account
 * to compare, and a stored key with no email leaves the account unknown.
 */
export function readCursorAccountIdentity(input: {
  readonly auth: ServerProviderAuth;
}): ProviderAccountIdentity | undefined {
  if (input.auth.status !== "authenticated" || input.auth.type !== "browser") return undefined;
  const email = input.auth.email?.trim();
  if (!email) return undefined;
  return { id: providerAccountId(`cursor:email:${email.toLowerCase()}`), email };
}
