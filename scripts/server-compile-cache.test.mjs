#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { generatePreparedServerCache } from "./lib/server-compile-cache.ts";

NodeTest.test("generation writes every cache entry and the manifest world-readable", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-generate-"));
  try {
    const resources = NodePath.join(root, "resources");
    const dist = NodePath.join(resources, "app/apps/server/dist");
    NodeFS.mkdirSync(dist, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(dist, "binCli-test.mjs"),
      'import "./chunk-a.mjs";\nexport const cli = 1;\n',
    );
    NodeFS.writeFileSync(NodePath.join(dist, "chunk-a.mjs"), "export const a = 2;\n");

    await generatePreparedServerCache(resources);

    const prepared = NodePath.join(resources, "server-compile-cache");
    const manifest = JSON.parse(
      NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
    );
    NodeAssert.ok(
      manifest.entries.some((entry) => entry.module.endsWith("/binCli-test.mjs")),
      "the bundled CLI is cached",
    );
    NodeAssert.ok(manifest.entries.length >= 2, "both modules are cached");
    for (const entry of manifest.entries) {
      NodeAssert.equal(
        NodeFS.statSync(NodePath.join(prepared, entry.file)).mode & 0o777,
        0o644,
        entry.file,
      );
    }
    NodeAssert.equal(NodeFS.statSync(NodePath.join(prepared, "manifest.json")).mode & 0o777, 0o644);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
