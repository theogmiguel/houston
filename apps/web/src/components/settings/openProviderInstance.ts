import { useLocation } from "@tanstack/react-router";

const TRAILING_SLASHES = /\/+$/;

/** The provider instance whose page is open, read from the Providers route's search. */
export function useOpenProviderInstanceId(): string | undefined {
  return useLocation({
    select: (location) => {
      if ((location.pathname.replace(TRAILING_SLASHES, "") || "/") !== "/settings/providers") {
        return undefined;
      }
      const instanceId = (location.search as { readonly instanceId?: unknown }).instanceId;
      return typeof instanceId === "string" && instanceId.length > 0 ? instanceId : undefined;
    },
  });
}
