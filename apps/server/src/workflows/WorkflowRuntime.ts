// Workflows in the running server: every file in one folder defines some, and the folder can
// change while the server runs. A file that loads replaces what it defined before; one that does
// not keeps its last good version running. With no definitions there is no engine, unless runs
// from before are kept: then one with nothing registered serves their history.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import type {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowApprovalResult,
  HoustonWorkflowApprovals,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionFiles,
  WorkflowDefinitionProblem,
} from "@houston-app/contracts";
import { HoustonWorkflowApprovalError } from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { watchDirectoryPath } from "../watchDirectoryReplacements.ts";
import { engineTag, text, type WorkflowDefinition } from "./workflow.ts";
import type * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowAgentThreads from "./WorkflowAgentThreads.ts";
import * as Approvals from "../houston/workflows/approvals.ts";
import * as BundleLoader from "../houston/workflows/bundleLoader.ts";
import * as HookTokens from "../houston/workflows/hookTokens.ts";
import * as LiveWorkflowHouston from "../houston/workflows/liveHouston.ts";
import { unlistedPermissions } from "../houston/workflows/permissions.ts";
import { MergeQueueLink, makeMergeQueueLink } from "../houston/workflows/liveMergeQueue.ts";
import { guardForge, guardWebhooks } from "../houston/workflows/switches.ts";
import * as WorkflowForge from "./WorkflowForge.ts";
import * as Workflows from "./Workflows.ts";

/** A folder of definition files, or one file, in place of the folder in the Houston base directory. */
const definitionsOverride = Config.String("HOUSTON_WORKFLOWS").pipe(Config.option);

/** The folder this server reads workflow files from, and whether it was pointed at one file. */
export const definitionsFolder = Effect.gen(function* () {
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const target = path.resolve(
    Option.getOrElse(yield* definitionsOverride, () => config.workflowsDir),
  );
  const single = DEFINITION_FILE.test(path.basename(target));
  return { directory: single ? path.dirname(target) : target, single };
});

// An editor saves in several writes, and a save from here is followed by its own file event.
const RELOAD_SETTLE = "300 millis";
// How often the folder is looked at again with nothing to prompt it: a change held back by
// unfinished runs or an engine that did not start goes in once they clear, and an approval the
// CLI recorded in the database, which no file event follows, is taken in.
const HELD_RETRY = "15 seconds";
// A folder that could not be listed is looked at again, since no file event may follow.
const LIST_RETRY = "30 seconds";
// A leading dot is how a file is kept out: a draft being checked, an editor's swap file.
// One name in the folder, never a path: the name is also the key a save and a removal go by.
const DEFINITION_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;
const NAMING =
  "Name the file with letters, digits, dashes, underscores and dots, ending in .ts: for example release.ts.";

export class WorkflowDefinitionsLoadError extends Schema.TaggedError<WorkflowDefinitionsLoadError>()(
  "WorkflowDefinitionsLoadError",
  { module: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not load workflow definitions from ${this.module}.`;
  }
}

/** The definition files of this server, for a person to read and change. */
export class WorkflowDefinitions extends Context.Service<
  WorkflowDefinitions,
  {
    /** The files as they are on disk now, with what is wrong with them. */
    readonly read: Effect.Effect<WorkflowDefinitionFiles>;
    /**
     * Verify `source` as the file `name`, and when nothing is wrong write it and run it from now
     * on. A file that was written can still fail to run, and then says why.
     */
    readonly save: (name: string, source: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    /** Take a file away, unless runs still need what it defines. */
    readonly remove: (name: string) => Effect.Effect<WorkflowDefinitionChangeResult>;
    /** Where each file stands with the person who owns this machine. */
    readonly approvals: Effect.Effect<HoustonWorkflowApprovals>;
    /** One file as it is on disk and as it was approved. */
    readonly approvalDetail: (
      name: string,
    ) => Effect.Effect<HoustonWorkflowApprovalDetail, HoustonWorkflowApprovalError>;
    /**
     * Ask for the approval of `name` as the bundle `hash` names. Approves nothing: a person
     * confirms. `origin` says in which thread the app shows the request, and what to start once
     * a person approves it.
     */
    readonly requestApproval: (
      name: string,
      hash: string,
      origin?: Approvals.RequestOrigin,
    ) => Effect.Effect<HoustonWorkflowApprovalRequested, HoustonWorkflowApprovalError>;
    /**
     * A person's confirmation: approves the bundle `hash` names, and runs it from now on. With a
     * `code`, it is the code of a request; without, the person confirmed what they read in the app.
     * `spent` is the request this confirmed, for what it asked to start.
     */
    readonly approve: (
      name: string,
      hash: string,
      code: string | undefined,
    ) => Effect.Effect<
      HoustonWorkflowApprovalResult & { readonly spent: Approvals.SpentRequest | null },
      HoustonWorkflowApprovalError
    >;
    /**
     * Drop the request for `name`; the file keeps whatever approval it had. With `code`, only
     * that request: a newer one for the file stays.
     */
    readonly deny: (name: string, code?: string) => Effect.Effect<HoustonWorkflowApprovalResult>;
    /** Switch a file off or on without touching its approval. Off, nothing of it loads or starts. */
    readonly setEnabled: (
      name: string,
      enabled: boolean,
    ) => Effect.Effect<HoustonWorkflowApprovalResult, HoustonWorkflowApprovalError>;
    /** Stop running `name` once its unfinished runs end, until it is approved again. */
    readonly revoke: (name: string) => Effect.Effect<HoustonWorkflowApprovalResult>;
    /** Where each file stands, now and again whenever a file, an approval or a request changes. */
    readonly approvalsWatch: Stream.Stream<HoustonWorkflowApprovals>;
    /** Requests that ended without their code being confirmed: expired, denied, withdrawn or dropped. */
    readonly requestsEnded: Stream.Stream<Approvals.EndedRequest>;
  }
>()("@houston-app/cli/workflows/WorkflowRuntime/WorkflowDefinitions") {}

const isDefinition = (value: unknown): value is WorkflowDefinition =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WorkflowDefinition).name === "string" &&
  typeof (value as WorkflowDefinition).version === "number" &&
  typeof (value as WorkflowDefinition).body === "function" &&
  // The engine walks these at start, and a file can export an object that only looks like one.
  Array.isArray((value as WorkflowDefinition).triggers) &&
  Array.isArray((value as WorkflowDefinition).resumeAfter) &&
  typeof (value as WorkflowDefinition).asks === "object" &&
  (value as WorkflowDefinition).asks !== null;

// The API is handed to a file as globals, which the whole process shares, so files load one at
// a time. A load that was given up on still runs, so `Houston.workflow` registers with the load whose
// code calls it, and with none once that load is over.
const loading = Semaphore.makeUnsafe(1);
// A file whose top-level code never settles would otherwise hold every later load. Real time,
// since importing a module is.
const LOAD_DEADLINE_MS = 20_000;

interface Evaluation {
  readonly registered: Array<unknown>;
  open: boolean;
}
const evaluating = new NodeAsyncHooks.AsyncLocalStorage<Evaluation>();
// Counts loads across runtimes: one started again would otherwise get back the modules of the last.
let loads = 0;

// A load's `?n` reaches only the file itself, so a file it imports would keep its first version.
// Packages keep theirs: they do not change while the server runs.
let reloadingImports: NodeModule.ModuleHooks | undefined;
const STACK_POSITION = /^(\?\d+)?:\d+/;
const STACK_LINE = /^(?:\?\d+)?:(\d+)/;
const PATH_SEPARATOR = /[\\/]/;
const DEFINITION_CANDIDATE = /^[^.].*\.(ts|mts|js|mjs)$/;

/**
 * Hooks that serve approved code from memory (see `bundleLoader.ts`): a bundle's files import only
 * the files signed with it or Node built-ins, and their text never comes from the disk. Any other
 * module is passed through after one prefix test. Installed with the first load.
 */
const installHooks = () => {
  if (typeof NodeModule.registerHooks !== "function") {
    throw new Error(
      `Workflows need Node's module.registerHooks, which this Node ${process.version} does not have. Use Node 22.15, 23.5 or newer (this server requires ${"^22.16 || ^23.11 || >=24.10"}).`,
    );
  }
  reloadingImports ??= NodeModule.registerHooks({
    resolve(specifier, context, next) {
      const parentUrl = context.parentURL;
      const parent = parentUrl === undefined ? undefined : BundleLoader.pathOfUrl(parentUrl);
      const directory = parent === undefined ? undefined : BundleLoader.bundleOf(parent);
      if (directory === undefined) {
        // The runtime asking for an approved entry by its address; any other parent is not ours.
        const entry = specifier.startsWith("file:") ? BundleLoader.pathOfUrl(specifier) : undefined;
        if (entry !== undefined && BundleLoader.bundleOf(entry) !== undefined) {
          return { url: specifier, shortCircuit: true };
        }
        return next(specifier, context);
      }
      const load = BundleLoader.RELOAD_SUFFIX.exec(parentUrl!)?.[0] ?? "";
      const target = BundleLoader.resolveWithin(directory, parent!, specifier);
      if (target.kind === "builtin") return next(specifier, context);
      return {
        url: NodeURL.pathToFileURL(target.path).href + load,
        format: target.path.endsWith(".json") ? "json" : "module",
        shortCircuit: true,
      };
    },
    load(url, context, next) {
      const file = BundleLoader.pathOfUrl(url);
      const served =
        file === undefined ? undefined : BundleLoader.sourceOf(file, BundleLoader.stripTypes);
      if (served === undefined) return next(url, context);
      return { format: served.format, source: served.source, shortCircuit: true };
    },
  });
};

/** Takes the hooks away, so with workflows off the module loader is Node's own again. */
const removeHooks = () => {
  reloadingImports?.deregister();
  reloadingImports = undefined;
  BundleLoader.clearBundles();
};

const within = <A>(work: Promise<A>, ms: number): Promise<A | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    // @effect-diagnostics-next-line globalTimers:off -- an import runs on real time, not a test clock.
    timer = setTimeout(resolve, ms, undefined);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/**
 * The tables and functions of the authoring API, frozen one level deep so an approved file cannot
 * replace them by assignment. Class instances such as schemas are left alone. This does not stop
 * `Object.prototype` pollution: without isolation, approved code can change what everything inherits.
 */
export const freezeMembers = <A extends Record<string, unknown>>(api: A): A => {
  for (const member of Object.values(api)) {
    if (typeof member === "function") Object.freeze(member);
    else if (
      typeof member === "object" &&
      member !== null &&
      Object.getPrototypeOf(member) === Object.prototype
    ) {
      Object.freeze(member);
    }
  }
  return api;
};

/**
 * The authoring globals, defined once and read-only: a file cannot replace what the next file
 * sees. `workflow` registers with the load whose code calls it, and with none once that load is
 * over. `T3` is the same object as `Houston`, for files written against the upstream name.
 */
const defineGlobals = async () => {
  if (Object.getOwnPropertyDescriptor(globalThis, "Houston")?.configurable === false) return;
  const api = await import("./api.ts");
  const { Duration, Effect: effect, Option: option, Schedule, Schema: schema, ...authoring } = api;
  const workflow = ((...input: Parameters<typeof api.workflow>) => {
    const current = evaluating.getStore();
    if (current === undefined || !current.open) {
      throw new Error(
        "Houston.workflow was called after its file finished loading. Call it at the top of the file.",
      );
    }
    const definition = api.workflow(...input);
    current.registered.push(definition);
    return definition;
  }) as typeof api.workflow;
  const houston = Object.freeze({ ...freezeMembers(authoring), workflow });
  const values: Record<string, unknown> = {
    Houston: houston,
    T3: houston,
    Effect: effect,
    Schema: schema,
    Option: option,
    Duration,
    Schedule,
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, {
      value,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
};

/**
 * How a module address is imported. Node's own `import()` by default: its loader runs the hooks
 * that serve approved code from memory. A test that runs under a module runner, which loads files
 * its own way, hands in another.
 */
export type ModuleImporter = (url: string) => Promise<unknown>;
const importWithNode: ModuleImporter = (url) => import(url);

const evaluate = async (
  url: string,
  evaluation: Evaluation,
  importModule: ModuleImporter,
): Promise<ReadonlyArray<unknown>> => {
  await defineGlobals();
  const loaded = (await evaluating.run(evaluation, () => importModule(url))) as {
    readonly default?: unknown;
    "module.exports"?: unknown;
  };
  // A file with no `import` or `export` loads as CommonJS, whose default is its `module.exports`:
  // an empty object unless the file set one, which says nothing about what it defines.
  const commonJs = "module.exports" in loaded;
  const exported =
    commonJs &&
    typeof loaded.default === "object" &&
    loaded.default !== null &&
    !Array.isArray(loaded.default) &&
    Object.keys(loaded.default).length === 0
      ? undefined
      : loaded.default;
  // One workflow exported by itself is as good as a list of one.
  const listed =
    exported === undefined
      ? []
      : Array.isArray(exported)
        ? exported
        : isDefinition(exported)
          ? [exported]
          : undefined;
  if (listed === undefined) {
    throw new Error(
      "The default export is not a workflow or a list of them. Call Houston.workflow(…), or export what it returned.",
    );
  }
  return [...new Set([...evaluation.registered, ...listed])];
};

/**
 * The workflows a file defines: every `Houston.workflow(…)` it calls, and any list it exports.
 * `load` tells one loading from the next, since Node keeps a module by its address. `module` is the
 * path the approved bundle's entry is registered under (see `bundleLoader.ts`).
 */
export const loadDefinitions = Effect.fn("WorkflowRuntime.loadDefinitions")(function* (
  module: string,
  load = 0,
  deadlineMs = LOAD_DEADLINE_MS,
  importModule: ModuleImporter = importWithNode,
) {
  const path = yield* Path.Path;
  const file = path.resolve(module);
  const url = NodeURL.pathToFileURL(file).href + (load === 0 ? "" : `?${load}`);
  const definitions = yield* Effect.tryPromise({
    try: () => {
      const evaluation: Evaluation = { registered: [], open: true };
      installHooks();
      return within(evaluate(url, evaluation, importModule), deadlineMs).finally(() => {
        evaluation.open = false;
      });
    },
    catch: (cause) => new WorkflowDefinitionsLoadError({ module, cause }),
  }).pipe(loading.withPermits(1));
  if (definitions === undefined) {
    return yield* new WorkflowDefinitionsLoadError({
      module,
      cause: `It did not finish loading within ${deadlineMs / 1000} seconds. Something at the top of the file waits for good.`,
    });
  }
  if (!definitions.every(isDefinition)) {
    return yield* new WorkflowDefinitionsLoadError({
      module,
      cause:
        "Something it exports is not a workflow. Export only what `Houston.workflow` returned.",
    });
  }
  return definitions;
});

/** What a load error says, with the line of `file` it points at when it names one. */
const loadProblem = (
  error: WorkflowDefinitionsLoadError,
  loadedFrom: string,
  file: string,
): WorkflowDefinitionProblem => {
  const cause = error.cause;
  const stack = cause instanceof Error ? (cause.stack ?? "") : "";
  const name = loadedFrom.split(PATH_SEPARATOR).at(-1) ?? loadedFrom;
  // Node names the place as `file:///…/name.ts:12` or `…/name.ts:12:5`, with a `?n` when reloaded.
  const at = stack.split(name).find((rest) => STACK_POSITION.test(rest));
  const line = at === undefined ? undefined : Number(STACK_LINE.exec(at)?.[1]);
  return { message: text(cause), file, ...(line === undefined ? {} : { line }) };
};

/**
 * What is wrong between files that each loaded, given the runs that have not ended, with the
 * files that could each be the cause.
 */
const definitionProblems = (
  files: ReadonlyArray<{
    readonly name: string;
    readonly definitions: ReadonlyArray<WorkflowDefinition>;
  }>,
  unfinished: ReadonlyArray<{ readonly workflow: string; readonly version: number }>,
  before: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>> = new Map(),
): ReadonlyArray<{
  readonly problem: WorkflowDefinitionProblem;
  readonly files: ReadonlyArray<string>;
  readonly clash: boolean;
}> => {
  const where = new Map<string, Array<string>>();
  for (const file of files) {
    for (const definition of file.definitions) {
      where.set(engineTag(definition), [...(where.get(engineTag(definition)) ?? []), file.name]);
    }
  }
  const waiting = new Map<string, number>();
  for (const run of unfinished) {
    const tag = engineTag({ name: run.workflow, version: run.version });
    if (!where.has(tag)) waiting.set(tag, (waiting.get(tag) ?? 0) + 1);
  }
  return [
    ...[...where]
      .filter(([, names]) => names.length > 1)
      .map(([tag, names]) => ({
        problem: {
          message: `${tag} is defined twice, in ${[...new Set(names)].join(" and ")}. A workflow's name and version name one body.`,
        },
        files: [...new Set(names)],
        clash: true,
      })),
    ...[...waiting].map(([tag, runs]) => ({
      problem: {
        message: `${tag} is no longer defined, and ${runs} of its runs ${runs === 1 ? "has" : "have"} not ended. It starts no new runs, and keeps that version only until they end; cancel them to drop it sooner.`,
      },
      files: [...before]
        .filter(([, definitions]) =>
          definitions.some((definition) => engineTag(definition) === tag),
        )
        .map(([name]) => name),
      clash: false,
    })),
  ];
};

/**
 * `engine` gives the layer that runs a set of definitions. It is asked for only once there is
 * something to run or `kept` says there are runs to read, since the engine's modules are not worth
 * loading for nothing. `where` is the folder of definition files, or one file.
 */
export const make = Effect.fn("WorkflowRuntime.make")(function* <E, R>(
  engine: Effect.Effect<
    (definitions: ReadonlyArray<WorkflowDefinition>) => Layer.Layer<Workflows.Workflows, E, R>
  >,
  where: string,
  kept: Effect.Effect<boolean>,
  approvals: Approvals.WorkflowApprovals["Service"],
  importModule?: ModuleImporter,
) {
  // Hooks stay for as long as this runtime runs; with workflows off the module loader is Node's.
  yield* Effect.addFinalizer(() => Effect.sync(removeHooks));
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const directory = single ? path.dirname(target) : target;
  yield* Effect.ignore(fileSystem.makeDirectory(directory, { recursive: true }));
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<R | Path.Path>();

  // One reload at a time, and callers during one wait for the engine that comes out of it.
  const lock = yield* Semaphore.make(1);
  let ready = Deferred.makeUnsafe<Workflows.Workflows["Service"]>();
  let engineScope: Scope.Closeable | undefined;
  let running: ReadonlyArray<WorkflowDefinition> = [];
  let imported = false;
  /** The approved bundle each file was last loaded from, so one that did not change is not loaded again. */
  const seen = new Map<string, string | null>();
  /** Files that are not approved as they are on disk, and what the person has to do. */
  const awaiting = new Map<string, WorkflowDefinitionProblem>();
  /** The last version of each file that loaded, which runs while a newer one does not. */
  const good = new Map<string, ReadonlyArray<WorkflowDefinition>>();
  /** Files that loaded or went away since, kept apart until the change as a whole is taken. */
  const pending = new Map<string, ReadonlyArray<WorkflowDefinition> | null>();
  const broken = new Map<string, WorkflowDefinitionProblem>();
  /** Files whose change clashes with another file or drops what a run needs, and why. */
  const held = new Map<string, Array<WorkflowDefinitionProblem>>();
  let between: ReadonlyArray<WorkflowDefinitionProblem> = [];
  /** Code files in the folder that are not loaded because of their name. */
  let misnamed: ReadonlyArray<WorkflowDefinitionProblem> = [];
  let retrying = false;
  let unstarted = false;
  const state = yield* SubscriptionRef.make<{ revision: number; problem: string | null }>({
    revision: 0,
    problem: null,
  });
  const told = (problem: WorkflowDefinitionProblem) =>
    problem.file === undefined ? problem.message : `${problem.file}: ${problem.message}`;
  const unapprovedNote = (
    name: string,
    inspected: Approvals.Inspection,
  ): WorkflowDefinitionProblem | undefined => {
    const why = inspected.problem === null ? "" : ` ${inspected.problem}`;
    const hash = inspected.hash === null ? "" : ` Its hash is ${inspected.hash}.`;
    const line = inspected.problemLine === null ? {} : { line: inspected.problemLine };
    if (!inspected.enabled) {
      return { file: name, ...line, message: `It is switched off, so nothing of it runs.${why}` };
    }
    if (inspected.state === "approved") return undefined;
    return {
      file: name,
      ...line,
      message:
        inspected.state === "pending"
          ? `It has not run: it waits for your approval.${hash}${why}`
          : inspected.state === "revoked"
            ? `Its approval was taken away, so it does not run. Approving it again runs it.${hash}${why}`
            : `It changed since it was approved, so the approved version still runs. Approving the new one replaces it.${hash}${why}`,
    };
  };
  const report = Effect.suspend(() => {
    const problems = [
      ...broken.values(),
      ...awaiting.values(),
      ...[...held.values()].flat(),
      ...misnamed,
      ...between,
    ];
    return SubscriptionRef.update(state, (current) => ({
      revision: current.revision + 1,
      problem: problems.length === 0 ? null : problems.map(told).join("\n"),
    }));
  });

  const directoryMissing = yield* Ref.make(false);
  /** Every name in the folder, or the one file. */
  const entries = Effect.gen(function* () {
    // A folder that is not there yet is empty. One that cannot be read just now is not: it
    // fails, and what was loaded stays.
    if (!(yield* fileSystem.exists(directory))) {
      yield* Ref.set(directoryMissing, true);
      return [];
    }
    if (single) {
      return (yield* fileSystem.exists(target)) ? [path.basename(target)] : [];
    }
    return (yield* fileSystem.readDirectory(directory)).toSorted();
  });
  const definitionNames = (all: ReadonlyArray<string>) =>
    all.filter((entry) => DEFINITION_FILE.test(entry));
  const names = Effect.map(entries, definitionNames);

  /** A fresh engine for these definitions in its own scope, or the failure that stopped it. */
  const build = Effect.fn("WorkflowRuntime.build")(function* (
    definitions: ReadonlyArray<WorkflowDefinition>,
  ) {
    const scope = yield* Scope.fork(outer);
    const layerEngine = yield* engine;
    imported = true;
    const built = yield* Effect.suspend(() =>
      Layer.buildWithScope(layerEngine(definitions), scope),
    ).pipe(Effect.provideContext(services), Effect.exit);
    if (Exit.isFailure(built)) yield* Scope.close(scope, Exit.void);
    else engineScope = scope;
    return built;
  });

  const boot = Effect.fn("WorkflowRuntime.boot")(
    function* (definitions: ReadonlyArray<WorkflowDefinition>) {
      const next = Deferred.makeUnsafe<Workflows.Workflows["Service"]>();
      ready = next;
      const previous = running;
      if (engineScope !== undefined) yield* Scope.close(engineScope, Exit.void);
      engineScope = undefined;
      running = [];
      if (definitions.length === 0 && !imported && !(yield* kept)) {
        yield* Deferred.succeed(next, Workflows.disabled);
        return null;
      }
      const built = yield* build(definitions);
      if (Exit.isSuccess(built)) {
        running = definitions;
        yield* Deferred.succeed(next, Context.get(built.value, Workflows.Workflows));
        if (definitions.length > 0) {
          yield* Effect.logInfo("Workflows registered", {
            directory,
            workflows: definitions.map(engineTag),
          });
        }
        return null;
      }
      // What ran before comes back, so definitions that cannot start take nothing down.
      const restored = yield* build(previous);
      if (Exit.isSuccess(restored)) {
        running = previous;
        yield* Deferred.succeed(next, Context.get(restored.value, Workflows.Workflows));
      } else {
        // Nobody may be left waiting on an engine that never came up.
        yield* Deferred.succeed(next, Workflows.disabled);
      }
      return `The workflow engine did not start: ${text(Cause.squash(built.cause))}`;
    },
    // Once `ready` is replaced it must be settled, or every caller waits on it for good.
    Effect.uninterruptible,
  );

  // With no engine up no run can move, so the runs last seen still need their versions.
  let lastUnfinished: Effect.Success<Workflows.Workflows["Service"]["unfinished"]> = [];
  const unfinished = Effect.suspend(() =>
    running.length === 0
      ? Effect.succeed(lastUnfinished)
      : Effect.flatMap(Deferred.await(ready), (service) => service.unfinished).pipe(
          Effect.tap((runs) =>
            Effect.sync(() => {
              lastUnfinished = runs;
            }),
          ),
        ),
  );
  /** The workflows the file at `from` defines, or what is wrong with it as the file `name`. */
  const load = Effect.fn("WorkflowRuntime.load")(function* (from: string, name: string) {
    const load = ++loads;
    const definitions = yield* loadDefinitions(from, load, LOAD_DEADLINE_MS, importModule).pipe(
      Effect.provideContext(services),
      Effect.result,
    );
    if (definitions._tag === "Failure") {
      return { problem: loadProblem(definitions.failure, from, name) } as const;
    }
    // Alone and with no runs to keep, a file can only be wrong by defining a version twice.
    const twice = definitionProblems([{ name, definitions: definitions.success }], [])[0];
    return twice === undefined
      ? ({ definitions: definitions.success } as const)
      : ({ problem: { ...twice.problem, file: name } } as const);
  });
  /** What would run with these files, in the folder's order. */
  const gathered = (files: ReadonlyMap<string, ReadonlyArray<WorkflowDefinition>>) =>
    [...files]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([name, definitions]) => ({ name, definitions }));

  // Set once `reload` exists, which it schedules again; the indirection keeps its type inferred.
  let retryLater: Effect.Effect<void> = Effect.void;
  /** Take in what changed in the folder, and run the result unless something is wrong with it. */
  const reload = Effect.fn("WorkflowRuntime.reload")(function* () {
    const listed = yield* Effect.option(entries);
    if (Option.isNone(listed)) {
      yield* Effect.logWarning(
        "The workflows folder could not be read; its workflows stay as they are",
      );
      yield* retryLater;
      return false;
    }
    const present = definitionNames(listed.value);
    // A leading dot keeps a file out on purpose; any other code file left out is a surprise.
    const wasMisnamed = misnamed;
    misnamed = listed.value
      .filter((entry) => DEFINITION_CANDIDATE.test(entry) && !DEFINITION_FILE.test(entry))
      .map((entry) => ({ message: `It is not loaded. ${NAMING}`, file: entry }));
    const renamed =
      misnamed.map((problem) => problem.file).join("/") !==
      wasMisnamed.map((problem) => problem.file).join("/");
    let changed = false;
    for (const problem of misnamed) {
      if (!wasMisnamed.some((known) => known.file === problem.file)) {
        yield* Effect.logWarning(
          "A file in the workflows folder is not loaded because of its name",
          problem,
        );
      }
    }
    let noted = false;
    for (const name of present) {
      const inspected = yield* approvals.inspect(directory, name);
      const note = unapprovedNote(name, inspected);
      if (told(note ?? { message: "" }) !== told(awaiting.get(name) ?? { message: "" })) {
        if (note === undefined) awaiting.delete(name);
        else awaiting.set(name, note);
        noted = true;
      }
      // A file switched off loads as one that is not approved: its approval waits, untouched.
      const runsHash = inspected.enabled ? inspected.approvedHash : null;
      const runsEntry = inspected.enabled ? inspected.entry : null;
      const before = seen.get(name) ?? null;
      seen.set(name, runsHash);
      if (before === runsHash) continue;
      changed = true;
      if (runsEntry === null) {
        // Nothing approved: whatever the file defined before stops with this change.
        if (good.has(name) || pending.has(name)) pending.set(name, null);
        broken.delete(name);
        continue;
      }
      const loaded = yield* load(runsEntry, name);
      if (loaded.definitions === undefined) {
        broken.set(name, loaded.problem);
        pending.delete(name);
        yield* Effect.logWarning("A workflow definitions file was not loaded", loaded.problem);
        continue;
      }
      const unlisted = loaded.definitions.flatMap((definition) => {
        const extra = unlistedPermissions(
          definition.permissions,
          inspected.approvedPermissions ?? [],
        );
        return extra.length === 0
          ? []
          : [`workflow "${definition.name}" declares ${extra.join(", ")}`];
      });
      if (unlisted.length > 0) {
        const listed = inspected.approvedPermissions ?? [];
        const problem = {
          message: `It is not loaded: ${unlisted.join("; ")}, which the approval view did not list for this file (it listed ${listed.length === 0 ? "no permissions" : listed.join(", ")}). Spell permissions as plain literals in the workflow(…) call, as in permissions: { threads: "send" }, and approve the file again.`,
          file: name,
        };
        broken.set(name, problem);
        pending.delete(name);
        yield* Effect.logWarning("A workflow definitions file was not loaded", problem);
        continue;
      }
      broken.delete(name);
      pending.set(name, loaded.definitions);
    }
    for (const name of [...seen.keys()].filter((known) => !present.includes(known))) {
      seen.delete(name);
      pending.set(name, null);
      broken.delete(name);
      if (awaiting.delete(name)) noted = true;
      changed = true;
    }
    // Asked again while something stands between files: the runs that held a version may be over.
    if (!changed && between.length === 0 && held.size === 0) {
      if (renamed || noted) yield* report;
      return true;
    }
    const runs = yield* unfinished;
    // A change that clashes is held back like a file that does not load: that file keeps its last
    // good version, a new one stays out, and every other change is taken.
    held.clear();
    let next = new Map(good);
    let problems: ReturnType<typeof definitionProblems> = [];
    let blamed = true;
    while (blamed) {
      blamed = false;
      next = new Map(good);
      for (const [name, definitions] of pending) {
        if (held.has(name)) continue;
        if (definitions === null) next.delete(name);
        else next.set(name, definitions);
      }
      problems = definitionProblems(gathered(next), runs, good);
      for (const { problem, files: involved, clash } of problems) {
        const changing = involved.filter((name) => pending.has(name) && !held.has(name));
        // Between new files that define the same workflow, the first in the folder's order stays.
        const culprits =
          clash && changing.length === involved.length ? changing.slice(1) : changing;
        for (const name of culprits) {
          held.set(name, [...(held.get(name) ?? []), { ...problem, file: name }]);
          blamed = true;
        }
      }
    }
    // A file taken away (revoked, deleted) while its runs go on keeps its workflows only for those
    // runs: they start nothing new, by trigger or by hand, from the moment this engine is up.
    let newlyDraining = false;
    for (const name of held.keys()) {
      const kept = next.get(name);
      if (pending.get(name) !== null || kept === undefined) continue;
      if (kept.every((definition) => definition.draining === true)) continue;
      next.set(
        name,
        kept.map((definition) =>
          definition.draining === true
            ? definition
            : { ...definition, triggers: [], draining: true },
        ),
      );
      newlyDraining = true;
    }
    if (held.size > 0) {
      yield* Effect.logWarning("Some workflow definition changes were not taken", {
        problems: [...held.values()].flat(),
      });
    }
    // What is left was so before any of these changes, so it holds none of them back.
    const standing = problems.map((entry) => entry.problem);
    if (standing.length > 0) {
      yield* Effect.logWarning("Workflow definitions have problems", { problems: standing });
    }
    const taking = [...pending.keys()].filter((name) => !held.has(name));
    // An engine that did not start is tried again, as the runs it tripped on may have ended.
    if (taking.length === 0 && !unstarted && !newlyDraining) {
      between = standing;
      yield* report;
      return true;
    }
    const failed = yield* boot(gathered(next).flatMap((file) => file.definitions));
    unstarted = failed !== null;
    // Kept pending until an engine runs them, so a retry still checks them against the runs of
    // the definitions that came back.
    if (failed === null) {
      good.clear();
      for (const [name, definitions] of next) good.set(name, definitions);
      for (const name of taking) pending.delete(name);
    }
    between = failed === null ? standing : [...standing, { message: failed }];
    yield* report;
    return true;
  });

  retryLater = Effect.suspend(() => {
    if (retrying) return Effect.void;
    retrying = true;
    return Effect.suspend(() => {
      retrying = false;
      return lock.withPermits(1)(reload());
    }).pipe(
      Effect.delay(LIST_RETRY),
      Effect.catchCause((cause) =>
        Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
      ),
      Effect.forkIn(outer),
      Effect.asVoid,
    );
  });

  yield* lock.withPermits(1)(reload());
  // No file defines anything yet, though runs kept from before may still be read.
  if (!(yield* Deferred.isDone(ready))) yield* boot([]);

  // The folder, not a file: an editor that saves by renaming replaces the file it was watching.
  // Its subfolders too, where shared helpers live, so a helper edit alone reaches the rescan.
  // A watch that fails ends; `watchDirectoryPath` opens it again, and its first event rescans
  // for edits made while nothing was watching.
  const watchFolder = Stream.unwrap(
    Effect.gen(function* () {
      const watching = yield* Deferred.make<void>();
      const onReady = () => Deferred.doneUnsafe(watching, Exit.void);
      return Stream.merge(
        fileSystem.watch(directory, { onReady, recursive: !single }).pipe(Stream.as(undefined)),
        Stream.fromEffect(Deferred.await(watching)),
        { haltStrategy: "left" },
      );
    }),
  ).pipe(
    Stream.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Stream.empty
        : Stream.fromEffectDrain(
            Effect.logWarning(
              "Workflow definitions are not watched for changes",
              Cause.pretty(cause),
            ),
          ),
    ),
  );
  yield* watchDirectoryPath(directory, watchFolder, Ref.getAndSet(directoryMissing, false)).pipe(
    Stream.debounce(RELOAD_SETTLE),
    Stream.runForEach(() =>
      lock
        .withPermits(1)(reload())
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
          ),
        ),
    ),
    Effect.forkIn(outer),
  );

  yield* Effect.sleep(HELD_RETRY).pipe(
    Effect.andThen(Effect.suspend(() => lock.withPermits(1)(reload()))),
    Effect.catchCause((cause) =>
      Effect.logWarning("Reloading workflow definitions failed", Cause.pretty(cause)),
    ),
    Effect.forever,
    Effect.forkIn(outer),
  );

  const current = Effect.suspend(() => Deferred.await(ready));
  // A watcher outlives the engine it began on: each reload hands it the next one's stream.
  const followed = <A>(pick: (service: Workflows.Workflows["Service"]) => Stream.Stream<A>) =>
    SubscriptionRef.changes(state).pipe(
      Stream.switchMap((at) =>
        Stream.unwrap(Effect.map(current, pick)).pipe(Stream.map((value) => [value, at] as const)),
      ),
    );
  const service = Workflows.Workflows.of({
    start: Effect.fn("Workflows.start")(function* (...input) {
      return yield* (yield* current).start(...input);
    }),
    signal: Effect.fn("Workflows.signal")(function* (...input) {
      return yield* (yield* current).signal(...input);
    }),
    answer: Effect.fn("Workflows.answer")(function* (...input) {
      return yield* (yield* current).answer(...input);
    }),
    resume: Effect.fn("Workflows.resume")(function* (...input) {
      return yield* (yield* current).resume(...input);
    }),
    cancel: Effect.fn("Workflows.cancel")(function* (...input) {
      return yield* (yield* current).cancel(...input);
    }),
    withdraw: Effect.fn("Workflows.withdraw")(function* (...input) {
      return yield* (yield* current).withdraw(...input);
    }),
    get: Effect.fn("Workflows.get")(function* (...input) {
      return yield* (yield* current).get(...input);
    }),
    list: Effect.fn("Workflows.list")(function* (...input) {
      return yield* (yield* current).list(...input);
    }),
    about: Effect.fn("Workflows.about")(function* (...input) {
      return yield* (yield* current).about(...input);
    }),
    waitFor: Effect.fn("Workflows.waitFor")(function* (...input) {
      // A reload replaces the engine, and a wait on the old one would never hear of the run again.
      while (true) {
        // Noted before the engine is read, so a reload that lands in between is still heard of.
        const { revision } = yield* SubscriptionRef.get(state);
        const live = yield* current;
        const reloaded = SubscriptionRef.changes(state).pipe(
          Stream.filter((at) => at.revision !== revision),
          Stream.runHead,
        );
        const waited = yield* live
          .waitFor(...input)
          .pipe(Effect.asSome, Effect.raceFirst(Effect.as(reloaded, Option.none())));
        if (Option.isSome(waited)) return waited.value;
      }
    }),
    questions: Effect.flatMap(current, (live) => live.questions),
    unfinished: Effect.flatMap(current, (live) => live.unfinished),
    hooks: Effect.flatMap(current, (live) => live.hooks),
    verifyHook: Effect.fn("Workflows.verifyHook")(function* (...input) {
      return yield* (yield* current).verifyHook(...input);
    }),
    deliver: Effect.fn("Workflows.deliver")(function* (...input) {
      return yield* (yield* current).deliver(...input);
    }),
    stored: Effect.fn("Workflows.stored")(function* (...input) {
      return yield* (yield* current).stored(...input);
    }),
    storeSet: Effect.fn("Workflows.storeSet")(function* (...input) {
      return yield* (yield* current).storeSet(...input);
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (...input) {
      return yield* (yield* current).storeDelete(...input);
    }),
    // Every reload starts a watcher over on a whole list, which is where the definition rides.
    watch: followed((live) => live.watch).pipe(
      Stream.map(([update, at]) => ("_tag" in update ? update : { ...update, definition: at })),
    ),
    counts: followed((live) => live.counts).pipe(Stream.map(([counts]) => counts)),
    sweep: Effect.flatMap(current, (live) => live.sweep),
  });

  const alone = { message: `This server reads its workflows from ${target} alone.` };
  /** Why `name` cannot be a file here, if it cannot. */
  const refused = (name: string): WorkflowDefinitionProblem | undefined =>
    single && name !== path.basename(target)
      ? alone
      : DEFINITION_FILE.test(name)
        ? undefined
        : { message: NAMING };
  /** What is wrong with the folder once `change` is made to the files that load. */
  const wouldBreak = Effect.fn("WorkflowRuntime.wouldBreak")(function* (
    change: (files: Map<string, ReadonlyArray<WorkflowDefinition>>) => void,
  ) {
    const files = new Map(good);
    change(files);
    return definitionProblems(gathered(files), yield* unfinished, good).map(
      (entry) => entry.problem,
    );
  });

  const refusal = (problems: ReadonlyArray<WorkflowDefinitionProblem>) => ({
    changed: false,
    problems,
  });
  /** What keeps a change to the file `name` from running, once it is made on disk. */
  const taken = Effect.fn("WorkflowRuntime.taken")(function* (name: string) {
    const listed = yield* reload();
    const problem = broken.get(name);
    return {
      changed: true,
      problems: listed
        ? [
            ...(problem === undefined ? [] : [problem]),
            ...(awaiting.has(name) ? [awaiting.get(name)!] : []),
            ...(held.get(name) ?? []),
            ...between,
          ]
        : [{ message: `${directory} could not be read just now, so the change does not run yet.` }],
    };
  });

  /**
   * Writes the file and nothing more: it is not loaded, and so none of it runs, until its bundle
   * is approved. A file that was approved keeps running its approved version meanwhile.
   */
  const save = Effect.fn("WorkflowRuntime.save")(function* (name: string, source: string) {
    const no = refused(name);
    if (no !== undefined) return refusal([no]);
    const bytes = new TextEncoder().encode(source).length;
    if (bytes > Approvals.MAX_BUNDLE_BYTES) {
      return refusal([
        {
          message: `${name} is ${bytes} bytes, more than the ${Approvals.MAX_BUNDLE_BYTES} bytes one approval covers.`,
        },
      ]);
    }
    const file = path.join(directory, name);
    const written = yield* fileSystem.writeFileString(file, source).pipe(Effect.result);
    if (written._tag === "Failure") {
      return refusal([{ message: `Could not write ${file}: ${text(written.failure)}` }]);
    }
    return yield* taken(name);
  });

  const remove = Effect.fn("WorkflowRuntime.remove")(function* (name: string) {
    const no = single ? alone : refused(name);
    if (no !== undefined) return refusal([no]);
    const problems = yield* wouldBreak((files) => files.delete(name));
    if (problems.length > 0) return refusal(problems);
    const removed = yield* fileSystem.remove(path.join(directory, name)).pipe(Effect.result);
    if (removed._tag === "Failure") {
      return refusal([{ message: `Could not delete ${name}: ${text(removed.failure)}` }]);
    }
    // A file made again under this name is not the one that was approved.
    yield* approvals.revoke(name);
    return yield* taken(name);
  });

  const listApprovals = Effect.gen(function* () {
    const files = yield* Effect.forEach(yield* Effect.orElseSucceed(names, () => []), (name) =>
      Effect.map(approvals.inspect(directory, name), (inspected) => ({
        name,
        state: inspected.state,
        hash: inspected.hash ?? "",
        files: inspected.files,
        approvedHash: inspected.approvedHash,
        approvedAt: inspected.approvedAt,
        runtimeModes: inspected.runtimeModes,
        permissions: inspected.permissions,
        offMachine: inspected.offMachine,
        enabled: inspected.enabled,
        pendingRequest: inspected.pendingRequest,
      })),
    );
    return { directory, files };
  });

  return Context.make(Workflows.Workflows, service).pipe(
    Context.add(
      WorkflowDefinitions,
      WorkflowDefinitions.of({
        read: Effect.gen(function* () {
          const files = yield* Effect.forEach(
            yield* Effect.orElseSucceed(names, () => []),
            (name) =>
              fileSystem.readFileString(path.join(directory, name)).pipe(
                Effect.orElseSucceed(() => ""),
                Effect.map((source) => {
                  const problem = broken.get(name);
                  return {
                    name,
                    source,
                    // A change waiting on an engine that did not start is what the file defines.
                    workflows: (
                      (held.has(name) ? undefined : pending.get(name)) ??
                      good.get(name) ??
                      []
                    ).map(engineTag),
                    problems: [
                      ...(problem === undefined ? [] : [problem]),
                      ...(awaiting.has(name) ? [awaiting.get(name)!] : []),
                      ...(held.get(name) ?? []),
                    ],
                  };
                }),
              ),
          );
          const at = yield* SubscriptionRef.get(state);
          // A file held back after it was deleted has no entry of its own to say so.
          const gone = [...held]
            .filter(([name]) => !files.some((file) => file.name === name))
            .flatMap(([, problems]) => problems);
          return { directory, single, files, problems: [...misnamed, ...between, ...gone], ...at };
        }),
        save: Effect.fn("WorkflowDefinitions.save")(function* (name, source) {
          return yield* lock.withPermits(1)(save(name, source));
        }),
        remove: Effect.fn("WorkflowDefinitions.remove")(function* (name) {
          return yield* lock.withPermits(1)(remove(name));
        }),
        approvals: listApprovals,
        // The file list changes with the definitions' revision; requests and switches announce
        // themselves. Bursts (a reload tells several things at once) become one list.
        approvalsWatch: Stream.merge(SubscriptionRef.changes(state), approvals.changes).pipe(
          Stream.debounce(Duration.millis(100)),
          Stream.mapEffect(() => listApprovals),
        ),
        requestsEnded: approvals.ended,
        approvalDetail: Effect.fn("WorkflowDefinitions.approvalDetail")(function* (name) {
          const no = refused(name);
          if (no !== undefined)
            return yield* new HoustonWorkflowApprovalError({ message: no.message });
          return yield* approvals.detail(directory, name);
        }),
        requestApproval: Effect.fn("WorkflowDefinitions.requestApproval")(
          function* (name, hash, origin) {
            const no = refused(name);
            if (no !== undefined)
              return yield* new HoustonWorkflowApprovalError({ message: no.message });
            return yield* approvals.request(directory, name, hash, origin);
          },
        ),
        approve: Effect.fn("WorkflowDefinitions.approve")(function* (name, hash, code) {
          const no = refused(name);
          if (no !== undefined)
            return yield* new HoustonWorkflowApprovalError({ message: no.message });
          const spent = yield* approvals.approve(directory, name, hash, code);
          const outcome = yield* lock.withPermits(1)(taken(name));
          return { changed: true, problems: outcome.problems, spent };
        }),
        deny: Effect.fn("WorkflowDefinitions.deny")(function* (name, code) {
          const had = yield* approvals.deny(name, code);
          return { changed: had, problems: [] };
        }),
        setEnabled: Effect.fn("WorkflowDefinitions.setEnabled")(function* (name, enabled) {
          const no = refused(name);
          if (no !== undefined)
            return yield* new HoustonWorkflowApprovalError({ message: no.message });
          yield* approvals.setEnabled(name, enabled);
          const outcome = yield* lock.withPermits(1)(taken(name));
          return { changed: true, problems: outcome.problems };
        }),
        revoke: Effect.fn("WorkflowDefinitions.revoke")(function* (name) {
          const no = refused(name);
          if (no !== undefined) return refusal([no]);
          const had = yield* approvals.revoke(name, { record: true });
          const outcome = yield* lock.withPermits(1)(taken(name));
          return { changed: had, problems: outcome.problems };
        }),
      }),
    ),
  );
});

/**
 * Workflows behind the Labs switch. While off, `runtime` is not run: no definition file loads and
 * no engine runs, and every request is refused. Turning on runs it in a scope of its own, which
 * turning off closes; runs stay stored and go on once it is on again. `where` is as for `make`.
 */
export const gate = Effect.fn("WorkflowRuntime.gate")(function* <E, R>(
  runtime: Effect.Effect<
    Context.Context<Workflows.Workflows | WorkflowDefinitions>,
    E,
    R | Scope.Scope
  >,
  where: string,
) {
  const path = yield* Path.Path;
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<R>();
  const target = path.resolve(where);
  const single = DEFINITION_FILE.test(path.basename(target));
  const off = { message: Workflows.OFF };
  const offDefinitions = WorkflowDefinitions.of({
    read: Effect.succeed({
      directory: single ? path.dirname(target) : target,
      single,
      files: [],
      problems: [off],
      revision: 0,
      problem: null,
    }),
    save: Effect.fn("WorkflowDefinitions.save")(function* () {
      return yield* Effect.succeed({ changed: false, problems: [off] });
    }),
    remove: Effect.fn("WorkflowDefinitions.remove")(function* () {
      return yield* Effect.succeed({ changed: false, problems: [off] });
    }),
    approvals: Effect.succeed({ directory: single ? path.dirname(target) : target, files: [] }),
    approvalDetail: Effect.fn("WorkflowDefinitions.approvalDetail")(function* () {
      return yield* new HoustonWorkflowApprovalError({ message: off.message });
    }),
    requestApproval: Effect.fn("WorkflowDefinitions.requestApproval")(function* () {
      return yield* new HoustonWorkflowApprovalError({ message: off.message });
    }),
    approve: Effect.fn("WorkflowDefinitions.approve")(function* () {
      return yield* new HoustonWorkflowApprovalError({ message: off.message });
    }),
    deny: Effect.fn("WorkflowDefinitions.deny")(function* () {
      return yield* Effect.succeed({ changed: false, problems: [off] });
    }),
    setEnabled: Effect.fn("WorkflowDefinitions.setEnabled")(function* () {
      return yield* new HoustonWorkflowApprovalError({ message: off.message });
    }),
    revoke: Effect.fn("WorkflowDefinitions.revoke")(function* () {
      return yield* Effect.succeed({ changed: false, problems: [off] });
    }),
    approvalsWatch: Stream.make({ directory: single ? path.dirname(target) : target, files: [] }),
    requestsEnded: Stream.empty,
  });
  const offContext = Context.make(Workflows.Workflows, Workflows.off).pipe(
    Context.add(WorkflowDefinitions, offDefinitions),
  );

  const lock = yield* Semaphore.make(1);
  let ready = Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
  Deferred.doneUnsafe(ready, Exit.succeed(offContext));
  let scope: Scope.Closeable | undefined;
  const turns = yield* SubscriptionRef.make(0);

  const turn = Effect.fn("WorkflowRuntime.turn")(
    function* (on: boolean) {
      if (on === (scope !== undefined)) return;
      const next =
        Deferred.makeUnsafe<Context.Context<Workflows.Workflows | WorkflowDefinitions>>();
      ready = next;
      if (scope !== undefined) yield* Scope.close(scope, Exit.void);
      scope = undefined;
      if (on) {
        const opened = yield* Scope.fork(outer);
        const started = yield* runtime.pipe(
          Effect.provideService(Scope.Scope, opened),
          Effect.provideContext(services),
          Effect.exit,
        );
        if (Exit.isSuccess(started)) {
          scope = opened;
          yield* Deferred.succeed(next, started.value);
        } else {
          yield* Scope.close(opened, Exit.void);
          yield* Effect.logWarning("Workflows did not start", Cause.pretty(started.cause));
        }
      }
      if (scope === undefined) yield* Deferred.succeed(next, offContext);
      yield* SubscriptionRef.update(turns, (count) => count + 1);
      yield* Effect.logInfo(scope === undefined ? "Workflows are off" : "Workflows are on");
    },
    // Once `ready` is replaced it must be settled, or every caller waits on it for good.
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const live = Effect.suspend(() => Deferred.await(ready));
  const current = Effect.map(live, Context.get(Workflows.Workflows));
  const definitions = Effect.map(live, Context.get(WorkflowDefinitions));
  // A watcher outlives a turn: each one hands it the next service's stream.
  const followed = <A>(pick: (service: Workflows.Workflows["Service"]) => Stream.Stream<A>) =>
    SubscriptionRef.changes(turns).pipe(
      Stream.switchMap(() => Stream.unwrap(Effect.map(current, pick))),
    );
  const service = Workflows.Workflows.of({
    start: Effect.fn("Workflows.start")(function* (...input) {
      return yield* (yield* current).start(...input);
    }),
    signal: Effect.fn("Workflows.signal")(function* (...input) {
      return yield* (yield* current).signal(...input);
    }),
    answer: Effect.fn("Workflows.answer")(function* (...input) {
      return yield* (yield* current).answer(...input);
    }),
    resume: Effect.fn("Workflows.resume")(function* (...input) {
      return yield* (yield* current).resume(...input);
    }),
    cancel: Effect.fn("Workflows.cancel")(function* (...input) {
      return yield* (yield* current).cancel(...input);
    }),
    withdraw: Effect.fn("Workflows.withdraw")(function* (...input) {
      return yield* (yield* current).withdraw(...input);
    }),
    get: Effect.fn("Workflows.get")(function* (...input) {
      return yield* (yield* current).get(...input);
    }),
    list: Effect.fn("Workflows.list")(function* (...input) {
      return yield* (yield* current).list(...input);
    }),
    about: Effect.fn("Workflows.about")(function* (...input) {
      return yield* (yield* current).about(...input);
    }),
    waitFor: Effect.fn("Workflows.waitFor")(function* (...input) {
      // Off, nothing changes a run; a wait goes on once workflows are on again.
      while (true) {
        const turned = yield* SubscriptionRef.get(turns);
        const service = yield* current;
        const next = SubscriptionRef.changes(turns).pipe(
          Stream.filter((count) => count !== turned),
          Stream.runHead,
        );
        const waited = yield* service
          .waitFor(...input)
          .pipe(Effect.asSome, Effect.raceFirst(Effect.as(next, Option.none())));
        if (Option.isSome(waited)) return waited.value;
      }
    }),
    questions: Effect.flatMap(current, (service) => service.questions),
    unfinished: Effect.flatMap(current, (service) => service.unfinished),
    hooks: Effect.flatMap(current, (service) => service.hooks),
    verifyHook: Effect.fn("Workflows.verifyHook")(function* (...input) {
      return yield* (yield* current).verifyHook(...input);
    }),
    deliver: Effect.fn("Workflows.deliver")(function* (...input) {
      return yield* (yield* current).deliver(...input);
    }),
    stored: Effect.fn("Workflows.stored")(function* (...input) {
      return yield* (yield* current).stored(...input);
    }),
    storeSet: Effect.fn("Workflows.storeSet")(function* (...input) {
      return yield* (yield* current).storeSet(...input);
    }),
    storeDelete: Effect.fn("Workflows.storeDelete")(function* (...input) {
      return yield* (yield* current).storeDelete(...input);
    }),
    watch: followed((service) => service.watch),
    counts: followed((service) => service.counts),
    sweep: Effect.flatMap(current, (service) => service.sweep),
  });

  return {
    turn,
    context: Context.make(Workflows.Workflows, service).pipe(
      Context.add(
        WorkflowDefinitions,
        WorkflowDefinitions.of({
          read: Effect.flatMap(definitions, (files) => files.read),
          save: Effect.fn("WorkflowDefinitions.save")(function* (name, source) {
            return yield* (yield* definitions).save(name, source);
          }),
          remove: Effect.fn("WorkflowDefinitions.remove")(function* (name) {
            return yield* (yield* definitions).remove(name);
          }),
          approvals: Effect.flatMap(definitions, (files) => files.approvals),
          approvalDetail: Effect.fn("WorkflowDefinitions.approvalDetail")(function* (name) {
            return yield* (yield* definitions).approvalDetail(name);
          }),
          requestApproval: Effect.fn("WorkflowDefinitions.requestApproval")(
            function* (name, hash, origin) {
              return yield* (yield* definitions).requestApproval(name, hash, origin);
            },
          ),
          approve: Effect.fn("WorkflowDefinitions.approve")(function* (name, hash, code) {
            return yield* (yield* definitions).approve(name, hash, code);
          }),
          deny: Effect.fn("WorkflowDefinitions.deny")(function* (name, code) {
            return yield* (yield* definitions).deny(name, code);
          }),
          setEnabled: Effect.fn("WorkflowDefinitions.setEnabled")(function* (name, enabled) {
            return yield* (yield* definitions).setEnabled(name, enabled);
          }),
          revoke: Effect.fn("WorkflowDefinitions.revoke")(function* (name) {
            return yield* (yield* definitions).revoke(name);
          }),
          approvalsWatch: SubscriptionRef.changes(turns).pipe(
            Stream.switchMap(() =>
              Stream.unwrap(Effect.map(definitions, (files) => files.approvalsWatch)),
            ),
          ),
          requestsEnded: SubscriptionRef.changes(turns).pipe(
            Stream.switchMap(() =>
              Stream.unwrap(Effect.map(definitions, (files) => files.requestsEnded)),
            ),
          ),
        }),
      ),
    ),
  };
});

/**
 * The workflow service for this server, and its definition files: those in the `workflows`
 * folder of the Houston base directory, or wherever `HOUSTON_WORKFLOWS` points instead. A file that does not
 * load is reported and never stops the server. Nothing runs until `workflowsEnabled` is on.
 */
export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const override = yield* definitionsOverride;
    const config = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const settings = yield* ServerSettings.ServerSettingsService;
    const forge = Layer.succeed(
      WorkflowForge.WorkflowForge,
      guardForge(yield* WorkflowForge.WorkflowForge, settings),
    );
    const approvals = yield* Approvals.WorkflowApprovals;
    const mergeQueueLink = yield* makeMergeQueueLink;
    const where = Option.getOrElse(override, () => config.workflowsDir);
    const changes = yield* settings.subscribeChanges;
    const gated = yield* gate(
      make(
        Effect.map(
          Effect.promise((): Promise<typeof WorkflowEngine> => import("./WorkflowEngine.ts")),
          (engine) => (definitions) =>
            engine
              .layer(definitions)
              .pipe(
                Layer.provide(WorkflowAgentThreads.layer),
                Layer.provide(LiveWorkflowHouston.layer),
                Layer.provide(Layer.succeed(MergeQueueLink, mergeQueueLink)),
                Layer.provide(forge),
                Layer.provide(HookTokens.layer),
              ),
        ),
        where,
        sql`SELECT 1 FROM workflow_runs LIMIT 1`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orElseSucceed(() => true),
        ),
        approvals,
      ),
      where,
    );
    const enabled = yield* settings.getSettings.pipe(
      Effect.map((current) => current.workflowsEnabled),
      Effect.orElseSucceed(() => false),
    );
    yield* gated.turn(enabled);
    const context = Context.add(
      Context.add(
        gated.context,
        Workflows.Workflows,
        guardWebhooks(Context.get(gated.context, Workflows.Workflows), settings),
      ),
      MergeQueueLink,
      mergeQueueLink,
    );
    yield* changes.pipe(
      Stream.map((current) => current.workflowsEnabled),
      Stream.runForEach(gated.turn),
      Effect.forkScoped,
    );
    return context;
  }),
);
