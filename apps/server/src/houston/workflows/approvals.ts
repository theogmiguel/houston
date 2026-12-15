// A workflow file runs with the server's authority, so none of it runs until its owner approves
// its exact content: a bundle of the file and the local files it imports, hashed together. The
// bundle runs from a private copy kept beside the server's state, so edits to the files on disk
// never change the code that runs.
import type {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowFileApproval,
} from "@houston-app/contracts";
import { HoustonWorkflowApprovalError, HoustonWorkflowBundleFile } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import * as ServerConfig from "../../config.ts";

// A workflow and its helpers are short scripts; a bundle past these is more than a person reads
// before approving it, and more than a database row should carry.
export const MAX_BUNDLE_FILES = 64;
export const MAX_BUNDLE_BYTES = 1_048_576;

const RESOLVE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs", ".json"] as const;
// A TypeScript file imports its sibling `x.ts` as `./x.js`.
const SOURCE_FOR_COMPILED: Readonly<Record<string, string>> = { ".js": ".ts", ".mjs": ".mts" };
// `from "./x"`, `import "./x"`, `import("./x")`, `require("./x")`: the relative specifiers a
// file names. Computed specifiers are not seen, and what they name is not in the bundle, so it
// cannot be loaded from the private copy.
const RELATIVE_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])(\.{1,2}(?:\/[^"'\r\n]*)?)\1/g;

// Kept in the secret store: the stored approval is signed with it, so a row written without
// the owner's secrets (a stray write to the database) is not an approval.
const SIGNING_KEY = "workflow-approval-key";
const SignedJson = Schema.fromJsonString(
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
);

// A specifier that names a file by an absolute path or a `file:` URL. A relative one stays in the
// bundle and is hashed with it; these would name a file that is not.
const ABSOLUTE_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])((?:file:|\/|[A-Za-z]:[\\/])[^"'\r\n]*)\1/g;

// `"C:\\Users"` in the source names `C:\Users`: a backslash escape stands for the character after it.
const STRING_ESCAPE = /\\(.)/g;

export const absoluteSpecifiers = (source: string): ReadonlyArray<string> => [
  ...new Set(
    [...source.matchAll(ABSOLUTE_SPECIFIER)].map((match) => match[2]!.replace(STRING_ESCAPE, "$1")),
  ),
];

const BundleJson = Schema.fromJsonString(Schema.Array(HoustonWorkflowBundleFile));
// What the hash covers: each path and source, in bundle order.
const HashedJson = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
);
const encodeSigned = Schema.encodeEffect(SignedJson);
const encodeHashed = Schema.encodeSync(HashedJson);
const encodeBundle = Schema.encodeEffect(BundleJson);
const decodeBundle = Schema.decodeEffect(BundleJson);

export const relativeSpecifiers = (source: string): ReadonlyArray<string> => [
  ...new Set([...source.matchAll(RELATIVE_SPECIFIER)].map((match) => match[2]!)),
];

export interface Bundle {
  /** The workflow file first, then the files it imports, by path. */
  readonly files: ReadonlyArray<HoustonWorkflowBundleFile>;
  readonly hash: string;
}

export interface Inspection {
  readonly state: HoustonWorkflowFileApproval["state"];
  /** The bundle as it is on disk now, or null when it cannot be read (see `problem`). */
  readonly hash: string | null;
  readonly files: ReadonlyArray<string>;
  readonly approvedHash: string | null;
  readonly approvedAt: string | null;
  /** Where the approved copy to run is, when one was approved. */
  readonly entry: string | null;
  /** Why the bundle on disk cannot be approved as it is. */
  readonly problem: string | null;
}

export class WorkflowApprovals extends Context.Service<
  WorkflowApprovals,
  {
    /** Where `name` stands, and the approved copy to run. Never runs anything. */
    readonly inspect: (directory: string, name: string) => Effect.Effect<Inspection>;
    readonly detail: (
      directory: string,
      name: string,
    ) => Effect.Effect<HoustonWorkflowApprovalDetail, HoustonWorkflowApprovalError>;
    /** Approve `name` as it is on disk now, if `hash` is the bundle that is there. */
    readonly approve: (
      directory: string,
      name: string,
      hash: string,
    ) => Effect.Effect<void, HoustonWorkflowApprovalError>;
    /** Where approved copies are kept. Code loaded from there may import only its own copy. */
    readonly bundlesDirectory: string;
    /** Take the approval away; true when there was one. */
    readonly revoke: (name: string) => Effect.Effect<boolean>;
  }
>()("@houston-app/cli/houston/workflows/approvals/WorkflowApprovals") {}

interface ApprovalRow {
  readonly file_name: string;
  readonly bundle_hash: string;
  readonly bundle_json: string;
  readonly bundle_mac: string;
  readonly approved_at: string;
}

const fail = (message: string) => new HoustonWorkflowApprovalError({ message });

export const layer = Layer.effect(
  WorkflowApprovals,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const digest = yield* Digest.Digest;
    const config = yield* ServerConfig.ServerConfig;
    const signer = yield* PayloadSigner.make(SIGNING_KEY);
    const macPayload = (name: string, hash: string, json: string) =>
      encodeSigned([name, hash, json]).pipe(Effect.orDie);

    const hashOf = (files: ReadonlyArray<HoustonWorkflowBundleFile>) =>
      digest
        .digest(
          Digest.sha256,
          new TextEncoder().encode(
            encodeHashed(files.map((file) => [file.path, file.source] as const)),
          ),
        )
        .pipe(Effect.map(Hex.encode), Effect.orDie);

    const resolveImport = Effect.fn("WorkflowApprovals.resolveImport")(function* (
      from: string,
      specifier: string,
    ) {
      const base = path.resolve(path.dirname(from), specifier);
      const compiled = SOURCE_FOR_COMPILED[path.extname(base)];
      const candidates = [
        base,
        ...(compiled === undefined
          ? []
          : [base.slice(0, base.length - path.extname(base).length) + compiled]),
        ...RESOLVE_EXTENSIONS.map((extension) => base + extension),
        ...RESOLVE_EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
      ];
      for (const candidate of candidates) {
        const info = yield* fileSystem.stat(candidate).pipe(Effect.option);
        if (info._tag === "Some" && info.value.type === "File") return candidate;
      }
      return null;
    });

    /** The bundle of `name` as it is on disk now, or why it cannot be one. */
    const collect = Effect.fn("WorkflowApprovals.collect")(function* (
      directory: string,
      name: string,
    ) {
      const root = path.resolve(directory);
      const entry = path.join(root, name);
      const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
      const inside = (file: string) => {
        const at = path.relative(root, file);
        return at !== "" && !at.startsWith("..") && !path.isAbsolute(at);
      };
      const seen = new Map<string, string>();
      let bytes = 0;
      const queue = [entry];
      while (queue.length > 0) {
        const file = queue.shift()!;
        if (seen.has(file)) continue;
        if (seen.size >= MAX_BUNDLE_FILES) {
          return {
            problem: `${name} imports more than ${MAX_BUNDLE_FILES} local files (at ${relative(file)}), the most one approval covers.`,
          } as const;
        }
        const source = yield* fileSystem.readFileString(file).pipe(Effect.option);
        if (source._tag === "None") {
          // A helper that is not there yet is not part of the bundle; it is once it exists.
          if (file === entry) return { problem: `${name} could not be read.` } as const;
          continue;
        }
        bytes += new TextEncoder().encode(source.value).length;
        if (bytes > MAX_BUNDLE_BYTES) {
          return {
            problem: `${name} and the files it imports are ${bytes} bytes by ${relative(file)}, more than the ${MAX_BUNDLE_BYTES} bytes one approval covers.`,
          } as const;
        }
        seen.set(file, source.value);
        const absolute = absoluteSpecifiers(source.value)[0];
        if (absolute !== undefined) {
          return {
            problem: `${relative(file)} imports "${absolute}" by an absolute path or URL. Import local files by a relative path, so they are approved with the file.`,
          } as const;
        }
        for (const specifier of relativeSpecifiers(source.value)) {
          const resolved = yield* resolveImport(file, specifier);
          if (resolved === null) continue;
          if (!inside(resolved)) {
            return {
              problem: `${relative(file) === "" ? name : relative(file)} imports "${specifier}", which is outside the workflows folder ${root}. Keep what a workflow imports inside the folder.`,
            } as const;
          }
          queue.push(resolved);
        }
      }
      const helpers = [...seen.keys()].filter((file) => file !== entry).toSorted();
      const files = [entry, ...helpers].map((file) => ({
        path: relative(file),
        source: seen.get(file)!,
      }));
      return { bundle: { files, hash: yield* hashOf(files) } satisfies Bundle } as const;
    });

    const row = (name: string) =>
      sql<ApprovalRow>`
        SELECT file_name, bundle_hash, bundle_json, bundle_mac, approved_at
        FROM houston_workflow_approvals WHERE file_name = ${name}
      `.pipe(
        Effect.map((rows) => rows[0] ?? null),
        Effect.orDie,
      );

    /** The approved files, once their stored copy still hashes to what was approved. */
    const approvedFiles = Effect.fn("WorkflowApprovals.approvedFiles")(function* (
      approved: ApprovalRow,
    ) {
      const parsed = yield* decodeBundle(approved.bundle_json).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (parsed === null) return null;
      // A row the owner's signing key did not sign, or a copy that no longer hashes to its
      // approval, was written outside an approval. A store that cannot be read approves nothing.
      const signed = yield* macPayload(
        approved.file_name,
        approved.bundle_hash,
        approved.bundle_json,
      ).pipe(
        Effect.flatMap((payload) => signer.verify(payload, approved.bundle_mac)),
        Effect.orElseSucceed(() => false),
      );
      return signed && (yield* hashOf(parsed)) === approved.bundle_hash ? parsed : null;
    });

    /** The approved copy on disk under its hash, written fresh and read back before it is used. */
    const materialize = Effect.fn("WorkflowApprovals.materialize")(function* (
      hash: string,
      files: ReadonlyArray<HoustonWorkflowBundleFile>,
    ) {
      const root = path.join(config.workflowBundlesDir, hash);
      for (const file of files) {
        const target = path.join(root, file.path);
        yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
        yield* fileSystem.writeFileString(target, file.source);
      }
      const written = yield* Effect.forEach(files, (file) =>
        fileSystem
          .readFileString(path.join(root, file.path))
          .pipe(Effect.map((source) => ({ path: file.path, source }))),
      );
      if ((yield* hashOf(written)) !== hash) return null;
      return path.join(root, files[0]!.path);
    });

    const inspect = Effect.fn("WorkflowApprovals.inspect")(function* (
      directory: string,
      name: string,
    ) {
      const current = yield* collect(directory, name);
      const approved = yield* row(name);
      const hash = "bundle" in current ? current.bundle.hash : null;
      const files = "bundle" in current ? current.bundle.files.map((file) => file.path) : [];
      const problem = "problem" in current ? current.problem : null;
      const kept = approved === null ? null : yield* approvedFiles(approved);
      const entry =
        approved === null || kept === null || kept.length === 0
          ? null
          : yield* materialize(approved.bundle_hash, kept).pipe(Effect.orElseSucceed(() => null));
      if (approved === null) {
        return {
          state: "pending",
          hash,
          files,
          approvedHash: null,
          approvedAt: null,
          entry: null,
          problem,
        } satisfies Inspection;
      }
      // An approval whose stored copy cannot be trusted runs nothing, as if there were none.
      const trusted = entry !== null;
      return {
        state:
          trusted && hash === approved.bundle_hash ? "approved" : trusted ? "changed" : "pending",
        hash,
        files,
        approvedHash: trusted ? approved.bundle_hash : null,
        approvedAt: trusted ? approved.approved_at : null,
        entry,
        problem:
          trusted || problem !== null
            ? problem
            : `The approved copy of ${name} was altered outside an approval, so it does not run. Approve it again.`,
      } satisfies Inspection;
    });

    return WorkflowApprovals.of({
      bundlesDirectory: config.workflowBundlesDir,
      inspect,
      detail: Effect.fn("WorkflowApprovals.detail")(function* (directory, name) {
        const state = yield* inspect(directory, name);
        const current = yield* collect(directory, name);
        const approved = yield* row(name);
        const kept = approved === null ? null : yield* approvedFiles(approved);
        return {
          approval: {
            name,
            state: state.state,
            hash: state.hash ?? "",
            files: state.files,
            approvedHash: state.approvedHash,
            approvedAt: state.approvedAt,
          },
          current: "bundle" in current ? current.bundle.files : [],
          approved: kept,
        };
      }),
      approve: Effect.fn("WorkflowApprovals.approve")(function* (directory, name, hash) {
        const current = yield* collect(directory, name);
        if (!("bundle" in current)) return yield* fail(current.problem);
        if (current.bundle.hash !== hash) {
          return yield* fail(
            `${name} is now ${current.bundle.hash}, not the ${hash} that was reviewed. Read it again and approve the hash it has now.`,
          );
        }
        const at = DateTime.formatIso(yield* DateTime.now);
        const stored = yield* encodeBundle(current.bundle.files).pipe(Effect.orDie);
        const mac = yield* macPayload(name, hash, stored).pipe(
          Effect.flatMap((payload) => signer.sign(payload)),
          Effect.mapError(
            (cause) =>
              new HoustonWorkflowApprovalError({
                message: `The approval of ${name} was not recorded: the secret store could not give the signing key. ${cause.message}`,
              }),
          ),
        );
        yield* sql`
          INSERT INTO houston_workflow_approvals (file_name, bundle_hash, bundle_json, bundle_mac, approved_at)
          VALUES (${name}, ${hash}, ${stored}, ${mac}, ${at})
          ON CONFLICT (file_name) DO UPDATE SET
            bundle_hash = excluded.bundle_hash,
            bundle_json = excluded.bundle_json,
            bundle_mac = excluded.bundle_mac,
            approved_at = excluded.approved_at
        `.pipe(Effect.orDie);
      }),
      revoke: Effect.fn("WorkflowApprovals.revoke")(function* (name) {
        const rows = yield* sql`
          DELETE FROM houston_workflow_approvals WHERE file_name = ${name} RETURNING file_name
        `.pipe(Effect.orDie);
        return rows.length > 0;
      }),
    });
  }),
);
