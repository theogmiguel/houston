import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { describeNonAsciiScript, findNonAsciiScripts } from "./check-bundle-ascii.mjs";

function withDist(files, run) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bundle-ascii-"));
  try {
    for (const [name, source] of Object.entries(files)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(directory, name)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(directory, name), source);
    }
    run(directory);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

NodeTest.test("accepts escaped characters and ignores source maps", () => {
  const files = {
    "main.cjs": 'const a="\\u2019";',
    "main.cjs.map": "\u2019",
  };
  withDist(files, (directory) => {
    NodeAssert.deepEqual(findNonAsciiScripts(directory), []);
  });
});

NodeTest.test("names the file, position and character of each offending script", () => {
  const files = { "assets/a.js": "x\n// \u00e9", "b.cjs": "\u{1F916}", "c.mjs": "ok" };
  withDist(files, (directory) => {
    NodeAssert.deepEqual(findNonAsciiScripts(directory).map(describeNonAsciiScript), [
      `${NodePath.join("assets", "a.js")}:2:4 holds U+00E9, expected at most U+007F`,
      "b.cjs:1:1 holds U+1F916, expected at most U+007F",
    ]);
  });
});

NodeTest.test("refuses a directory without scripts", () => {
  withDist({ "index.html": "" }, (directory) => {
    NodeAssert.throws(() => findNonAsciiScripts(directory), /found 0 \.js/);
  });
});
