import { assert, describe, it } from "@effect/vitest";

import { readSyntax, specifierKind } from "./bundleSyntax.ts";

describe("readSyntax", () => {
  it("finds every import form a TypeScript workflow can use, and not what only looks like one", () => {
    const syntax = readSyntax(
      "flow.ts",
      `
      import { a } from "./a.ts";
      import type { Shape } from "./types.ts";
      import b from '../shared/b.ts';
      import "./side-effect.ts";
      export * from "./reexport.ts";
      const c = await import("./lazy.ts");
      import fs from "node:fs";
      const note = 'import("./not-an-import.ts")'; // import("./comment.ts")
      const pattern = /import\\("\\.\\/regex.ts"\\)/;
      export const f = <T,>(value: T): T => value;
      `,
    );
    assert.deepStrictEqual(syntax.problems, []);
    assert.deepStrictEqual(
      [...syntax.specifiers].toSorted(),
      [
        "../shared/b.ts",
        "./a.ts",
        "./lazy.ts",
        "./reexport.ts",
        "./side-effect.ts",
        "node:fs",
      ].toSorted(),
    );
  });

  it("refuses an import() whose specifier is computed or a template literal", () => {
    for (const call of [
      "import(name)",
      'import("./a" + ".ts")',
      "import(`./a.ts`)",
      "import(`./${name}.ts`)",
    ]) {
      const syntax = readSyntax("flow.ts", `const m = await ${call};`);
      assert.lengthOf(syntax.problems, 1, call);
      assert.include(syntax.problems[0]!, "flow.ts line 1");
      assert.include(syntax.problems[0]!, call);
    }
  });

  it("refuses require, createRequire, registerHooks and Module.register, naming the line", () => {
    for (const code of [
      'const fs = require("node:fs");',
      "const r = createRequire(import.meta.url);",
      "registerHooks({ load() {} });",
      'NodeModule.register("./hook.mjs", import.meta.url);',
    ]) {
      const syntax = readSyntax("flow.mjs", `\n${code}`);
      assert.isAbove(syntax.problems.length, 0, code);
      assert.include(syntax.problems.join("\n"), "flow.mjs line 2");
    }
  });

  it("does not take the word require in a string, a template, a comment or a regular expression", () => {
    for (const code of [
      'const brief = "Check whether these changes require a database migration.";',
      "const brief = 'a createRequire call';",
      "const brief = `these changes require ${count} reviews of registerHooks`;",
      "// require human sign-off\nconst a = 1;",
      "/* registerHooks is not called here */ const a = 1;",
      "const found = /require/.test(text);",
      "const nested = `outer ${`inner require`} require`;",
    ]) {
      assert.deepStrictEqual(readSyntax("flow.ts", code).problems, [], code);
    }
  });

  it("still refuses a loader name that is code, next to strings, comments and templates", () => {
    for (const [code, line] of [
      ['const brief = "x"; require("node:fs");', 1],
      ["const a = `${require('node:fs')}`;", 1],
      ["// note\nconst a = `x`;\nrequire('node:fs');", 3],
      ["const a = /'/; require('node:fs'); const b = '';", 1],
      ["if (a) /'/.test(b); require('node:fs'); //'", 1],
      ["const a = 'it\\'s'; registerHooks({});", 1],
      ["/* c */ NodeModule.register('./hook.mjs');", 1],
      ['const r = globalThis["require"]("node:fs");', 1],
      ["const r = m[`createRequire`](import.meta.url);", 1],
      ["const brief = '😀😀😀'; // 😀\nrequire('node:fs');", 2],
      ["const a = 'x'; const n = i++ / 2; require('node:fs'); const b = 1 / 2;", 1],
      ["const é = 2; const n = é / 2; require('node:fs'); const b = 1 / 2; const c = 3;", 1],
    ] as const) {
      const syntax = readSyntax("flow.ts", code);
      assert.isAbove(syntax.problems.length, 0, code);
      assert.include(syntax.problems.join("\n"), `flow.ts line ${line}`, code);
    }
  });

  it("refuses getBuiltinModule, which hands back node:module without importing it", () => {
    for (const code of [
      'process.getBuiltinModule("node:module").registerHooks({ load() {} });',
      'const m = globalThis.process.getBuiltinModule("module");',
      'const m = process["getBuiltinModule"]("node:module");',
      "const { getBuiltinModule } = process;",
      "const { getBuiltinModule: load } = process;",
    ]) {
      const syntax = readSyntax("flow.ts", `\n${code}`);
      assert.include(syntax.problems.join("\n"), "flow.ts line 2", code);
      assert.include(syntax.problems.join("\n"), "getBuiltinModule", code);
    }
  });

  it("refuses an import of node:module itself", () => {
    const syntax = readSyntax("flow.ts", 'import { createRequire as make } from "node:module";');
    assert.include(syntax.problems.join("\n"), 'imports "node:module"');
  });

  it("does not take a property named require or a longer name for the loader", () => {
    const syntax = readSyntax(
      "flow.ts",
      "const a = { require: 1 }; a.require; const requirement = 2;",
    );
    assert.deepStrictEqual(syntax.problems, []);
  });

  it("reports TypeScript Node cannot strip instead of guessing at its imports", () => {
    const syntax = readSyntax("flow.ts", "enum Color { Red }\nimport './x.ts';");
    assert.include(syntax.problems.join("\n"), "flow.ts is not TypeScript Node can run");
  });

  it("lists the runtime modes agent steps ask for, and says when one is computed", () => {
    const literal = readSyntax(
      "flow.ts",
      `ctx.agent({ runtimeMode: "full-access" }); ctx.agent({ runtimeMode: 'auto' });`,
    );
    assert.deepStrictEqual(literal.runtimeModes, ["auto", "full-access"]);
    assert.isFalse(literal.runtimeModeComputed);
    const computed = readSyntax("flow.ts", "ctx.agent({ runtimeMode: pick() });");
    assert.deepStrictEqual(computed.runtimeModes, []);
    assert.isTrue(computed.runtimeModeComputed);
  });
});

describe("syntax errors", () => {
  it("are reported with their line for TypeScript and for JavaScript files alike", () => {
    for (const [file, source, kind, line] of [
      ["flow.ts", "const a = 1;\nconst b = (;\n", "TypeScript", 2],
      ["flow.mts", "const = ;\n", "TypeScript", 1],
      ["flow.js", "const a = 1;\nlet x = ;\nimport './x.js';\n", "JavaScript", 2],
      ["flow.mjs", "Houston.workflow('x', {}, () => {\n", "JavaScript", 1],
    ] as const) {
      const syntax = readSyntax(file, source);
      assert.include(syntax.problems.join("\n"), `${file} is not ${kind} Node can run`, file);
      assert.equal(syntax.line, line, file);
      // A file that does not parse names no imports to approve.
      assert.deepStrictEqual(syntax.specifiers, [], file);
    }
  });

  it("do not stop a JavaScript file that parses", () => {
    const syntax = readSyntax("helper.js", "export const a = 1;\nimport './b.js';\n");
    assert.deepStrictEqual(syntax.problems, []);
    assert.deepStrictEqual(syntax.specifiers, ["./b.js"]);
  });
});

describe("specifierKind", () => {
  it("tells a path in the bundle from a built-in, an absolute path or URL, and a package", () => {
    assert.equal(specifierKind("./a.ts"), "relative");
    assert.equal(specifierKind("../a.ts"), "relative");
    assert.equal(specifierKind("node:fs"), "builtin");
    assert.equal(specifierKind("fs"), "builtin");
    assert.equal(specifierKind("/etc/x.js"), "absolute");
    assert.equal(specifierKind("file:///x.js"), "absolute");
    assert.equal(specifierKind("data:text/javascript,1"), "absolute");
    assert.equal(specifierKind("C:\\x.js"), "absolute");
    assert.equal(specifierKind("c:/x.js"), "absolute");
    // A backslash path is no relative specifier in ESM: it is refused as a package, never resolved.
    assert.equal(specifierKind(".\\x.js"), "package");
    assert.equal(specifierKind("\\\\server\\share\\x.js"), "package");
    assert.equal(specifierKind("left-pad"), "package");
    assert.equal(specifierKind("@scope/pkg"), "package");
  });
});
