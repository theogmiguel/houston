// @effect-diagnostics nodeBuiltinImport:off -- The test plays the development server's signing side with Node's own crypto.
import * as NodeCrypto from "node:crypto";

import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_KEY_TYPE,
  DESKTOP_FRONTEND_PROOF,
  frontendProof,
} from "@houston-app/shared/devProxy";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const { netFetchMock } = vi.hoisted(() => ({ netFetchMock: vi.fn() }));
vi.mock("electron", () => ({ net: { fetch: netFetchMock } }));

import { openDevFrontend } from "./FrontendServer.ts";

const SERVER = "http://127.0.0.1:5801";

/** A development server that signs its handshake and then holds the connection open. */
function answerAsServer() {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync(DESKTOP_FRONTEND_KEY_TYPE);
  const encodedKey = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const signals: AbortSignal[] = [];
  netFetchMock.mockReset();
  netFetchMock.mockImplementation((_url: string, init: RequestInit) => {
    signals.push(init.signal as AbortSignal);
    const challenge = new Headers(init.headers).get(DESKTOP_FRONTEND_HEADER)!;
    const instance = "instance-1";
    const proof = NodeCrypto.sign(null, frontendProof(challenge, instance), privateKey);
    return Promise.resolve(
      new Response(new ReadableStream({ start: () => {} }), {
        headers: {
          [DESKTOP_FRONTEND_HEADER]: instance,
          [DESKTOP_FRONTEND_KEY]: encodedKey,
          [DESKTOP_FRONTEND_PROOF]: proof.toString("base64url"),
        },
      }),
    );
  });
  return { encodedKey, signals };
}

// Chromium allows six connections to one host. The handshake response never ends on its own, so
// an attempt that is not aborted keeps its connection until the server stops, and a window
// that retries against a different checkout starves every later request to that address.
describe("openDevFrontend connection handling", () => {
  it.effect("aborts the handshake request when the server's key is not the pinned one", () =>
    Effect.gen(function* () {
      const server = answerAsServer();
      const opened = yield* openDevFrontend({ server: SERVER, publicKey: "not-this-key" });
      assert.isUndefined(opened);
      assert.strictEqual(server.signals.length, 1);
      assert.isTrue(server.signals[0]!.aborted, "the refused handshake's request was aborted");
    }),
  );

  it.effect("aborts the handshake request when the choice is dropped", () =>
    Effect.gen(function* () {
      const server = answerAsServer();
      const opened = yield* openDevFrontend({ server: SERVER });
      assert.isDefined(opened);
      assert.strictEqual(opened!.selection.publicKey, server.encodedKey);
      assert.isFalse(server.signals[0]!.aborted, "a live handshake stays open");
      yield* opened!.cancel;
      assert.isTrue(server.signals[0]!.aborted, "cancel releases the connection");
    }),
  );
});
