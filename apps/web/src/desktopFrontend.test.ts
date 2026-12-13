// @effect-diagnostics nodeBuiltinImport:off -- Run real Vite middleware with an isolated checkout and signing key.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DESKTOP_FRONTEND_HEADER,
  DESKTOP_FRONTEND_KEY,
  DESKTOP_FRONTEND_PROOF,
  DESKTOP_FRONTEND_WATCH_PATH,
  desktopViteClient,
  frontendProof,
} from "@houston-app/shared/devProxy";
import { createServer } from "vite-plus";
import { expect, it } from "vite-plus/test";

import {
  assertKeyDirectoryOutsideInstalledApp,
  defaultKeyDirectory,
  desktopFrontendPlugin,
} from "../vite/desktopFrontend";

it.each([
  { bundledDev: false, clientPath: "/@vite/client" },
  { bundledDev: true, clientPath: "/bundledDevClient.mjs" },
])(
  "signs $clientPath and streamed assets for the same desktop connection",
  async ({ bundledDev, clientPath }) => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "houston-frontend-"),
    );
    const root = NodePath.join(temp.path, "web");
    await NodeFSP.mkdir(NodePath.join(root, "public"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(root, "index.html"),
      '<script type="module">export default 1</script>',
    );
    const asset = NodeCrypto.randomBytes(128 * 1024);
    await NodeFSP.writeFile(NodePath.join(root, "public/asset.bin"), asset);
    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [desktopFrontendPlugin(NodePath.join(temp.path, "keys"))],
      experimental: { bundledDev },
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null },
    });
    let connection: Response | undefined;
    try {
      await server.listen();
      const origin = server.resolvedUrls!.local[0]!;
      const request = async (path: string) => {
        const challenge = NodeCrypto.randomBytes(16).toString("hex");
        const response = await fetch(new URL(path, origin), {
          headers: { [DESKTOP_FRONTEND_HEADER]: challenge },
        });
        return { response, challenge };
      };
      const watch = await request(DESKTOP_FRONTEND_WATCH_PATH);
      connection = watch.response;
      const instance = connection.headers.get(DESKTOP_FRONTEND_HEADER)!;
      const key = NodeCrypto.createPublicKey({
        format: "der",
        type: "spki",
        key: Buffer.from(connection.headers.get(DESKTOP_FRONTEND_KEY)!, "base64url"),
      });
      expect(key.asymmetricKeyType).toBe("ml-dsa-44");
      const verify = (response: Response, proof: Uint8Array) => {
        expect(response.status).toBe(200);
        expect(response.headers.get(DESKTOP_FRONTEND_HEADER)).toBe(instance);
        const signature = Buffer.from(response.headers.get(DESKTOP_FRONTEND_PROOF)!, "base64url");
        expect(NodeCrypto.verify(null, proof, key, signature)).toBe(true);
      };
      verify(connection, frontendProof(watch.challenge, instance));
      const load = async (path: string) => {
        const { response, challenge } = await request(path);
        const body = Buffer.from(await response.arrayBuffer());
        const type = response.headers.get("content-type") ?? "";
        const digest = NodeCrypto.createHash("sha256").update(body).digest("hex");
        verify(response, frontendProof(challenge, instance, path, response.status, type, digest));
        return body;
      };
      expect((await load("/asset.bin?v=1")).equals(asset)).toBe(true);
      const client = await load(clientPath);
      const target = new URL(clientPath, "https://dev.example.ts.net");
      const rewritten = desktopViteClient(client.toString(), target);
      expect(rewritten).toContain(`new URL("${target.href}")`);
      expect(rewritten).toContain("const directSocketHost = socketHost;");
    } finally {
      await connection?.body?.cancel();
      await server.close();
    }
  },
);

it("keeps the signing key outside the served tree and issues a new key to a new checkout", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "houston-frontend-keys-"),
  );
  const keys = NodePath.join(temp.path, "keys");
  const publicKeyOf = async (name: string) => {
    const root = NodePath.join(temp.path, name);
    await NodeFSP.mkdir(root, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, "index.html"), "<div></div>");
    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [desktopFrontendPlugin(keys)],
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null },
    });
    let connection: Response | undefined;
    try {
      await server.listen();
      connection = await fetch(
        new URL(DESKTOP_FRONTEND_WATCH_PATH, server.resolvedUrls!.local[0]!),
        {
          headers: { [DESKTOP_FRONTEND_HEADER]: NodeCrypto.randomBytes(16).toString("hex") },
        },
      );
      expect(await NodeFSP.readdir(root)).toEqual(["index.html"]);
      return connection.headers.get(DESKTOP_FRONTEND_KEY);
    } finally {
      await connection?.body?.cancel();
      await server.close();
    }
  };
  const first = await publicKeyOf("first");
  expect(await publicKeyOf("first")).toBe(first);
  expect(await publicKeyOf("second")).not.toBe(first);
  const files = await NodeFSP.readdir(keys);
  expect(files).toHaveLength(2);
  for (const file of files) {
    const mode = (await NodeFSP.stat(NodePath.join(keys, file))).mode & 0o777;
    if (NodePath.sep === "/") expect(mode).toBe(0o600);
  }
});

it("keeps signing keys under ~/.houston-dev/frontend-keys and refuses ~/.houston", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "houston-frontend-home-"),
  );
  const home = temp.path;
  expect(defaultKeyDirectory(home)).toBe(NodePath.join(home, ".houston-dev", "frontend-keys"));
  expect(() =>
    assertKeyDirectoryOutsideInstalledApp(defaultKeyDirectory(home), home),
  ).not.toThrow();
  // A sibling that merely shares the prefix is not the installed app's directory.
  expect(() =>
    assertKeyDirectoryOutsideInstalledApp(NodePath.join(home, ".houston-dev"), home),
  ).not.toThrow();

  for (const inside of [
    NodePath.join(home, ".houston"),
    NodePath.join(home, ".houston", "v2"),
    NodePath.join(home, ".houston", "v2", "frontend-keys"),
    NodePath.join(home, ".houston", "..", ".houston", "keys"),
  ]) {
    expect(() => desktopFrontendPlugin(inside, home), inside).toThrow(/installed app/);
    // Nothing was created while refusing.
    await expect(NodeFSP.access(inside)).rejects.toThrow();
  }
});
