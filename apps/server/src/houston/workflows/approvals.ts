// A workflow file runs with the server's authority, so none of it runs until its owner approves
// its exact content: the file and the local files it imports, hashed together and served from
// memory. Asking for an approval only records a pending request; confirming it takes a client
// session with the terminal scope, which an agent's credential never holds.
import type {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequest,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowFileApproval,
} from "@houston-app/contracts";
import {
  HoustonWorkflowApprovalError,
  HoustonWorkflowBundleFile,
  PAIRING_CODE_ALPHABET,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import * as ServerConfig from "../../config.ts";
import { bundleOf, registerBundle } from "./bundleLoader.ts";
import { readSyntax, specifierKind } from "./bundleSyntax.ts";
import { STARTS_PREFIX } from "./permissions.ts";
import { forReview } from "./reviewText.ts";

// A workflow and its helpers are short scripts; a bundle past these is more than a person reads
// before approving it, and more than a database row should carry.
export const MAX_BUNDLE_FILES = 64;
export const MAX_BUNDLE_BYTES = 1_048_576;

const RESOLVE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs", ".json"] as const;
// A TypeScript file imports its sibling `x.ts` as `./x.js`.
const SOURCE_FOR_COMPILED: Readonly<Record<string, string>> = { ".js": ".ts", ".mjs": ".mts" };
// Kept in the secret store: the stored approval is signed with it, so a row written without
// the owner's secrets (a stray write to the database) is not an approval.
const SIGNING_KEY = "workflow-approval-key";
// The name, the hash, the stored bundle and the row's nonce: a row moved to another file name, or
// given another nonce, no longer verifies.
const SignedJson = Schema.fromJsonString(
  Schema.Tuple([Schema.String, Schema.String, Schema.String, Schema.String]),
);

const BundleJson = Schema.fromJsonString(Schema.Array(HoustonWorkflowBundleFile));
// What the hash covers: each path and source, in bundle order.
const HashedJson = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
);
const encodeSigned = Schema.encodeEffect(SignedJson);
const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const encodeHashed = Schema.encodeSync(HashedJson);
const encodeBundle = Schema.encodeEffect(BundleJson);
const decodeBundle = Schema.decodeEffect(BundleJson);

// A request lives long enough to read the diff in the app after asking from a terminal, and no
// longer, so a code left over from yesterday is not a standing way in.
export const APPROVAL_REQUEST_TTL_MINUTES = 10;
// One request per file; this bounds how many files can hold one, so asking cannot grow memory.
export const MAX_PENDING_APPROVALS = 64;
// A thread's agent writes a few workflows at a time; past this many live requests from one thread
// the person's cards are buried, so the next one waits for a decision or the expiry.
export const MAX_PENDING_PER_THREAD = 4;
// An agent that edits a file and asks again after each edit makes one request a minute at most
// while it works; twelve in the window of a request's life is more than that, and cuts a loop.
export const MAX_REQUESTS_PER_THREAD = 12;
export const REQUEST_RATE_WINDOW_MINUTES = APPROVAL_REQUEST_TTL_MINUTES;
// What a request keeps of the input a requester wants the run to start with, until a person approves.
export const MAX_START_INPUT_BYTES = 65_536;
// A person types a code at most a few times by mistake; past this the request is withdrawn.
export const MAX_CONFIRM_ATTEMPTS = 5;
const CODE_GROUP = 4;
const CODE_LENGTH = 8;
// The largest multiple of the alphabet size in a byte: bytes past it would favour some letters.
const CODE_BYTE_LIMIT =
  Math.floor(256 / PAIRING_CODE_ALPHABET.length) * PAIRING_CODE_ALPHABET.length;

/**
 * A source as it is hashed: a CRLF line ending is an LF. A file checked out with Windows line
 * endings and the same file with Unix ones are the same code, so one approval covers both and a
 * Git setting that rewrites endings cannot make an approved file read as changed. A carriage
 * return anywhere else stays in the text and in the hash.
 */
export const hashedSource = (source: string) => source.replaceAll("\r\n", "\n");

/**
 * The key an approval is kept under. Windows names files without regard to case, so a file
 * approved as `release.ts` is the one the folder lists as `Release.ts`.
 */
export const approvalKey = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? name.toLowerCase() : name;

/**
 * Whether `file` lies inside `root` by `pathModule`'s rules. A name that merely starts with two
 * dots (`..notes.ts`) is inside; another drive, or `..` itself, is not.
 */
export const isInsideFolder = (
  pathModule: {
    relative: (from: string, to: string) => string;
    isAbsolute: (path: string) => boolean;
    sep: string;
  },
  root: string,
  file: string,
) => {
  const at = pathModule.relative(root, file);
  return (
    at !== "" && at !== ".." && !at.startsWith(`..${pathModule.sep}`) && !pathModule.isAbsolute(at)
  );
};

/** Whether two resolved paths name one place: Windows ignores case, and `realPath` may not keep it. */
export const sameResolvedPath = (left: string, right: string, platform: NodeJS.Platform) =>
  platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

/** A code as typed: letters and digits only, upper case, so `abcd efgh` and `ABCD-EFGH` agree. */
const NOT_CODE_CHARACTER = /[^A-Z0-9]/g;
export const normalizeCode = (code: string) => code.toUpperCase().replace(NOT_CODE_CHARACTER, "");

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
  /**
   * The path the approved entry file is registered under, when one was approved. The files exist
   * in memory only (see `bundleLoader.ts`); nothing is read from this path on disk.
   */
  readonly entry: string | null;
  /** Why the bundle on disk cannot be approved as it is. */
  readonly problem: string | null;
  /** The line of the entry file `problem` is about, when it names one. */
  readonly problemLine: number | null;
  /** Runtime modes the bundle on disk asks for by literal, and `computed` for one that is not. */
  readonly runtimeModes: ReadonlyArray<string>;
  /** What the bundle on disk declares it may do beyond its own run, and `computed` for what it does not spell out. */
  readonly permissions: ReadonlyArray<string>;
  /**
   * What the approved copy's text declares, as the approval view listed it when it was approved;
   * null when nothing trusted is approved. A workflow that loads with more than this is refused,
   * so what the reading missed cannot be granted.
   */
  readonly approvedPermissions: ReadonlyArray<string> | null;
  /** What the bundle on disk does off this machine, and `computed` for what it does not spell out. */
  readonly offMachine: ReadonlyArray<string>;
  /** A person has not switched the file off. A disabled file loads nothing, whatever it is approved as. */
  readonly enabled: boolean;
  /** An approval asked for and not yet confirmed by a person. */
  readonly pendingRequest: HoustonWorkflowApprovalRequest | null;
}

/** Asked with a request: where it is shown, and the run to start once a person approves. */
export interface RequestOrigin {
  readonly requestedBy?: string | undefined;
  readonly thenStart?:
    | {
        readonly workflow: string;
        readonly input?: Schema.Json | undefined;
        readonly idempotencyKey: string;
      }
    | undefined;
}

/**
 * A request that ended without a person confirming it with its code: the thread that asked is
 * told, since nothing else reaches it.
 */
export interface EndedRequest {
  readonly name: string;
  readonly requestedBy: string | null;
  readonly outcome: "expired" | "denied" | "withdrawn" | "revoked" | "approved_in_settings";
}

/** The request a confirmation spent, with the run it asked to start. */
export interface SpentRequest {
  readonly requestedBy: string | null;
  readonly thenStart: NonNullable<RequestOrigin["thenStart"]> | null;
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
    /**
     * Ask for the approval of `name` as it is on disk now, if `hash` is the bundle that is there.
     * Records a pending request and a one-time code; approves nothing.
     */
    readonly request: (
      directory: string,
      name: string,
      hash: string,
      origin?: RequestOrigin,
    ) => Effect.Effect<HoustonWorkflowApprovalRequested, HoustonWorkflowApprovalError>;
    /**
     * A person's confirmation of the bundle `hash` names. With `code` it spends that live request
     * and gives it back. Without one, a request for the file is dropped unstarted, so a click that
     * did not see what the request asked to start never starts it.
     */
    readonly approve: (
      directory: string,
      name: string,
      hash: string,
      code: string | undefined,
    ) => Effect.Effect<SpentRequest | null, HoustonWorkflowApprovalError>;
    /**
     * A person's refusal: the request for `name` is dropped. True when there was one. With
     * `code`, only that request is dropped: a newer one the file has since gained stays.
     */
    readonly deny: (name: string, code?: string) => Effect.Effect<boolean>;
    /** Switch a file off or on. Its approval is not touched. */
    readonly setEnabled: (name: string, enabled: boolean) => Effect.Effect<void>;
    /** One event whenever a request, an approval or a switch changes what a client lists. */
    readonly changes: Stream.Stream<void>;
    /** A request that a person did not confirm with its code, as it ends. */
    readonly ended: Stream.Stream<EndedRequest>;
    /** Where approved copies are registered. Code loaded from there may import only its own copy. */
    readonly bundlesDirectory: string;
    /**
     * Take the approval, and any request for one, away; true when there was either. With
     * `record`, the file reads as revoked until approved again; without it, as never approved.
     */
    readonly revoke: (
      name: string,
      options?: { readonly record: boolean },
    ) => Effect.Effect<boolean>;
  }
>()("@houston-app/cli/houston/workflows/approvals/WorkflowApprovals") {}

interface ApprovalRow {
  readonly file_name: string;
  readonly bundle_hash: string;
  readonly bundle_json: string;
  readonly bundle_mac: string;
  readonly approved_at: string;
}

interface PendingRequest extends HoustonWorkflowApprovalRequest {
  attempts: number;
  start: NonNullable<RequestOrigin["thenStart"]> | null;
}

const fail = (message: string) => new HoustonWorkflowApprovalError({ message });

/** Every `computed` or literal runtime mode the files ask for, once each, in a stable order. */
const modesOf = (syntaxes: ReadonlyArray<ReturnType<typeof readSyntax>>) =>
  [
    ...new Set([
      ...syntaxes.flatMap((syntax) => syntax.runtimeModes),
      ...(syntaxes.some((syntax) => syntax.runtimeModeComputed) ? ["computed"] : []),
    ]),
  ].toSorted();

/**
 * Every permission the files declare, once each, in a stable order, and a `starts:<name>` entry
 * for each workflow they may start or invoke (`starts:computed` when a call does not name one a
 * file in the bundle defines). The started workflow runs with its own approved permissions, so
 * the entry tells what else this approval can set going.
 */
const permissionsOfBundle = (syntaxes: ReadonlyArray<ReturnType<typeof readSyntax>>) => {
  const names = new Map<string, Set<string>>();
  for (const syntax of syntaxes) {
    for (const [identifier, name] of syntax.workflowNames) {
      names.set(identifier, (names.get(identifier) ?? new Set()).add(name));
    }
  }
  const started = new Set<string>();
  for (const syntax of syntaxes) {
    for (const identifier of syntax.startsWorkflows) {
      const known = names.get(identifier);
      if (known === undefined) started.add("computed");
      else for (const name of known) started.add(name);
    }
  }
  return [
    ...new Set([
      ...syntaxes.flatMap((syntax) => syntax.permissions),
      ...[...started].map((name) => `${STARTS_PREFIX}${name}`),
    ]),
  ].toSorted();
};

/** What approving the files lets them do off this machine: their own reading, and a queue to land pull requests. */
const offMachineOfBundle = (
  syntaxes: ReadonlyArray<ReturnType<typeof readSyntax>>,
  permissions: ReadonlyArray<string>,
) =>
  [
    ...new Set([
      ...syntaxes.flatMap((syntax) => syntax.offMachine),
      ...(permissions.some((entry) => entry.startsWith("mergeQueue:")) ? ["mergeQueue"] : []),
      ...(permissions.includes("computed") ? ["computed"] : []),
    ]),
  ].toSorted();

export const layer = Layer.effect(
  WorkflowApprovals,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const digest = yield* Digest.Digest;
    const config = yield* ServerConfig.ServerConfig;
    const random = yield* SecureRandom.SecureRandom;
    const platform = yield* HostProcess.Platform;
    const keyOf = (name: string) => approvalKey(name, platform);
    const signer = yield* PayloadSigner.make(SIGNING_KEY);
    const pending = yield* Ref.make(new Map<string, PendingRequest>());
    // A client lists what this holds, so a change to any of it is one event; a client that missed
    // some reads the list again, so a small buffer that drops the oldest is enough.
    const changed = yield* PubSub.sliding<void>(16);
    const announce = PubSub.publish(changed, undefined);
    // Unbounded: each event is a request that ended, which the rate limit and the cap bound.
    const endings = yield* PubSub.unbounded<EndedRequest>();
    const layerScope = yield* Effect.scope;
    // When each thread asked, to hold one to `MAX_REQUESTS_PER_THREAD` in the window.
    const asked = yield* Ref.make(new Map<string, ReadonlyArray<number>>());
    const macPayload = (name: string, hash: string, json: string, nonce: string) =>
      encodeSigned([name, hash, json, nonce]).pipe(Effect.orDie);

    // Paths are hashed as keys, so the casing a caller used for a file the platform names
    // without regard to case does not change the hash.
    const hashOf = (files: ReadonlyArray<HoustonWorkflowBundleFile>) =>
      digest
        .digest(
          Digest.sha256,
          new TextEncoder().encode(
            encodeHashed(
              files.map((file) => [keyOf(file.path), hashedSource(file.source)] as const),
            ),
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
      const rootReal = yield* fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root));
      const entry = path.join(root, name);
      const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
      const inside = (file: string) => isInsideFolder(path, root, file);
      const seen = new Map<string, string>();
      const syntaxes: Array<ReturnType<typeof readSyntax>> = [];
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
        // A symbolic link, or a folder that is one, would put a file outside the folder under a
        // name inside it: what is approved must be what is in the folder.
        const real = yield* fileSystem.realPath(file).pipe(Effect.option);
        if (
          real._tag === "Some" &&
          !sameResolvedPath(real.value, path.join(rootReal, path.relative(root, file)), platform)
        ) {
          return {
            problem: `${relative(file)} is a symbolic link or is reached through one (it resolves to ${real.value}). Keep workflow files in the workflows folder as plain files.`,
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
        const syntax = readSyntax(relative(file), source.value);
        syntaxes.push(syntax);
        if (syntax.problems.length > 0) {
          return {
            problem: syntax.problems.join(" "),
            ...(file === entry && syntax.line !== undefined ? { problemLine: syntax.line } : {}),
          } as const;
        }
        for (const specifier of syntax.specifiers) {
          const kind = specifierKind(specifier);
          if (kind === "absolute") {
            return {
              problem: `${relative(file)} imports "${specifier}" by an absolute path or URL. Import local files by a relative path, so they are approved with the file.`,
            } as const;
          }
          if (kind === "package") {
            return {
              problem: `${relative(file)} imports "${specifier}", a package. A workflow file imports only the files approved with it, by a relative path, and Node built-ins; the workflow API is already in scope.`,
            } as const;
          }
          if (kind !== "relative") continue;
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
      return {
        bundle: { files, hash: yield* hashOf(files) } satisfies Bundle,
        runtimeModes: modesOf(syntaxes),
        permissions: permissionsOfBundle(syntaxes),
        offMachine: offMachineOfBundle(syntaxes, permissionsOfBundle(syntaxes)),
        /** The workflows the bundle defines: the only ones a request may ask to start. */
        defines: syntaxes.flatMap((syntax) => syntax.declaredWorkflows),
      } as const;
    });

    const wasRevoked = (name: string) =>
      sql`SELECT 1 AS found FROM houston_workflow_revoked WHERE file_name = ${keyOf(name)}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );
    const isDisabled = (name: string) =>
      sql`SELECT 1 AS found FROM houston_workflow_disabled WHERE file_name = ${keyOf(name)}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      );

    const row = (name: string) =>
      sql<ApprovalRow>`
        SELECT file_name, bundle_hash, bundle_json, bundle_mac, approved_at
        FROM houston_workflow_approvals WHERE file_name = ${keyOf(name)}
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
      const dot = approved.bundle_mac.indexOf(".");
      if (dot < 0) return null;
      const signed = yield* macPayload(
        approved.file_name,
        approved.bundle_hash,
        approved.bundle_json,
        approved.bundle_mac.slice(0, dot),
      ).pipe(
        Effect.flatMap((payload) => signer.verify(payload, approved.bundle_mac.slice(dot + 1))),
        Effect.orElseSucceed(() => false),
      );
      return signed && (yield* hashOf(parsed)) === approved.bundle_hash ? parsed : null;
    });

    /**
     * The approved copy of each file as last verified, with the row it was verified from. A row
     * the sweep reads again unchanged is the copy already checked and registered, so it is not
     * verified, hashed and registered again every time the folder is looked at. Every part of
     * the row is compared, so a row altered in the database is verified afresh.
     */
    const verified = new Map<
      string,
      {
        readonly hash: string;
        readonly json: string;
        readonly mac: string;
        readonly entry: string | null;
        readonly files: ReadonlyArray<HoustonWorkflowBundleFile>;
      }
    >();
    /** The approved files of a row and the registered path of the first, or null when untrusted. */
    const trustedCopy = Effect.fn("WorkflowApprovals.trustedCopy")(function* (
      approved: ApprovalRow,
    ) {
      const known = verified.get(approved.file_name);
      if (
        known !== undefined &&
        known.hash === approved.bundle_hash &&
        known.json === approved.bundle_json &&
        known.mac === approved.bundle_mac
      ) {
        // Registered again only if the registry lost it, never as part of an ordinary look.
        if (known.entry !== null && bundleOf(known.entry) === undefined) {
          registerBundle(config.workflowBundlesDir, known.hash, known.files);
        }
        return { files: known.files, entry: known.entry };
      }
      const files = yield* approvedFiles(approved);
      if (files === null) {
        verified.delete(approved.file_name);
        return null;
      }
      const entry =
        files.length === 0
          ? null
          : registerBundle(config.workflowBundlesDir, approved.bundle_hash, files);
      verified.set(approved.file_name, {
        hash: approved.bundle_hash,
        json: approved.bundle_json,
        mac: approved.bundle_mac,
        entry,
        files,
      });
      return { files, entry };
    });

    const endRequest = (found: PendingRequest, outcome: EndedRequest["outcome"]) =>
      PubSub.publish(endings, { name: found.name, requestedBy: found.requestedBy, outcome });
    /**
     * Drops `name`'s request, if it is still the one with `code` and past its expiry, and says so.
     * Whoever finds it expired, a client's look or the timer set when it was asked, ends it once.
     */
    const expire = Effect.fn("WorkflowApprovals.expire")(function* (name: string, code: string) {
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const gone = yield* Ref.modify(pending, (current) => {
        const found = current.get(keyOf(name));
        if (
          found === undefined ||
          found.code !== code ||
          DateTime.toEpochMillis(DateTime.makeUnsafe(found.expiresAt)) > now
        ) {
          return [null, current] as const;
        }
        const next = new Map(current);
        next.delete(keyOf(name));
        return [found, next] as const;
      });
      if (gone === null) return;
      yield* endRequest(gone, "expired");
      yield* announce;
    });
    /** `name`'s request while it is live; one that expired or was tried too often is dropped. */
    const livePending = Effect.fn("WorkflowApprovals.livePending")(function* (name: string) {
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const found = (yield* Ref.get(pending)).get(keyOf(name));
      if (found === undefined) return null;
      if (DateTime.toEpochMillis(DateTime.makeUnsafe(found.expiresAt)) <= now) {
        yield* expire(name, found.code);
        return null;
      }
      return found;
    });
    /**
     * Takes `name`'s request away, whoever asked; gives it, or null when there was none. With
     * `code`, it takes the request only while that is still the one waiting.
     */
    const withdraw = (name: string, code?: string) =>
      Ref.modify(pending, (current) => {
        const found = current.get(keyOf(name)) ?? null;
        if (
          found === null ||
          (code !== undefined && normalizeCode(found.code) !== normalizeCode(code))
        ) {
          return [null, current] as const;
        }
        const next = new Map(current);
        next.delete(keyOf(name));
        return [found, next] as const;
      });
    const issueCode = Effect.gen(function* () {
      let code = "";
      while (code.length < CODE_LENGTH) {
        for (const byte of yield* random.randomBytes(CODE_LENGTH).pipe(Effect.orDie)) {
          if (byte >= CODE_BYTE_LIMIT) continue;
          code += PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length]!;
          if (code.length === CODE_LENGTH) break;
        }
      }
      return `${code.slice(0, CODE_GROUP)}-${code.slice(CODE_GROUP)}`;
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
      const problemLine = ("problem" in current && current.problemLine) || null;
      const runtimeModes = ("bundle" in current && current.runtimeModes) || [];
      const permissions = ("bundle" in current && current.permissions) || [];
      const offMachine = ("bundle" in current && current.offMachine) || [];
      const enabled = !(yield* isDisabled(name));
      const waiting = yield* livePending(name);
      // A request for a bundle the file has since left cannot be confirmed: it is listed as stale,
      // so the person sees what the agent asked and that it needs asking again.
      const pendingRequest =
        waiting === null
          ? null
          : {
              name: waiting.name,
              hash: waiting.hash,
              code: waiting.code,
              requestedAt: waiting.requestedAt,
              expiresAt: waiting.expiresAt,
              requestedBy: waiting.requestedBy,
              thenStart: waiting.thenStart,
              stale: waiting.hash !== hash,
            };
      // The approved copy is served from memory under its hash; no disk copy is read or written.
      const copy = approved === null ? null : yield* trustedCopy(approved);
      const entry = copy?.entry ?? null;
      if (approved === null) {
        verified.delete(keyOf(name));
        return {
          state: (yield* wasRevoked(name)) ? "revoked" : "pending",
          hash,
          files,
          approvedHash: null,
          approvedAt: null,
          entry: null,
          problem,
          problemLine,
          runtimeModes,
          permissions,
          offMachine,
          enabled,
          approvedPermissions: null,
          pendingRequest,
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
        problemLine,
        runtimeModes,
        permissions,
        offMachine,
        enabled,
        approvedPermissions:
          trusted && copy !== null
            ? permissionsOfBundle(copy.files.map((file) => readSyntax(file.path, file.source)))
            : null,
        pendingRequest,
      } satisfies Inspection;
    });

    const reviewFiles = (files: ReadonlyArray<HoustonWorkflowBundleFile>) =>
      files.map((file) => {
        const source = forReview(file.source);
        const label = forReview(file.path);
        return {
          path: label.text,
          source: source.text,
          flags: [...new Set([...label.flags, ...source.flags])],
        };
      });

    return WorkflowApprovals.of({
      bundlesDirectory: config.workflowBundlesDir,
      inspect,
      detail: Effect.fn("WorkflowApprovals.detail")(function* (directory, name) {
        const state = yield* inspect(directory, name);
        const current = yield* collect(directory, name);
        const approved = yield* row(name);
        const kept = approved === null ? null : yield* approvedFiles(approved);
        const currentFiles = reviewFiles("bundle" in current ? current.bundle.files : []);
        const approvedFilesForReview = kept === null ? null : reviewFiles(kept);
        const flagged = [...currentFiles, ...(approvedFilesForReview ?? [])].filter(
          (file) => file.flags.length > 0,
        );
        return {
          approval: {
            name,
            state: state.state,
            hash: state.hash ?? "",
            files: state.files,
            approvedHash: state.approvedHash,
            approvedAt: state.approvedAt,
            runtimeModes: state.runtimeModes,
            permissions: state.permissions,
            offMachine: state.offMachine,
            enabled: state.enabled,
            pendingRequest: state.pendingRequest,
          },
          current: currentFiles,
          approved: approvedFilesForReview,
          warnings: [
            ...(state.problem === null ? [] : [state.problem]),
            ...flagged.map(
              (file) =>
                `${file.path} holds ${file.flags.join(", ")}; they are shown written out as \\u{…} so they cannot hide code.`,
            ),
          ],
        };
      }),
      request: Effect.fn("WorkflowApprovals.request")(function* (directory, name, hash, origin) {
        const current = yield* collect(directory, name);
        if (!("bundle" in current)) return yield* fail(current.problem);
        if (current.bundle.hash !== hash) {
          return yield* fail(
            `${name} is now ${current.bundle.hash}, not the ${hash} that was reviewed. Read it again and ask for the hash it has now.`,
          );
        }
        const start = origin?.thenStart ?? null;
        const defines = current.defines ?? [];
        if (start !== null) {
          // What a person approves is this file, so the run an approval starts is one it defines:
          // another workflow's run is started with `start`, which asks nobody.
          if (!defines.includes(start.workflow)) {
            return yield* fail(
              `${name} does not define a workflow named "${start.workflow}" to start once it is approved (it defines: ${defines.length === 0 ? "none" : defines.join(", ")}). Name one it defines, or start the run with \`start\` after the approval.`,
            );
          }
          const bytes = new TextEncoder().encode(encodeJsonText(start.input ?? null)).length;
          if (bytes > MAX_START_INPUT_BYTES) {
            return yield* fail(
              `The input to start ${start.workflow} with is ${bytes} bytes, more than the ${MAX_START_INPUT_BYTES} a request keeps until a person approves. Pass a smaller input, or start the run after the approval.`,
            );
          }
        }
        const requester = origin?.requestedBy ?? null;
        const holder = yield* livePending(name);
        // Another asker's request is a card the person may be reading; replacing it under them
        // would turn their click into the approval of something else.
        if (holder !== null && holder.requestedBy !== requester) {
          return yield* fail(
            `${name} already has a request waiting from ${holder.requestedBy === null ? "a terminal (houston workflow approve)" : `thread ${holder.requestedBy}`}, so ${requester === null ? "a terminal" : `thread ${requester}`} cannot replace it. Let the person decide it, or wait for it to expire (${APPROVAL_REQUEST_TTL_MINUTES} minutes), then ask again.`,
          );
        }
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        if (requester !== null) {
          const live = [...(yield* Ref.get(pending)).values()].filter(
            (waiting) =>
              waiting.requestedBy === requester &&
              keyOf(waiting.name) !== keyOf(name) &&
              DateTime.toEpochMillis(DateTime.makeUnsafe(waiting.expiresAt)) > nowMs,
          );
          if (live.length >= MAX_PENDING_PER_THREAD) {
            return yield* fail(
              `Thread ${requester} already has ${live.length} approval requests waiting (${live.map((waiting) => waiting.name).join(", ")}), the most one thread may (${MAX_PENDING_PER_THREAD}); it asked for ${name}. Wait for the person to decide them or for one to expire (${APPROVAL_REQUEST_TTL_MINUTES} minutes), then ask again.`,
            );
          }
          const windowStart =
            nowMs - Duration.toMillis(Duration.minutes(REQUEST_RATE_WINDOW_MINUTES));
          const recent = ((yield* Ref.get(asked)).get(requester) ?? []).filter(
            (at) => at > windowStart,
          );
          if (recent.length >= MAX_REQUESTS_PER_THREAD) {
            return yield* fail(
              `Thread ${requester} has asked for ${recent.length} approvals in the last ${REQUEST_RATE_WINDOW_MINUTES} minutes, the most one thread may (${MAX_REQUESTS_PER_THREAD}); it asked for ${name}. Stop asking and tell the person what is waiting, or ask again in a few minutes.`,
            );
          }
          yield* Ref.update(asked, (map) => {
            const next = new Map<string, ReadonlyArray<number>>();
            for (const [thread, times] of map) {
              const kept = times.filter((at) => at > windowStart);
              if (kept.length > 0) next.set(thread, kept);
            }
            return next.set(requester, [...recent, nowMs]);
          });
        }
        // Requests nobody confirmed stop counting once they expire, whichever file they name. Each
        // ends as expired, so the thread that asked hears it.
        for (const waiting of (yield* Ref.get(pending)).values()) {
          if (DateTime.toEpochMillis(DateTime.makeUnsafe(waiting.expiresAt)) <= nowMs) {
            yield* expire(waiting.name, waiting.code);
          }
        }
        const held = yield* Ref.get(pending);
        if (!held.has(keyOf(name)) && held.size >= MAX_PENDING_APPROVALS) {
          return yield* fail(
            `${held.size} approvals are already waiting for confirmation, the most that can (${MAX_PENDING_APPROVALS}). Confirm or let some expire (${APPROVAL_REQUEST_TTL_MINUTES} minutes) before asking for ${name}.`,
          );
        }
        const request = {
          name,
          hash,
          code: yield* issueCode,
          requestedAt: DateTime.formatIso(now),
          expiresAt: DateTime.formatIso(
            DateTime.add(now, { minutes: APPROVAL_REQUEST_TTL_MINUTES }),
          ),
          requestedBy: requester,
          thenStart:
            start === null ? null : { workflow: start.workflow, input: start.input ?? null },
          stale: false,
        } satisfies HoustonWorkflowApprovalRequest;
        // A new request from the same asker replaces the last one for the file, so only the
        // newest code is good.
        yield* Ref.update(pending, (map) =>
          new Map(map).set(keyOf(name), { ...request, attempts: 0, start }),
        );
        // A request ends by itself when it expires, which a client that is showing it hears of.
        yield* Effect.sleep(Duration.minutes(APPROVAL_REQUEST_TTL_MINUTES)).pipe(
          Effect.andThen(expire(name, request.code)),
          Effect.forkIn(layerScope),
        );
        yield* announce;
        const review = reviewFiles(current.bundle.files);
        return {
          request,
          files: current.bundle.files.map((file) => file.path),
          runtimeModes: current.runtimeModes ?? [],
          permissions: current.permissions ?? [],
          offMachine: current.offMachine ?? [],
          warnings: review
            .filter((file) => file.flags.length > 0)
            .map((file) => `${file.path} holds ${file.flags.join(", ")}.`),
        };
      }),
      approve: Effect.fn("WorkflowApprovals.approve")(function* (directory, name, hash, code) {
        const waiting = yield* livePending(name);
        if (code !== undefined) {
          if (waiting === null) {
            return yield* fail(
              `No approval of ${name} is waiting for confirmation: none was asked for, it expired after ${APPROVAL_REQUEST_TTL_MINUTES} minutes, or it was spent. Ask again with: houston workflow approve ${name} --hash ${hash}`,
            );
          }
          if (waiting.attempts >= MAX_CONFIRM_ATTEMPTS) {
            const dropped = yield* withdraw(name, waiting.code);
            if (dropped !== null) yield* endRequest(dropped, "withdrawn");
            yield* announce;
            return yield* fail(
              `The request for ${name} was withdrawn after ${MAX_CONFIRM_ATTEMPTS} wrong codes. Ask again.`,
            );
          }
          if (normalizeCode(code) !== normalizeCode(waiting.code)) {
            waiting.attempts += 1;
            return yield* fail(
              `"${code}" is not the code of the request for ${name} that is waiting now (expected the form XXXX-XXXX): the request you read was replaced by a newer one, or the code was mistyped. Read the request that is waiting now. ${MAX_CONFIRM_ATTEMPTS - waiting.attempts} tries left.`,
            );
          }
          if (waiting.hash !== hash) {
            return yield* fail(
              `The request for ${name} covers ${waiting.hash}, not the ${hash} you are confirming: the file changed since it was asked for. Ask the agent to request it again.`,
            );
          }
        }
        const current = yield* collect(directory, name);
        if (!("bundle" in current)) return yield* fail(current.problem);
        if (current.bundle.hash !== hash) {
          return yield* fail(
            `${name} is now ${current.bundle.hash}, not the ${hash} that was reviewed. Read it again and approve the hash it has now.`,
          );
        }
        // Spent before it is written, so a second confirmation of the same request finds none. A
        // request for another bundle of the file stays: what a person read is not what it covers.
        // Only the request that was read is taken: one that replaced it while the file was being
        // read stays, and a confirmation whose request was already spent writes nothing.
        const covered =
          waiting !== null && waiting.hash === hash ? yield* withdraw(name, waiting.code) : null;
        if (code !== undefined && covered === null) {
          return yield* fail(
            `The request for ${name} with code ${code} was spent or replaced while it was being confirmed. Read the request that is waiting now.`,
          );
        }
        const spent = code === undefined ? null : covered;
        const at = DateTime.formatIso(yield* DateTime.now);
        const stored = yield* encodeBundle(current.bundle.files).pipe(Effect.orDie);
        const nonce = Base64Url.encode(yield* random.randomBytes(16).pipe(Effect.orDie));
        const mac = yield* macPayload(keyOf(name), hash, stored, nonce).pipe(
          Effect.flatMap((payload) => signer.sign(payload)),
          Effect.map((signature) => `${nonce}.${signature}`),
          Effect.mapError(
            (cause) =>
              new HoustonWorkflowApprovalError({
                message: `The approval of ${name} was not recorded: the secret store could not give the signing key. ${cause.message}`,
              }),
          ),
        );
        yield* sql`
          INSERT INTO houston_workflow_approvals (file_name, bundle_hash, bundle_json, bundle_mac, approved_at)
          VALUES (${keyOf(name)}, ${hash}, ${stored}, ${mac}, ${at})
          ON CONFLICT (file_name) DO UPDATE SET
            bundle_hash = excluded.bundle_hash,
            bundle_json = excluded.bundle_json,
            bundle_mac = excluded.bundle_mac,
            approved_at = excluded.approved_at
        `.pipe(Effect.orDie);
        yield* sql`DELETE FROM houston_workflow_revoked WHERE file_name = ${keyOf(name)}`.pipe(
          Effect.orDie,
        );
        // Confirmed without its code, the request is dropped unstarted: the person did not read
        // what it asked to start, and its thread is told so.
        if (covered !== null && spent === null) yield* endRequest(covered, "approved_in_settings");
        yield* announce;
        return spent === null ? null : { requestedBy: spent.requestedBy, thenStart: spent.start };
      }),
      deny: Effect.fn("WorkflowApprovals.deny")(function* (name, code) {
        const withdrawn = yield* withdraw(name, code);
        if (withdrawn === null) return false;
        yield* endRequest(withdrawn, "denied");
        yield* announce;
        return true;
      }),
      setEnabled: Effect.fn("WorkflowApprovals.setEnabled")(function* (name, enabled) {
        yield* (
          enabled
            ? sql`DELETE FROM houston_workflow_disabled WHERE file_name = ${keyOf(name)}`
            : sql`INSERT OR IGNORE INTO houston_workflow_disabled (file_name) VALUES (${keyOf(name)})`
        ).pipe(Effect.orDie);
        yield* announce;
      }),
      changes: Stream.fromPubSub(changed),
      ended: Stream.fromPubSub(endings),
      revoke: Effect.fn("WorkflowApprovals.revoke")(function* (name, options) {
        const withdrawn = yield* withdraw(name);
        const rows = yield* sql`
          DELETE FROM houston_workflow_approvals WHERE file_name = ${keyOf(name)} RETURNING file_name
        `.pipe(Effect.orDie);
        if (withdrawn !== null) yield* endRequest(withdrawn, "revoked");
        const had = rows.length > 0 || withdrawn !== null;
        if (options?.record === true && rows.length > 0) {
          yield* sql`
            INSERT OR REPLACE INTO houston_workflow_revoked (file_name, revoked_at)
            VALUES (${keyOf(name)}, ${DateTime.formatIso(yield* DateTime.now)})
          `.pipe(Effect.orDie);
        } else if (options?.record !== true) {
          // A file made again under this name is not one that was approved or revoked.
          yield* sql`DELETE FROM houston_workflow_revoked WHERE file_name = ${keyOf(name)}`.pipe(
            Effect.orDie,
          );
          yield* sql`DELETE FROM houston_workflow_disabled WHERE file_name = ${keyOf(name)}`.pipe(
            Effect.orDie,
          );
        }
        if (had) yield* announce;
        return had;
      }),
    });
  }),
);
