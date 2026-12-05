import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { HttpClientResponse } from "effect/http";

export type BoundedBodyFailure =
  | { readonly _tag: "TooLarge"; readonly limitBytes: number; readonly bytes: number }
  | { readonly _tag: "Unreadable" };

/**
 * Reads at most `limitBytes` of a response body and stops reading once the limit is passed, so
 * a server cannot make Houston buffer an unbounded body before the size check.
 */
export const readBoundedText = Effect.fn("McpOAuth.readBoundedText")(function* (
  response: HttpClientResponse.HttpClientResponse,
  limitBytes: number,
) {
  const tooLarge = (bytes: number): BoundedBodyFailure => ({ _tag: "TooLarge", limitBytes, bytes });
  const declared = Number(response.headers["content-length"]);
  if (declared > limitBytes) return yield* Effect.fail(tooLarge(declared));
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  yield* Stream.runForEachWhile(response.stream, (chunk) => {
    size += chunk.byteLength;
    if (size > limitBytes) return Effect.succeed(false);
    chunks.push(chunk);
    return Effect.succeed(true);
  }).pipe(Effect.mapError((): BoundedBodyFailure => ({ _tag: "Unreadable" })));
  if (size > limitBytes) return yield* Effect.fail(tooLarge(size));
  return new TextDecoder().decode(Buffer.concat(chunks));
});

export const describeBoundedBodyFailure = (failure: BoundedBodyFailure): string =>
  failure._tag === "TooLarge"
    ? `a response of at least ${failure.bytes} bytes, over the ${failure.limitBytes}-byte limit`
    : "an unreadable response";
