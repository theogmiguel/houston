/** Vite's proxy and the server's dev 404 handler must share prefixes to avoid index.html responses or redirect loops. */
export const DEV_PROXIED_PATH_PREFIXES = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"] as const;

/** Preserve origins for OAuth metadata validation and /ws cookie-session Origin/Host checks. */
export const DEV_PROXIED_ORIGIN_PRESERVING_PREFIXES: ReadonlySet<string> = new Set([
  "/oauth",
  "/.well-known",
  "/mcp",
  "/ws",
]);

export const DESKTOP_FRONTEND_HEADER = "x-houston-desktop-frontend";
export const DESKTOP_FRONTEND_KEY = "x-houston-frontend-key";
export const DESKTOP_FRONTEND_PROOF = "x-houston-frontend-proof";
export const DESKTOP_FRONTEND_WATCH_PATH = "/@houston/desktop-frontend";
// Desktop treats a silent watch connection as gone after three missed heartbeats.
export const DESKTOP_FRONTEND_HEARTBEAT_MS = 15_000;
// Signed responses are buffered whole on both sides, so cap them.
export const DESKTOP_FRONTEND_MAX_BYTES = 64 * 1024 * 1024;
export const DESKTOP_FRONTEND_KEY_TYPE = "ml-dsa-44";

export function isDevProxiedPath(pathname: string): boolean {
  return DEV_PROXIED_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

const FINGERPRINT_GROUP = /.{4}(?=.)/g;
const DIRECT_SOCKET_HOST = /const directSocketHost = .*?;/;

/** Takes the hex SHA-256 of the encoded public key; ML-DSA keys are too long to compare by eye. */
export function frontendFingerprint(publicKeyDigest: string) {
  return publicKeyDigest.slice(0, 24).replace(FINGERPRINT_GROUP, "$& ");
}

// Vite derives HMR from import.meta.url (houston://app on desktop) and otherwise
// falls back to the dev machine's loopback address, which may be a different host.
export function desktopViteClient(code: string, target: URL) {
  return code
    .replaceAll("import.meta.url", JSON.stringify(target.origin + target.pathname))
    .replace(DIRECT_SOCKET_HOST, "const directSocketHost = socketHost;");
}

export function frontendProof(
  challenge: string,
  instance: string,
  url?: string,
  status?: number,
  type?: string,
  digest?: string,
) {
  return new TextEncoder().encode(
    JSON.stringify(["houston-frontend-v1", challenge, instance, url, status, type, digest]),
  );
}
