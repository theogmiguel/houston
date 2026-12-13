// @effect-diagnostics nodeBuiltinImport:off -- Act as the Vite plugin with a real ML-DSA key.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_PROOF,
  DESKTOP_FRONTEND_WATCH_PATH,
  frontendProof,
} from "@houston-app/shared/devProxy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { beforeEach, vi } from "vite-plus/test";

const { handleMock, netFetchMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  netFetchMock: vi.fn(),
}));

vi.mock("electron", () => ({
  net: { fetch: netFetchMock },
  protocol: {
    handle: handleMock,
    unhandle: vi.fn(),
    registerSchemesAsPrivileged: vi.fn(),
  },
}));

import * as DesktopCustomFrontend from "../houston/customFrontend/DesktopCustomFrontend.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronDialog from "./ElectronDialog.ts";
import * as ElectronProtocol from "./ElectronProtocol.ts";

const layerProtocol = ElectronProtocol.layer.pipe(Layer.provide(NodeServices.layer));

const frontendLayer = (settings = DesktopAppSettings.layerTest()) =>
  DesktopCustomFrontend.layer.pipe(
    Layer.provideMerge(settings),
    Layer.provideMerge(
      Layer.mock(DesktopWindow.DesktopWindow, { runMainContentsCommand: () => Effect.void }),
    ),
    Layer.provideMerge(
      Layer.mock(DesktopClientSettings.DesktopClientSettings, {
        get: Effect.succeedNone,
      }),
    ),
    Layer.provideMerge(
      Layer.mock(ElectronDialog.ElectronDialog, {
        showMessageBox: () => Effect.succeed({ response: 0, checkboxChecked: false }),
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.merge(layerProtocol),
  );

type Handler = (request: Request) => Promise<Response>;

const captureHandler = () => {
  let handler: Handler | undefined;
  handleMock.mockImplementation((_scheme: string, next: Handler) => {
    handler = next;
  });
  return () => handler!;
};

const register = (input: {
  readonly directory: string;
  readonly frontend: DesktopCustomFrontend.DesktopCustomFrontend["Service"];
}) =>
  Effect.gen(function* () {
    const protocol = yield* ElectronProtocol.ElectronProtocol;
    yield* protocol.registerDesktopProtocol({
      scheme: "houston",
      assetDirectory: input.directory,
      custom: input.frontend.current,
      unavailablePage: input.frontend.unavailablePage,
    });
  });

const documentRequest = (path: string) =>
  new Request(`houston://app${path}`, {
    headers: { accept: "text/html", "sec-fetch-dest": "document" },
  });

describe("ElectronProtocol custom frontend", () => {
  beforeEach(() => {
    handleMock.mockReset();
    netFetchMock.mockReset();
  });

  it.effect("serves a verified signed response and refuses anything else", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(`${directory}/index.html`, "bundled");
      const handler = captureHandler();
      const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
      yield* register({ directory, frontend });

      const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ml-dsa-44");
      const pin = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
      const instance = "vite";
      // An open stream: the desktop treats a closed watch connection as a restarted server.
      const watch = new TransformStream<Uint8Array, Uint8Array>();
      const bodies: Record<string, string> = {
        "/main.js": "export const ok = true;",
        "/tampered.js": "export const ok = true;",
        "/foreign.js": "export const ok = true;",
        "/unsigned.js": "export const ok = true;",
      };
      netFetchMock.mockImplementation((url: string, init: RequestInit) => {
        const challenge = new Headers(init.headers).get(DESKTOP_FRONTEND_HEADER)!;
        const path = new URL(url).pathname;
        const headers = new Headers({ [DESKTOP_FRONTEND_HEADER]: instance });
        const sign = (proof: Uint8Array) =>
          NodeCrypto.sign(null, proof, privateKey).toString("base64url");
        if (path === DESKTOP_FRONTEND_WATCH_PATH) {
          headers.set(DESKTOP_FRONTEND_KEY, pin);
          headers.set(DESKTOP_FRONTEND_PROOF, sign(frontendProof(challenge, instance)));
          return Promise.resolve(new Response(watch.readable, { headers }));
        }
        const signedBody = bodies[path] ?? "";
        const digest = NodeCrypto.createHash("sha256").update(signedBody).digest("hex");
        const proof = sign(
          frontendProof(challenge, instance, path, 200, "text/plain;charset=UTF-8", digest),
        );
        if (path !== "/unsigned.js") headers.set(DESKTOP_FRONTEND_PROOF, proof);
        if (path === "/foreign.js") headers.set(DESKTOP_FRONTEND_HEADER, "another-instance");
        return Promise.resolve(
          new Response(path === "/tampered.js" ? "export const ok = false;" : signedBody, {
            headers,
          }),
        );
      });

      assert.strictEqual(
        yield* frontend.choose({ server: "http://127.0.0.1:5733" }, () => Effect.succeed(true)),
        undefined,
      );
      assert.isDefined(frontend.current());
      const request = (path: string, init?: RequestInit) =>
        Effect.promise(() => handler()(new Request(`houston://app${path}`, init)));

      const served = yield* request("/main.js");
      assert.strictEqual(served.status, 200);
      assert.strictEqual(yield* Effect.promise(() => served.text()), "export const ok = true;");
      assert.include(served.headers.get("content-security-policy") ?? "", "default-src 'self'");
      const options = netFetchMock.mock.calls.at(-1)?.[1] as RequestInit;
      assert.strictEqual(options.redirect, "error");
      assert.strictEqual(options.credentials, "omit");

      assert.strictEqual((yield* request("/tampered.js")).status, 503);
      assert.strictEqual((yield* request("/foreign.js")).status, 503);
      assert.strictEqual((yield* request("/unsigned.js")).status, 503);

      const calls = netFetchMock.mock.calls.length;
      assert.strictEqual((yield* request("/main.js", { method: "POST", body: "x" })).status, 404);
      assert.strictEqual((yield* request("/api/health")).status, 404);
      assert.strictEqual((yield* request(DESKTOP_FRONTEND_WATCH_PATH)).status, 404);
      assert.strictEqual(netFetchMock.mock.calls.length, calls);
    }).pipe(Effect.provide(frontendLayer())),
  );

  it.effect("never serves a file a symlink in the build folder points outside of", () =>
    Effect.gen(function* () {
      // Creating symlinks needs elevated rights on Windows.
      if ((yield* Path.Path).sep === "\\") return;
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const outside = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const custom = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.writeFileString(`${directory}/index.html`, "bundled");
      yield* fs.writeFileString(`${custom}/index.html`, "custom");
      yield* fs.writeFileString(`${outside}/secret.txt`, "secret");
      yield* fs.symlink(`${outside}/secret.txt`, `${custom}/leak.txt`);
      yield* fs.symlink(outside, `${custom}/linked`);
      const handler = captureHandler();
      const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
      yield* register({ directory, frontend });
      assert.strictEqual(
        yield* frontend.choose({ directory: custom }, () => Effect.succeed(true)),
        undefined,
      );

      const get = (path: string) => Effect.promise(() => handler()(documentRequestFor(path)));
      const documentRequestFor = (path: string) =>
        new Request(`houston://app${path}`, { headers: { "sec-fetch-dest": "empty" } });
      assert.strictEqual((yield* get("/leak.txt")).status, 404);
      assert.strictEqual((yield* get("/linked/secret.txt")).status, 404);
    }).pipe(Effect.provide(frontendLayer())),
  );

  it.effect("falls back to index.html by Sec-Fetch-Dest, using Accept only when it is absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(`${directory}/index.html`, "bundled");
      const handler = captureHandler();
      const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
      yield* register({ directory, frontend });
      const get = (path: string, headers: Record<string, string>) =>
        Effect.promise(() => handler()(new Request(`houston://app${path}`, { headers })));

      const navigation = yield* get("/page.html", { "sec-fetch-dest": "document", accept: "*/*" });
      assert.strictEqual(yield* Effect.promise(() => navigation.text()), "bundled");
      const script = yield* get("/missing.js", {
        "sec-fetch-dest": "script",
        accept: "text/html,*/*",
      });
      assert.strictEqual(script.status, 404);
      const bare = yield* get("/page.html", { accept: "text/html" });
      assert.strictEqual(yield* Effect.promise(() => bare.text()), "bundled");
    }).pipe(Effect.provide(frontendLayer())),
  );

  it.effect("recovers during a missing build even if clearing the saved preference fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const custom = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.writeFileString(`${directory}/index.html`, "bundled");
      yield* fs.writeFileString(`${custom}/index.html`, "custom");
      const settings = Layer.mock(DesktopAppSettings.DesktopAppSettings, {
        get: Effect.succeed({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          customFrontend: { directory: custom },
        }),
        setCustomFrontend: () =>
          Effect.fail(
            new DesktopAppSettings.DesktopSettingsWriteError({
              operation: "replace-settings-file",
              path: directory,
              cause: new Error("read-only"),
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
        yield* frontend.start;
        const handler = captureHandler();
        yield* register({ directory, frontend });
        const document = () =>
          Effect.promise(() => handler()(documentRequest("/")).then((response) => response.text()));
        assert.strictEqual(yield* document(), "custom");
        yield* fs.remove(`${custom}/index.html`);
        assert.include(yield* document(), "Use bundled frontend");
        const missing = yield* Effect.promise(() =>
          handler()(new Request("houston://app/missing.js")),
        );
        assert.strictEqual(missing.status, 404);
        yield* frontend.restore;
        assert.strictEqual(yield* document(), "bundled");
      }).pipe(Effect.provide(frontendLayer(settings)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps serving the bundled assets when no custom frontend is selected", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(directory, "index.html"), "bundled");
      const handler = captureHandler();
      yield* register({ directory, frontend: yield* DesktopCustomFrontend.DesktopCustomFrontend });
      const response = yield* Effect.promise(() => handler()(documentRequest("/")));
      assert.strictEqual(yield* Effect.promise(() => response.text()), "bundled");
      assert.include(response.headers.get("content-security-policy") ?? "", "default-src 'self'");
    }).pipe(Effect.provide(frontendLayer())),
  );
});
