// @effect-diagnostics nodeBuiltinImport:off - The win32 and posix path modules are tested directly, which Effect's Path does not expose.
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Approvals from "./approvals.ts";
import { sourceOf } from "./bundleLoader.ts";
import { createWorkflowTables } from "./migration.ts";

const memorySecretStore = Layer.sync(ServerSecretStore.ServerSecretStore, () => {
  const stored = new Map<string, Uint8Array>();
  return ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) => Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(9);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
});

const flow = `Houston.workflow("flow", { version: 1, payload: Schema.Struct({}), returns: Schema.String }, () => Effect.succeed("one"));\n`;

const setup = Effect.fn("setup")(function* (platform?: NodeJS.Platform) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-approvals-" });
  const directory = path.join(home, "workflows");
  yield* fileSystem.makeDirectory(directory);
  const write = (name: string, source: string) =>
    fileSystem.writeFileString(path.join(directory, name), source);
  yield* write("flow.ts", flow);
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
  yield* Effect.provide(createWorkflowTables, database);
  const built = Layer.build(
    Approvals.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          database,
          NodePlatformCrypto.layer,
          NodeServices.layer,
          memorySecretStore,
          Layer.succeed(ServerConfig.ServerConfig, {
            workflowBundlesDir: path.join(home, "bundles"),
          } as ServerConfig.ServerConfig["Service"]),
        ),
      ),
    ),
  );
  // The platform decides how file names are keyed; a test sets it, as the host would.
  const context = yield* platform === undefined
    ? built
    : Effect.provideService(built, HostProcess.Platform, platform);
  return {
    approvals: Context.get(context, Approvals.WorkflowApprovals),
    directory,
    home,
    write,
    fileSystem,
    path,
    sql: <A>(effect: Effect.Effect<A, SqlError.SqlError, SqlClient.SqlClient>) =>
      Effect.provide(effect, database),
  };
});

const hashOf = (
  approvals: Approvals.WorkflowApprovals["Service"],
  directory: string,
  name: string,
) => Effect.map(approvals.inspect(directory, name), (found) => found.hash!);

it.effect(
  "asking for an approval approves nothing, and a person's confirmation with its code does",
  () =>
    Effect.gen(function* () {
      const { approvals, directory } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      const { request } = yield* approvals.request(directory, "flow.ts", hash);
      assert.match(request.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      assert.equal(request.hash, hash);
      const asked = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(asked.state, "pending");
      assert.isNull(asked.entry);
      assert.equal(asked.pendingRequest?.code, request.code);

      yield* approvals.approve(
        directory,
        "flow.ts",
        hash,
        request.code.toLowerCase().replace("-", " "),
      );
      const approved = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(approved.state, "approved");
      assert.isNull(approved.pendingRequest);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("approving without a pending request, with the wrong code or twice is refused", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const none = yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, "ABCD-EFGH"));
    assert.include(none.message, "No approval of flow.ts is waiting for confirmation");
    assert.include(none.message, `houston workflow approve flow.ts --hash ${hash}`);

    const { request } = yield* approvals.request(directory, "flow.ts", hash);
    const wrong = yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, "ZZZZ-ZZZZ"));
    assert.include(wrong.message, '"ZZZZ-ZZZZ"');
    assert.include(wrong.message, "XXXX-XXXX");
    assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "pending");

    yield* approvals.approve(directory, "flow.ts", hash, request.code);
    const twice = yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, request.code));
    assert.include(twice.message, "No approval of flow.ts is waiting for confirmation");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request is withdrawn after too many wrong codes, and expires on its own", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash);
    for (let attempt = 0; attempt < Approvals.MAX_CONFIRM_ATTEMPTS; attempt++) {
      yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, "ZZZZ-ZZZZ"));
    }
    const withdrawn = yield* Effect.flip(
      approvals.approve(directory, "flow.ts", hash, request.code),
    );
    assert.include(withdrawn.message, `${Approvals.MAX_CONFIRM_ATTEMPTS} wrong codes`);

    const second = yield* approvals.request(directory, "flow.ts", hash);
    yield* TestClock.adjust(`${Approvals.APPROVAL_REQUEST_TTL_MINUTES + 1} minutes`);
    const late = yield* Effect.flip(
      approvals.approve(directory, "flow.ts", hash, second.request.code),
    );
    assert.include(late.message, `expired after ${Approvals.APPROVAL_REQUEST_TTL_MINUTES} minutes`);
    assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file that changed after the request is not approved by its confirmation", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash);
    yield* write("flow.ts", flow.replace('"one"', '"two"'));
    const refused = yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, request.code));
    assert.include(refused.message, "not the");
    assert.include(refused.message, hash);
    assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "pending");
    const stale = yield* Effect.flip(approvals.request(directory, "flow.ts", hash));
    assert.include(stale.message, "that was reviewed");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("requests are capped, and the cap names itself and what was asked for", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    for (let index = 0; index < Approvals.MAX_PENDING_APPROVALS; index++) {
      yield* write(`f${index}.ts`, `export default [];\n// ${index}\n`);
      const hash = yield* hashOf(approvals, directory, `f${index}.ts`);
      yield* approvals.request(directory, `f${index}.ts`, hash);
    }
    yield* write("extra.ts", "export default [];\n");
    const refused = yield* Effect.flip(
      approvals.request(directory, "extra.ts", yield* hashOf(approvals, directory, "extra.ts")),
    );
    assert.include(refused.message, `${Approvals.MAX_PENDING_APPROVALS}`);
    assert.include(refused.message, "extra.ts");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("requests that expired no longer count against the cap, whatever file they named", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    for (let index = 0; index < Approvals.MAX_PENDING_APPROVALS; index++) {
      yield* write(`f${index}.ts`, `export default [];\n// ${index}\n`);
      const hash = yield* hashOf(approvals, directory, `f${index}.ts`);
      yield* approvals.request(directory, `f${index}.ts`, hash);
    }
    yield* TestClock.adjust(`${Approvals.APPROVAL_REQUEST_TTL_MINUTES + 1} minutes`);
    yield* write("extra.ts", "export default [];\n");
    const hash = yield* hashOf(approvals, directory, "extra.ts");
    const asked = yield* approvals.request(directory, "extra.ts", hash);
    assert.equal(asked.request.name, "extra.ts");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("what the approved bundle runs from is memory: no copy is written beside the state", () =>
  Effect.gen(function* () {
    const { approvals, directory, home, fileSystem, path } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash);
    yield* approvals.approve(directory, "flow.ts", hash, request.code);
    const approved = yield* approvals.inspect(directory, "flow.ts");
    assert.isString(approved.entry);
    assert.isFalse(yield* fileSystem.exists(path.join(home, "bundles")));
    assert.isFalse(yield* fileSystem.exists(approved.entry!));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a look at an approved file that changed nothing registers and verifies nothing again",
  () =>
    Effect.gen(function* () {
      const { approvals, directory, home, fileSystem, path, sql } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      const { request } = yield* approvals.request(directory, "flow.ts", hash);
      yield* approvals.approve(directory, "flow.ts", hash, request.code);
      const first = yield* approvals.inspect(directory, "flow.ts");
      let stripped = 0;
      const strip = (source: string) => {
        stripped++;
        return source;
      };
      assert.isDefined(sourceOf(first.entry!, strip));
      assert.equal(stripped, 1);
      // The sweep looks every 15 seconds: the registry keeps what the first look built, so the
      // module it already prepared is not thrown away and prepared again each time.
      for (let look = 0; look < 3; look++) {
        const again = yield* approvals.inspect(directory, "flow.ts");
        assert.equal(again.entry, first.entry);
        assert.equal(again.state, "approved");
      }
      assert.isDefined(sourceOf(first.entry!, strip));
      assert.equal(stripped, 1);
      // Nothing is written beside the state by any of it.
      assert.isFalse(yield* fileSystem.exists(path.join(home, "bundles")));

      // A row altered in the database after it was verified is verified afresh, and refused.
      yield* sql(
        Effect.flatMap(
          SqlClient.SqlClient,
          (client) =>
            client`UPDATE houston_workflow_approvals SET bundle_json = replace(bundle_json, 'one', 'two')`,
        ),
      );
      const altered = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(altered.state, "pending");
      assert.isNull(altered.entry);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a row whose nonce or signature was changed is not an approval", () =>
  Effect.gen(function* () {
    const { approvals, directory, sql } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash);
    yield* approvals.approve(directory, "flow.ts", hash, request.code);
    assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
    const original = (yield* sql(
      Effect.flatMap(
        SqlClient.SqlClient,
        (client) =>
          client<{ bundle_mac: string }>`SELECT bundle_mac FROM houston_workflow_approvals`,
      ),
    ))[0]!.bundle_mac;
    const [nonce, signature] = original.split(".") as [string, string];
    for (const forged of [`AAAA.${signature}`, `${nonce}.AAAA`, signature, `${nonce}.`]) {
      yield* sql(
        Effect.flatMap(
          SqlClient.SqlClient,
          (client) => client`UPDATE houston_workflow_approvals SET bundle_mac = ${forged}`,
        ),
      );
      const found = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(found.state, "pending", forged);
      assert.isNull(found.entry);
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a symbolic link in the bundle is refused, whether the file or its folder is the link",
  () =>
    Effect.gen(function* () {
      const { approvals, directory, home, write, fileSystem, path } = yield* setup();
      const outside = path.join(home, "outside");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.writeFileString(
        path.join(outside, "secret.ts"),
        "export const secret = 1;\n",
      );
      yield* fileSystem.symlink(path.join(outside, "secret.ts"), path.join(directory, "linked.ts"));
      yield* fileSystem.symlink(outside, path.join(directory, "linkdir"));
      yield* write("viafile.ts", 'import "./linked.ts";\nexport default [];\n');
      yield* write("viadir.ts", 'import "./linkdir/secret.ts";\nexport default [];\n');

      const asEntry = yield* approvals.inspect(directory, "linked.ts");
      assert.isNull(asEntry.hash);
      assert.include(asEntry.problem ?? "", "symbolic link");
      assert.include(asEntry.problem ?? "", "linked.ts");
      for (const name of ["viafile.ts", "viadir.ts"]) {
        const found = yield* approvals.inspect(directory, name);
        assert.isNull(found.hash, name);
        assert.include(found.problem ?? "", "symbolic link", name);
        const refused = yield* Effect.flip(approvals.request(directory, name, "0".repeat(64)));
        assert.include(refused.message, "symbolic link", name);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a workflows folder that is itself a link to a folder is read as the folder it is", () =>
  Effect.gen(function* () {
    const { approvals, directory, home, fileSystem, path } = yield* setup();
    const alias = path.join(home, "alias");
    yield* fileSystem.symlink(directory, alias);
    const found = yield* approvals.inspect(alias, "flow.ts");
    assert.isNotNull(found.hash);
    assert.isNull(found.problem);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file that loads code the approval cannot see is refused, naming the line", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["dynamic.ts", "const name = 'x';\nawait import(name);\n", "computed or template-literal"],
      ["template.ts", "await import(`./x.ts`);\n", "computed or template-literal"],
      ["require.ts", "const fs = require('node:fs');\n", "line 1 uses `require`"],
      ["make.ts", "import { createRequire } from 'node:module';\n", 'imports "node:module"'],
      ["hooks.ts", "\nregisterHooks({});\n", "line 2 uses `registerHooks`"],
      ["package.ts", "import left from 'left-pad';\n", 'imports "left-pad", a package'],
    ];
    for (const [name, source, expected] of cases) {
      yield* write(name, source);
      const found = yield* approvals.inspect(directory, name);
      assert.isNull(found.hash, name);
      assert.include(found.problem ?? "", expected, name);
      assert.include(found.problem ?? "", name, name);
    }
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("the review shows hidden characters written out and says which it found", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const hidden = `${flow}// \u001b[2K\u001b[1A\nconst note = "approved"; \rglobalThis.x = 1; // \u202eevil\n`;
    yield* write("flow.ts", hidden);
    const detail = yield* approvals.detail(directory, "flow.ts");
    const shown = detail.current[0]!;
    assert.notMatch(shown.source, /[\u001b\r‮]/);
    assert.include(shown.source, "\\u{001B}[2K");
    assert.deepStrictEqual(shown.flags, [
      "carriage returns",
      "ANSI escape sequences",
      "bidirectional text controls",
    ]);
    assert.isTrue(detail.warnings.some((warning) => warning.includes("flow.ts holds")));
    // The hash is of the text as written, so what was reviewed is what is approved.
    const found = yield* approvals.inspect(directory, "flow.ts");
    const { request, warnings } = yield* approvals.request(directory, "flow.ts", found.hash!);
    assert.equal(request.hash, found.hash);
    assert.isAbove(warnings.length, 0);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("the runtime modes agent steps ask for are listed for the approval", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    yield* write(
      "flow.ts",
      `${flow}Houston.workflow("b", { version: 1, payload: Schema.Struct({}) }, () => ctx.agent({ runtimeMode: "full-access" }));\n`,
    );
    const detail = yield* approvals.detail(directory, "flow.ts");
    assert.deepStrictEqual(detail.approval.runtimeModes, ["full-access"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("the permissions a workflow declares are listed for the approval", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    yield* write(
      "flow.ts",
      `${flow}Houston.workflow("b", { version: 1, payload: Schema.Struct({}), permissions: { threads: "send" } }, () => ctx.agent({}));\n`,
    );
    const detail = yield* approvals.detail(directory, "flow.ts");
    assert.deepStrictEqual(detail.approval.permissions, ["threads:send"]);
    const found = yield* approvals.inspect(directory, "flow.ts");
    const { permissions } = yield* approvals.request(directory, "flow.ts", found.hash!);
    assert.deepStrictEqual(permissions, ["threads:send"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("the workflows a file may start are listed with its permissions", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    yield* write(
      "flow.ts",
      `${flow}const child = Houston.workflow("child", { version: 1, payload: Schema.Struct({}) }, () => ctx.agent({}));\n` +
        `Houston.workflow("b", { version: 1, payload: Schema.Struct({}) }, () => Houston.invoke("c", child, {}));\n`,
    );
    const detail = yield* approvals.detail(directory, "flow.ts");
    assert.deepStrictEqual(detail.approval.permissions, ["starts:child"]);
    yield* write(
      "flow.ts",
      `${flow}Houston.workflow("b", { version: 1, payload: Schema.Struct({}) }, () => Houston.invoke("c", pick(), {}));\n`,
    );
    const computed = yield* approvals.detail(directory, "flow.ts");
    assert.deepStrictEqual(computed.approval.permissions, ["starts:computed"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a file's line endings do not change what was approved, and a lone carriage return does",
  () =>
    Effect.gen(function* () {
      const { approvals, directory, write } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      const { request } = yield* approvals.request(directory, "flow.ts", hash);
      yield* approvals.approve(directory, "flow.ts", hash, request.code);
      assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");

      // Checked out with Windows line endings: the same code, the same hash, still approved.
      const lines = `// one\n// two\n${flow}`;
      yield* write("flow.ts", lines);
      const unix = yield* hashOf(approvals, directory, "flow.ts");
      yield* write("flow.ts", lines.replaceAll("\n", "\r\n"));
      const windows = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(windows.hash, unix);
      // The approval was of the one-line file, so the comments make it "changed" either way...
      assert.equal(windows.state, "changed");
      // ...and approving the Windows copy approves the Unix one too.
      const asked = yield* approvals.request(directory, "flow.ts", unix);
      yield* approvals.approve(directory, "flow.ts", unix, asked.request.code);
      yield* write("flow.ts", lines);
      assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
      yield* write("flow.ts", lines.replaceAll("\n", "\r\n"));
      assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");

      // A carriage return that is not part of a line ending is code a reader could miss.
      yield* write("flow.ts", lines.replace("// one\n", "// one\r// extra\n"));
      const lone = yield* approvals.inspect(directory, "flow.ts");
      assert.notEqual(lone.hash, unix);
      assert.equal(lone.state, "changed");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("on Windows the hash and the approval do not depend on the casing a caller used", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup("win32");
    yield* write("Release.ts", flow);
    // A file system that tells the two names apart gets a hard link in place of a case-insensitive
    // one; on Windows both names already open the one file.
    if (!NodeFS.existsSync(NodePath.join(directory, "release.ts"))) {
      NodeFS.linkSync(
        NodePath.join(directory, "Release.ts"),
        NodePath.join(directory, "release.ts"),
      );
    }
    const lower = yield* hashOf(approvals, directory, "release.ts");
    const exact = yield* hashOf(approvals, directory, "Release.ts");
    assert.equal(lower, exact);

    const { request } = yield* approvals.request(directory, "release.ts", lower);
    yield* approvals.approve(directory, "release.ts", lower, request.code);
    const listed = yield* approvals.inspect(directory, "Release.ts");
    assert.equal(listed.state, "approved");
    assert.equal(listed.approvedHash, listed.hash);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "on Windows a file is approved under its name in any case, elsewhere under its exact name",
  () =>
    Effect.gen(function* () {
      for (const [platform, same] of [
        ["win32", true],
        ["linux", false],
      ] as const) {
        const { approvals, directory } = yield* setup(platform);
        const hash = yield* hashOf(approvals, directory, "flow.ts");
        const { request } = yield* approvals.request(directory, "flow.ts", hash);
        // A request asked for as flow.ts is withdrawn by revoking Flow.TS on Windows only.
        assert.equal(yield* approvals.revoke("Flow.TS"), same, platform);
        assert.equal(
          (yield* approvals.inspect(directory, "flow.ts")).pendingRequest === null,
          same,
          platform,
        );
        if (same) continue;
        yield* approvals.approve(directory, "flow.ts", hash, request.code);
        assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
        assert.isFalse(yield* approvals.revoke("Flow.TS"));
        assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
      }
      // The approval of a file the folder lists as Release.ts is found by release.ts on Windows.
      const win = yield* setup("win32");
      const hash = yield* hashOf(win.approvals, win.directory, "flow.ts");
      const asked = yield* win.approvals.request(win.directory, "flow.ts", hash);
      yield* win.approvals.approve(win.directory, "flow.ts", hash, asked.request.code);
      assert.isTrue(yield* win.approvals.revoke("FLOW.ts"));
      assert.equal((yield* win.approvals.inspect(win.directory, "flow.ts")).state, "pending");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it("confinement to the folder holds by Windows rules and by Unix ones", () => {
  const win = NodePath.win32;
  const inside = (root: string, file: string, pathModule = win) =>
    Approvals.isInsideFolder(pathModule, root, file);
  const root = "C:\\Work\\Flows";
  assert.isTrue(inside(root, "C:\\Work\\Flows\\a.ts"));
  assert.isTrue(inside(root, "C:\\Work\\Flows\\shared\\b.ts"));
  // Drive letters and folder names are not case sensitive.
  assert.isTrue(inside(root, "c:\\work\\flows\\a.ts"));
  // A name that starts with two dots is a file, not a way out.
  assert.isTrue(inside(root, "C:\\Work\\Flows\\..notes.ts"));
  assert.isFalse(inside(root, "C:\\Work\\Flows"));
  assert.isFalse(inside(root, "C:\\Work\\Flows\\..\\evil.ts"));
  assert.isFalse(inside(root, "C:\\Work\\FlowsEvil\\a.ts"));
  assert.isFalse(inside(root, "D:\\Work\\Flows\\a.ts"));
  assert.isFalse(inside(root, "\\\\server\\share\\a.ts"));
  assert.isFalse(inside(root, "C:\\Work"));

  const posix = NodePath.posix;
  assert.isTrue(inside("/work/flows", "/work/flows/a.ts", posix));
  assert.isTrue(inside("/work/flows", "/work/flows/..notes.ts", posix));
  assert.isFalse(inside("/work/flows", "/work/flows/../evil.ts", posix));
  assert.isFalse(inside("/work/flows", "/work/flowsevil/a.ts", posix));
  // Case is part of a Unix name.
  assert.isFalse(inside("/work/flows", "/WORK/flows/a.ts", posix));

  // What realPath returns for a place may spell it in another case on Windows, and only there.
  assert.isTrue(
    Approvals.sameResolvedPath("C:\\Work\\Flows\\a.ts", "c:\\work\\flows\\a.ts", "win32"),
  );
  assert.isFalse(Approvals.sameResolvedPath("/Work/a.ts", "/work/a.ts", "linux"));
  assert.isFalse(Approvals.sameResolvedPath("C:\\Work\\Flows\\a.ts", "C:\\Other\\a.ts", "win32"));
});

it.effect(
  "a file with a syntax error cannot be asked for, and says which line before any approval",
  () =>
    Effect.gen(function* () {
      const { approvals, directory, write } = yield* setup();
      for (const [name, source, line] of [
        ["broken.ts", "const a = 1;\nconst b = (;\n", 2],
        ["broken.mjs", "const a = 1;\nlet x = ;\n", 2],
      ] as const) {
        yield* write(name, source);
        const found = yield* approvals.inspect(directory, name);
        assert.isNull(found.hash);
        assert.equal(found.state, "pending");
        assert.include(found.problem ?? "", `${name} is not`);
        assert.equal(found.problemLine, line);
        // The hash of what was read is not known, and no hash can ask for it.
        const refused = yield* Effect.flip(approvals.request(directory, name, "0".repeat(64)));
        assert.include(refused.message, `${name} is not`);
        assert.isNull((yield* approvals.inspect(directory, name)).pendingRequest);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a request to start a workflow the file does not define is refused, naming the ones it does",
  () =>
    Effect.gen(function* () {
      const { approvals, directory } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      const refused = yield* Effect.flip(
        approvals.request(directory, "flow.ts", hash, {
          requestedBy: "thread-1",
          thenStart: { workflow: "other", idempotencyKey: "k1" },
        }),
      );
      assert.include(refused.message, 'does not define a workflow named "other"');
      assert.include(refused.message, "it defines: flow");
      assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a person's confirmation with the request's code spends it, and only once", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash, {
      requestedBy: "thread-1",
      thenStart: { workflow: "flow", input: { a: 1 }, idempotencyKey: "k1" },
    });
    const asked = yield* approvals.inspect(directory, "flow.ts");
    assert.equal(asked.pendingRequest?.requestedBy, "thread-1");
    assert.deepStrictEqual(asked.pendingRequest?.thenStart, { workflow: "flow", input: { a: 1 } });

    const spent = yield* approvals.approve(directory, "flow.ts", hash, request.code);
    assert.deepStrictEqual(spent, {
      requestedBy: "thread-1",
      thenStart: { workflow: "flow", input: { a: 1 }, idempotencyKey: "k1" },
    });
    const after = yield* approvals.inspect(directory, "flow.ts");
    assert.equal(after.state, "approved");
    assert.isNull(after.pendingRequest);
    // An approval with no request behind it spends none.
    assert.isNull(yield* approvals.approve(directory, "flow.ts", hash, undefined));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a confirmation without a code drops a request unstarted, and its thread hears so", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const heard: Array<Approvals.EndedRequest> = [];
    yield* Stream.runForEach(approvals.ended, (ended) =>
      Effect.sync(() => void heard.push(ended)),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    yield* approvals.request(directory, "flow.ts", hash, {
      requestedBy: "thread-1",
      thenStart: { workflow: "flow", input: { a: 1 }, idempotencyKey: "k1" },
    });
    // The person never read this request, so what it asks to start is not started.
    assert.isNull(yield* approvals.approve(directory, "flow.ts", hash, undefined));
    assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
    assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);
    yield* Effect.yieldNow;
    assert.deepStrictEqual(heard, [
      { name: "flow.ts", requestedBy: "thread-1", outcome: "approved_in_settings" },
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a click on the request a person read approves nothing once the requester replaced it",
  () =>
    Effect.gen(function* () {
      const { approvals, directory } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      const first = yield* approvals.request(directory, "flow.ts", hash, {
        requestedBy: "thread-1",
        thenStart: { workflow: "flow", input: { a: "X" }, idempotencyKey: "k1" },
      });
      // Between the card being drawn and the click, the agent asks again with another input.
      const second = yield* approvals.request(directory, "flow.ts", hash, {
        requestedBy: "thread-1",
        thenStart: { workflow: "flow", input: { a: "Y" }, idempotencyKey: "k2" },
      });
      const refused = yield* Effect.flip(
        approvals.approve(directory, "flow.ts", hash, first.request.code),
      );
      assert.include(refused.message, "replaced by a newer one");
      assert.include(refused.message, "flow.ts");
      const still = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(still.state, "pending");
      assert.equal(still.pendingRequest?.code, second.request.code);
      assert.deepStrictEqual(still.pendingRequest?.thenStart?.input, { a: "Y" });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request waiting from one thread is not replaced by another asker", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const held = yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    const taken = yield* Effect.flip(
      approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-2" }),
    );
    assert.include(taken.message, "thread thread-1");
    assert.include(taken.message, "thread thread-2");
    const fromTerminal = yield* Effect.flip(approvals.request(directory, "flow.ts", hash));
    assert.include(fromTerminal.message, "thread thread-1");
    assert.equal(
      (yield* approvals.inspect(directory, "flow.ts")).pendingRequest?.code,
      held.request.code,
    );
    // Once it is decided the file is free for anyone to ask for.
    yield* approvals.deny("flow.ts");
    yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-2" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a thread may hold only so many requests, and the cap says what it is", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    for (let index = 0; index < Approvals.MAX_PENDING_PER_THREAD; index++) {
      yield* write(`t${index}.ts`, `export default [];\n// ${index}\n`);
      yield* approvals.request(
        directory,
        `t${index}.ts`,
        yield* hashOf(approvals, directory, `t${index}.ts`),
        {
          requestedBy: "thread-1",
        },
      );
    }
    yield* write("more.ts", "export default [];\n");
    const moreHash = yield* hashOf(approvals, directory, "more.ts");
    const refused = yield* Effect.flip(
      approvals.request(directory, "more.ts", moreHash, { requestedBy: "thread-1" }),
    );
    assert.include(refused.message, "thread-1");
    assert.include(refused.message, `already has ${Approvals.MAX_PENDING_PER_THREAD}`);
    assert.include(
      refused.message,
      `the most one thread may (${Approvals.MAX_PENDING_PER_THREAD})`,
    );
    assert.include(refused.message, "more.ts");
    // Another thread is not held to it, and the same thread may re-ask a file it already holds.
    yield* approvals.request(directory, "more.ts", moreHash, { requestedBy: "thread-2" });
    yield* approvals.deny("more.ts");
    yield* approvals.request(directory, "t0.ts", yield* hashOf(approvals, directory, "t0.ts"), {
      requestedBy: "thread-1",
    });
    // Once they expire the thread may ask again.
    yield* TestClock.adjust(`${Approvals.APPROVAL_REQUEST_TTL_MINUTES + 1} minutes`);
    yield* approvals.request(directory, "more.ts", moreHash, { requestedBy: "thread-1" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a thread that asks again and again is stopped, and the limit says what it is", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    for (let index = 0; index < Approvals.MAX_REQUESTS_PER_THREAD; index++) {
      yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    }
    const refused = yield* Effect.flip(
      approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" }),
    );
    assert.include(refused.message, `${Approvals.MAX_REQUESTS_PER_THREAD} approvals`);
    assert.include(refused.message, `last ${Approvals.REQUEST_RATE_WINDOW_MINUTES} minutes`);
    assert.include(refused.message, "flow.ts");
    // The window moves on.
    yield* TestClock.adjust(`${Approvals.REQUEST_RATE_WINDOW_MINUTES + 1} minutes`);
    yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request that expires, is denied or is withdrawn tells the thread that asked", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const heard: Array<Approvals.EndedRequest> = [];
    yield* Stream.runForEach(approvals.ended, (ended) =>
      Effect.sync(() => void heard.push(ended)),
    ).pipe(Effect.forkScoped);
    const changes: Array<void> = [];
    yield* Stream.runForEach(approvals.changes, (event) =>
      Effect.sync(() => void changes.push(event)),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    yield* write("other.ts", "export default [];\n");
    const otherHash = yield* hashOf(approvals, directory, "other.ts");

    yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    yield* approvals.request(directory, "other.ts", otherHash, { requestedBy: "thread-2" });
    yield* approvals.deny("other.ts");
    // Nobody looks at the list; the server's clock ends the request and announces it.
    const before = changes.length;
    yield* TestClock.adjust(`${Approvals.APPROVAL_REQUEST_TTL_MINUTES} minutes`);
    yield* Effect.yieldNow;
    assert.isAbove(changes.length, before);
    assert.deepStrictEqual(heard, [
      { name: "other.ts", requestedBy: "thread-2", outcome: "denied" },
      { name: "flow.ts", requestedBy: "thread-1", outcome: "expired" },
    ]);
    assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);

    // Asked again, it is told once however it is found expired.
    yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    yield* TestClock.adjust(`${Approvals.APPROVAL_REQUEST_TTL_MINUTES + 1} minutes`);
    yield* approvals.inspect(directory, "flow.ts");
    yield* Effect.yieldNow;
    assert.equal(heard.filter((ended) => ended.outcome === "expired").length, 2);
    // A request from a terminal has no thread to tell, and nothing is lost by saying so.
    assert.isTrue(heard.every((ended) => ended.requestedBy !== null));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("confirming in the app still refuses a file that is not the bundle that was read", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    yield* write("flow.ts", flow.replace('"one"', '"two"'));
    const refused = yield* Effect.flip(approvals.approve(directory, "flow.ts", hash, undefined));
    assert.include(refused.message, hash);
    assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "pending");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request for a bundle the file has left is kept as stale, and a denial drops one", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    assert.isFalse((yield* approvals.inspect(directory, "flow.ts")).pendingRequest?.stale);
    yield* write("flow.ts", flow.replace('"one"', '"two"'));
    const stale = (yield* approvals.inspect(directory, "flow.ts")).pendingRequest;
    assert.isTrue(stale?.stale);
    assert.equal(stale?.hash, hash);
    // A stale request cannot be confirmed, whichever hash the person offers.
    const now = yield* hashOf(approvals, directory, "flow.ts");
    const refused = yield* Effect.flip(approvals.approve(directory, "flow.ts", now, stale?.code));
    assert.include(refused.message, "changed since it was asked for");
    yield* write("flow.ts", flow);
    assert.isFalse((yield* approvals.inspect(directory, "flow.ts")).pendingRequest?.stale);
    assert.isTrue(yield* approvals.deny("flow.ts"));
    assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);
    assert.isFalse(yield* approvals.deny("flow.ts"));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request keeps no more of the input to start with than it is allowed", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const refused = yield* Effect.flip(
      approvals.request(directory, "flow.ts", hash, {
        thenStart: {
          workflow: "flow",
          input: "x".repeat(Approvals.MAX_START_INPUT_BYTES + 1),
          idempotencyKey: "k",
        },
      }),
    );
    assert.include(refused.message, `${Approvals.MAX_START_INPUT_BYTES}`);
    assert.include(refused.message, "flow");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a revoked file reads as revoked until it is approved again, and a removed one does not",
  () =>
    Effect.gen(function* () {
      const { approvals, directory } = yield* setup();
      const hash = yield* hashOf(approvals, directory, "flow.ts");
      yield* approvals.approve(directory, "flow.ts", hash, undefined);
      assert.isTrue(yield* approvals.revoke("flow.ts", { record: true }));
      const revoked = yield* approvals.inspect(directory, "flow.ts");
      assert.equal(revoked.state, "revoked");
      assert.isNull(revoked.entry);
      yield* approvals.approve(directory, "flow.ts", hash, undefined);
      assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "approved");
      // Taking the file away without a record is not a revocation: made again, it is new.
      yield* approvals.revoke("flow.ts");
      assert.equal((yield* approvals.inspect(directory, "flow.ts")).state, "pending");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a file switched off keeps its approval, and switching it on is all it takes", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    yield* approvals.approve(directory, "flow.ts", hash, undefined);
    yield* approvals.setEnabled("flow.ts", false);
    const off = yield* approvals.inspect(directory, "flow.ts");
    assert.isFalse(off.enabled);
    assert.equal(off.state, "approved");
    assert.equal(off.approvedHash, hash);
    yield* approvals.setEnabled("flow.ts", true);
    assert.isTrue((yield* approvals.inspect(directory, "flow.ts")).enabled);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("what a file does off this machine is read from its text for the approval", () =>
  Effect.gen(function* () {
    const { approvals, directory, write } = yield* setup();
    assert.deepStrictEqual((yield* approvals.detail(directory, "flow.ts")).approval.offMachine, []);
    yield* write(
      "flow.ts",
      `${flow}Houston.workflow("b", { version: 1, payload: Schema.Struct({}), triggers: [Houston.webhook("push")], permissions: { mergeQueue: "enqueue" } }, () => Houston.issues.comment(issue, "hi"));\n`,
    );
    const detail = yield* approvals.detail(directory, "flow.ts");
    assert.deepStrictEqual(detail.approval.offMachine, ["github:write", "mergeQueue", "webhook"]);
    const found = yield* approvals.inspect(directory, "flow.ts");
    const requested = yield* approvals.request(directory, "flow.ts", found.hash!);
    assert.deepStrictEqual(requested.offMachine, ["github:write", "mergeQueue", "webhook"]);
    // A spelling the reading cannot follow is said so, never skipped.
    yield* write("flow.ts", `${flow}Houston["issues"].comment(issue, "hi");\n`);
    assert.include((yield* approvals.detail(directory, "flow.ts")).approval.offMachine, "computed");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "network and process use the file spells out is listed, as `network` and `processes`",
  () =>
    Effect.gen(function* () {
      const { approvals, directory, write } = yield* setup();
      const offMachineOf = (source: string) =>
        write("flow.ts", `${flow}${source}\n`).pipe(
          Effect.andThen(approvals.detail(directory, "flow.ts")),
          Effect.map((detail) => detail.approval.offMachine),
        );
      for (const [source, expected] of [
        [`import * as http from "node:https";`, ["network"]],
        [`import { connect } from "net";`, ["network"]],
        [`import { createSocket } from "node:dgram";`, ["network"]],
        [`import { lookup } from "node:dns/promises";`, ["network"]],
        [`import { spawn } from "node:child_process";`, ["processes"]],
        [`import { Worker } from "worker_threads";`, ["processes"]],
        [`const body = await fetch("https://example.com");`, ["network"]],
        [`const socket = new WebSocket("wss://example.com");`, ["network"]],
        [`const get = globalThis.fetch;`, ["network"]],
        [`import { exec } from "node:child_process"; fetch("x");`, ["network", "processes"]],
        [`const wrap = process.binding("tcp_wrap");`, ["computed"]],
        // Reading a file or a path reaches nowhere, and another object's `fetch` is its own.
        [`import { readFile } from "node:fs/promises"; import path from "node:path";`, []],
        [`const rows = await store.fetch("key");`, []],
      ] as const) {
        assert.deepStrictEqual(yield* offMachineOf(source), expected, source);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a request, an approval and a switch each announce themselves to a watcher", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const seen: Array<void> = [];
    yield* Stream.runForEach(approvals.changes, (event) =>
      Effect.sync(() => void seen.push(event)),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    yield* approvals.request(directory, "flow.ts", hash);
    yield* approvals.approve(directory, "flow.ts", hash, undefined);
    yield* approvals.setEnabled("flow.ts", false);
    yield* approvals.deny("flow.ts");
    yield* Effect.yieldNow;
    // The denial had nothing to drop, so it announced nothing.
    assert.equal(seen.length, 3);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("two confirmations of one request approve it once and spend it once", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const { request } = yield* approvals.request(directory, "flow.ts", hash, {
      requestedBy: "thread-1",
      thenStart: { workflow: "flow", input: { a: 1 }, idempotencyKey: "k1" },
    });
    // Two windows click Approve on the same card: both read the request before either reads the file.
    const outcomes = yield* Effect.all(
      [
        Effect.exit(approvals.approve(directory, "flow.ts", hash, request.code)),
        Effect.exit(approvals.approve(directory, "flow.ts", hash, request.code)),
      ],
      { concurrency: 2 },
    );
    const spent = outcomes.filter((exit) => exit._tag === "Success");
    assert.equal(spent.length, 1);
    assert.equal(outcomes.length - spent.length, 1);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a confirmation in the app leaves a request that replaced the one it covered", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const heard: Array<Approvals.EndedRequest> = [];
    yield* Stream.runForEach(approvals.ended, (ended) =>
      Effect.sync(() => void heard.push(ended)),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    const first = yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    // The agent asks again while the settings dialog is still reading the file to confirm.
    const [second] = yield* Effect.all(
      [
        approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" }),
        approvals.approve(directory, "flow.ts", hash, undefined),
      ],
      { concurrency: 2 },
    );
    const after = (yield* approvals.inspect(directory, "flow.ts")).pendingRequest;
    assert.equal(after?.code, second.request.code);
    assert.notEqual(second.request.code, first.request.code);
    assert.isFalse(heard.some((ended) => ended.outcome === "denied"));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a denial with a code drops only the request that code names", () =>
  Effect.gen(function* () {
    const { approvals, directory } = yield* setup();
    const hash = yield* hashOf(approvals, directory, "flow.ts");
    const heard: Array<Approvals.EndedRequest> = [];
    yield* Stream.runForEach(approvals.ended, (ended) =>
      Effect.sync(() => void heard.push(ended)),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    const first = yield* approvals.request(directory, "flow.ts", hash, { requestedBy: "thread-1" });
    const second = yield* approvals.request(directory, "flow.ts", hash, {
      requestedBy: "thread-1",
    });
    // A Deny on the card for the first request arrives after the agent asked again.
    assert.isFalse(yield* approvals.deny("flow.ts", first.request.code));
    assert.equal(
      (yield* approvals.inspect(directory, "flow.ts")).pendingRequest?.code,
      second.request.code,
    );
    yield* Effect.yieldNow;
    assert.deepStrictEqual(heard, []);
    assert.isTrue(yield* approvals.deny("flow.ts", second.request.code.toLowerCase()));
    assert.isNull((yield* approvals.inspect(directory, "flow.ts")).pendingRequest);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
