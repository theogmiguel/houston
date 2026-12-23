// @effect-diagnostics nodeBuiltinImport:off -- joins fixture paths for both separator styles on any host.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  cacheKey,
  enablePreparedServerCache,
  resolvePreparedServerCacheLayout,
  seedPreparedCache,
  skipsStartupFlush,
} from "../../../scripts/lib/server-compile-cache.ts";

describe("resolvePreparedServerCacheLayout", () => {
  it("matches the unpacked Linux layout under resources/app", () => {
    assert.deepEqual(
      resolvePreparedServerCacheLayout("/opt/Houston/resources/app/apps/server/dist/bin.mjs"),
      { kind: "unpacked", resources: "/opt/Houston/resources" },
    );
  });

  it("matches an AppImage mount with the same unpacked shape", () => {
    assert.deepEqual(
      resolvePreparedServerCacheLayout(
        "/tmp/.mountHousto1a2b3c/usr/lib/houston/resources/app/apps/server/dist/bin.mjs",
      ),
      { kind: "unpacked", resources: "/tmp/.mountHousto1a2b3c/usr/lib/houston/resources" },
    );
  });

  it("matches the unpacked macOS layout", () => {
    assert.deepEqual(
      resolvePreparedServerCacheLayout(
        "/Applications/Houston.app/Contents/Resources/app/apps/server/dist/bin.mjs",
      ),
      { kind: "unpacked", resources: "/Applications/Houston.app/Contents/Resources" },
    );
  });

  it("matches Windows server.asar and app.asar unchanged", () => {
    assert.deepEqual(
      resolvePreparedServerCacheLayout(
        String.raw`C:\Program Files\Houston\resources\server.asar\apps\server\dist\bin.mjs`,
      ),
      { kind: "asar", resources: String.raw`C:\Program Files\Houston\resources` },
    );
    assert.deepEqual(
      resolvePreparedServerCacheLayout(
        String.raw`C:\Houston\resources\app.asar\apps\server\dist\bin.mjs`,
      ),
      { kind: "asar", resources: String.raw`C:\Houston\resources` },
    );
    assert.deepEqual(
      resolvePreparedServerCacheLayout("C:/Houston/resources/server.asar/apps/server/dist/bin.mjs"),
      { kind: "asar", resources: "C:/Houston/resources" },
    );
  });

  it("matches an unpacked layout with Windows separators", () => {
    assert.deepEqual(
      resolvePreparedServerCacheLayout(
        String.raw`D:\Houston\resources\app\apps\server\dist\bin.mjs`,
      ),
      { kind: "unpacked", resources: String.raw`D:\Houston\resources` },
    );
  });

  it("does not match dev layouts or non-server entries", () => {
    assert.equal(
      resolvePreparedServerCacheLayout("/home/augusto/projects/houston/apps/server/dist/bin.mjs"),
      null,
    );
    assert.equal(
      resolvePreparedServerCacheLayout(
        "/home/augusto/.houston/v2/worktrees/houston-perf/houston-x/apps/server/dist/bin.mjs",
      ),
      null,
    );
    assert.equal(
      resolvePreparedServerCacheLayout(
        "/opt/Houston/resources/app/apps/desktop/dist-electron/main.cjs",
      ),
      null,
    );
    assert.equal(resolvePreparedServerCacheLayout("bin.mjs"), null);
    assert.equal(resolvePreparedServerCacheLayout(""), null);
  });
});

describe("seedPreparedCache manifest modules", () => {
  const seedFixture = (moduleName: string, runtime: string) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-seed-cache-"));
    const prepared = NodePath.join(root, "resources", "server-compile-cache");
    const active = NodePath.join(root, "active");
    NodeFS.mkdirSync(prepared, { recursive: true });
    NodeFS.mkdirSync(active, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(prepared, "abcdef12"), "cache-bytes");
    NodeFS.writeFileSync(
      NodePath.join(prepared, "manifest.json"),
      JSON.stringify({
        format: 1,
        runtime: "test-runtime",
        entries: [{ module: moduleName, file: "abcdef12" }],
      }),
    );
    const seeded = seedPreparedCache(prepared, active, runtime);
    const destination = NodePath.join(
      active,
      cacheKey(active, NodePath.join(NodePath.dirname(prepared), moduleName)),
    );
    return { root, seeded, destinationExists: NodeFS.existsSync(destination) };
  };

  it("seeds the unpacked Linux module prefix", () => {
    const { root, seeded, destinationExists } = seedFixture(
      "app/apps/server/dist/binCli-test.mjs",
      "test-runtime",
    );
    try {
      assert.isTrue(seeded);
      assert.isTrue(destinationExists);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("seeds Windows asar module prefixes unchanged", () => {
    for (const moduleName of [
      "server.asar/apps/server/dist/binCli-test.mjs",
      "app.asar/apps/server/dist/binCli-test.mjs",
    ]) {
      const { root, seeded, destinationExists } = seedFixture(moduleName, "test-runtime");
      try {
        assert.isTrue(seeded);
        assert.isTrue(destinationExists);
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("rejects a runtime mismatch and unknown module prefixes", () => {
    const mismatch = seedFixture("app/apps/server/dist/binCli-test.mjs", "other-runtime");
    try {
      assert.isFalse(mismatch.seeded);
    } finally {
      NodeFS.rmSync(mismatch.root, { recursive: true, force: true });
    }
    const unknown = seedFixture("elsewhere/binCli-test.mjs", "test-runtime");
    try {
      assert.isFalse(unknown.seeded);
    } finally {
      NodeFS.rmSync(unknown.root, { recursive: true, force: true });
    }
  });
});

describe("skipsStartupFlush", () => {
  it("keeps the flush on Windows, which force-kills the server on quit", () => {
    assert.isFalse(skipsStartupFlush(true, "win32"));
    assert.isTrue(skipsStartupFlush(true, "linux"));
    assert.isTrue(skipsStartupFlush(true, "darwin"));
    assert.isFalse(skipsStartupFlush(false, "linux"));
  });
});

describe("enablePreparedServerCache", () => {
  it("falls back exactly as today when an unpacked layout ships no cache", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-no-cache-"));
    try {
      const resources = NodePath.join(root, "resources");
      const entry = NodePath.join(resources, "app/apps/server/dist/bin.mjs");
      NodeFS.mkdirSync(NodePath.dirname(entry), { recursive: true });
      NodeFS.writeFileSync(entry, "");
      const cacheRoot = NodePath.join(root, "cache");
      assert.isFalse(enablePreparedServerCache(entry, cacheRoot));
      // No server directory, so no links: the caller keeps its plain cache.
      assert.isFalse(NodeFS.existsSync(NodePath.join(cacheRoot, "server")));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
