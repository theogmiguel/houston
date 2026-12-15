import { assert, it } from "@effect/vitest";

import { absoluteSpecifiers, relativeSpecifiers } from "./approvals.ts";

it("every relative import form a workflow file can use is found, and packages are not", () => {
  const source = `
    import { a } from "./a.ts";
    import b from '../shared/b.ts';
    import "./side-effect.ts";
    export * from "./reexport.ts";
    const c = await import("./lazy.ts");
    const d = require("./cjs.js");
    import { Effect } from "effect";
    import fs from "node:fs";
  `;
  assert.deepStrictEqual(relativeSpecifiers(source), [
    "./a.ts",
    "../shared/b.ts",
    "./side-effect.ts",
    "./reexport.ts",
    "./lazy.ts",
    "./cjs.js",
  ]);
});

it("an absolute import is named by the path it reads, not by how the string escapes it", () => {
  const source = [
    'import "C:\\\\Users\\\\me\\\\outside.ts";',
    "import other from 'D:\\\\work\\\\other.ts';",
    'import { x } from "/home/me/outside.ts";',
  ].join("\n");
  assert.deepStrictEqual(absoluteSpecifiers(source), [
    "C:\\Users\\me\\outside.ts",
    "D:\\work\\other.ts",
    "/home/me/outside.ts",
  ]);
});
