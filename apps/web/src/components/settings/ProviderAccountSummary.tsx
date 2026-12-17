import type { ServerProvider } from "@houston-app/contracts";

import { RedactedSensitiveText } from "./RedactedSensitiveText";

/**
 * What Settings says about the account behind an instance: the email (masked until revealed),
 * then the plan and organization when the provider records them. Nothing here is a raw id.
 */
export function ProviderAccountSummary({ provider }: { readonly provider: ServerProvider }) {
  const account = provider.account;
  const email = provider.auth.email?.trim() ?? account?.email?.trim();
  const details = [account?.plan?.trim(), account?.organization?.trim()]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .join(" · ");
  if (!email && details.length === 0) return null;
  return (
    <>
      {email ? (
        <RedactedSensitiveText
          key={email}
          value={email}
          ariaLabel="Toggle account email visibility"
          revealTooltip="Click to reveal email"
          hideTooltip="Click to hide email"
          className="max-w-full truncate"
        />
      ) : null}
      {details.length > 0 ? <span>{email ? ` · ${details}` : details}</span> : null}
    </>
  );
}
