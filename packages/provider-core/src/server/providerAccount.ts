// @effect-diagnostics nodeBuiltinImport:off -- A stable, synchronous digest keeps account ids opaque without a runtime service.
import * as NodeCrypto from "node:crypto";

import type { ServerProvider } from "@houston-app/contracts";
import type { ProviderAccountIdentity } from "@houston-app/contracts/houston/providerAccount";

/**
 * Opaque, stable id for a provider-scoped account key (`<driver>:<key>`). Only the digest reaches
 * a snapshot or a client, so a raw account uuid or email never leaves the server.
 */
export function providerAccountId(key: string): string {
  return NodeCrypto.createHash("sha256").update(key).digest("hex");
}

/** Stamps a probed snapshot with the account behind it; an unread account leaves it untouched. */
export function withProviderAccount(
  snapshot: ServerProvider,
  identity: ProviderAccountIdentity | undefined,
): ServerProvider {
  return identity === undefined ? snapshot : { ...snapshot, account: identity };
}
