import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { readBoundedText } from "./boundedBody.ts";

const LIMIT = 1024;

const responseOf = (body: ReadableStream<Uint8Array> | string, headers?: Record<string, string>) =>
  HttpClientResponse.fromWeb(
    HttpClientRequest.get("https://auth.example.test/token"),
    new Response(body, headers === undefined ? undefined : { headers }),
  );

it.effect("stops reading a body that never ends once it passes the limit", () =>
  Effect.gen(function* () {
    let pulled = 0;
    // An endless body: reading it to the end before checking the size would never finish.
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += 1;
        controller.enqueue(new Uint8Array(256));
      },
    });
    const failure = yield* readBoundedText(responseOf(endless), LIMIT).pipe(Effect.flip);
    expect(failure).toMatchObject({ _tag: "TooLarge", limitBytes: LIMIT });
    expect(pulled).toBeLessThan(16);
  }),
);

it.effect("refuses a declared length over the limit without reading", () =>
  Effect.gen(function* () {
    const failure = yield* readBoundedText(
      responseOf("x", { "content-length": String(LIMIT + 1) }),
      LIMIT,
    ).pipe(Effect.flip);
    expect(failure).toEqual({ _tag: "TooLarge", limitBytes: LIMIT, bytes: LIMIT + 1 });
  }),
);

it.effect("returns a body within the limit", () =>
  Effect.gen(function* () {
    expect(yield* readBoundedText(responseOf('{"access_token":"a"}'), LIMIT)).toBe(
      '{"access_token":"a"}',
    );
  }),
);
