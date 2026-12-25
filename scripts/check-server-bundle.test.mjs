import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { describeNonAsciiChunk, findNonAsciiChunks } from "./check-server-bundle.mjs";
import { keepLicenceComments } from "./lib/keep-licence-comments.ts";

function withDist(files, run) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "server-bundle-"));
  try {
    for (const [name, source] of Object.entries(files)) {
      NodeFS.writeFileSync(NodePath.join(directory, name), source);
    }
    run(directory);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

NodeTest.test("accepts escaped characters and ignores files that are not chunks", () => {
  withDist({ "bin.mjs": 'const a="\\u2019";', "bin.mjs.map": "\u2019" }, (directory) => {
    NodeAssert.deepEqual(findNonAsciiChunks(directory), []);
  });
});

NodeTest.test("names the file, position and character of each offending chunk", () => {
  withDist({ "a.mjs": "x\n// \u00e9", "b.mjs": "\u{1F916}", "c.mjs": "ok" }, (directory) => {
    NodeAssert.deepEqual(findNonAsciiChunks(directory).map(describeNonAsciiChunk), [
      "a.mjs:2:4 holds U+00E9, expected at most U+007F",
      "b.mjs:1:1 holds U+1F916, expected at most U+007F",
    ]);
  });
});

NodeTest.test("refuses a directory without chunks", () => {
  withDist({}, (directory) => {
    NodeAssert.throws(() => findNonAsciiChunks(directory), /found 0 \.mjs files/);
  });
});

NodeTest.test("licence notices in doc comments are marked as legal comments", () => {
  const { transform } = keepLicenceComments();
  const notice = "/**\n * Vendored.\n *\n * Copyright (c) 2022 Someone\n */\nexport {};";
  NodeAssert.deepEqual(transform(notice), { code: notice.replace("/**", "/*!"), map: null });
  NodeAssert.equal(transform("/**\n * Plain docs.\n */\n// Copyright (c)"), null);
  NodeAssert.equal(transform('const glob = "src/**";\n/*\n * Copyright (c)\n */'), null);
});
