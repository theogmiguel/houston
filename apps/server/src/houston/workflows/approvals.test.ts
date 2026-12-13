import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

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

const setup = Effect.fn("setup")(function* () {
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
  const context = yield* Layer.build(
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
