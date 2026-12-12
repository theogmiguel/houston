import type { ServerProviderAuth } from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";
import { providerAccountId } from "@houston-app/provider-core/server/providerAccount";

/**
 * Kiro's account, reusing the email its status probe's `whoami` already reports. An API-key
 * account has no account behind it to compare.
 */
export function readKiroAccountIdentity(input: {
  readonly auth: ServerProviderAuth;
}): ProviderAccountIdentity | undefined {
  if (input.auth.status !== "authenticated" || input.auth.type === "api_key") return undefined;
  const email = input.auth.email?.trim();
  if (!email) return undefined;
  return { id: providerAccountId(`kiro:email:${email.toLowerCase()}`), email };
}
