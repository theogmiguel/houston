import { describe, expect, it } from "vite-plus/test";

import { desktopViteClient, frontendFingerprint, frontendProof } from "./devProxy.ts";

describe("frontendProof", () => {
  it("binds the challenge, instance, URL, status, type and digest", () => {
    const base = ["challenge", "instance", "/a.js", 200, "text/javascript", "digest"] as const;
    const proof = (...fields: typeof base) => new TextDecoder().decode(frontendProof(...fields));
    const reference = proof(...base);
    for (let index = 0; index < base.length; index++) {
      const changed = [...base] as unknown as [...typeof base];
      changed[index] = (typeof base[index] === "number" ? 404 : "other") as never;
      expect(proof(...changed), `field ${index}`).not.toBe(reference);
    }
    expect(reference).toContain("houston-frontend-v1");
  });
});

describe("frontendFingerprint", () => {
  it("groups the first 24 hex digits in fours", () => {
    expect(frontendFingerprint("0123456789abcdef0123456789abcdef")).toBe(
      "0123 4567 89ab cdef 0123 4567",
    );
  });
});

describe("desktopViteClient", () => {
  it("points HMR at the served origin instead of the dev machine's loopback address", () => {
    const code = 'new URL(import.meta.url); const directSocketHost = "127.0.0.1:5733/";';
    const patched = desktopViteClient(code, new URL("http://192.168.1.2:5733/@vite/client"));
    expect(patched).toContain('"http://192.168.1.2:5733/@vite/client"');
    expect(patched).toContain("const directSocketHost = socketHost;");
    expect(patched).not.toContain("127.0.0.1");
  });
});
