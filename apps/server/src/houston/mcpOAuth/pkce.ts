import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";

/**
 * RFC 7636 requires 43 to 128 characters from the unreserved set. 32 random bytes encode to
 * 43 base64url characters, the shortest length the spec allows.
 */
export const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const VERIFIER_BYTES = 32;

export const makeCodeVerifier = Effect.fn("McpOAuthPkce.makeCodeVerifier")(function* (
  random: SecureRandom.SecureRandom["Service"],
) {
  const bytes = yield* random.randomBytes(VERIFIER_BYTES);
  return Base64Url.encode(Uint8Array.from(bytes));
});

export const s256Challenge = Effect.fn("McpOAuthPkce.s256Challenge")(function* (
  digester: Digest.Digest["Service"],
  verifier: string,
) {
  const hashed = yield* digester.digest(Digest.sha256, new TextEncoder().encode(verifier));
  return Base64Url.encode(Uint8Array.from(hashed));
});
