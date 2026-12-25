import {
  parseGoalCommand,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2Run,
} from "@houston-app/contracts";
import { splitsSurrogatePair } from "@houston-app/shared/assistantCitations";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";

type OutputSchema = Readonly<Record<string, Schema.Json>>;

/** The MCP tool an agent calls to hand a run's result back. */
export const SUBMIT_OUTPUT_TOOL = "houston_submit_output";

/**
 * How many submissions of one run's result are turned down before the run gives up on it. Five
 * lets an agent fix a missing field, a wrong type and a stray key with attempts to spare, and
 * still ends a loop that keeps sending the same mistake within one turn's budget.
 */
export const RUN_OUTPUT_MAX_REJECTIONS = 5;

/**
 * The schema travels with the run to every client, and into the prompt of every turn that owes
 * it. 32,000 characters is about 8,000 tokens, which leaves a model room to work in even on a
 * small context window.
 */
export const RUN_OUTPUT_MAX_SCHEMA_CHARS = 32_000;

/**
 * How many levels of objects and arrays a schema may nest. The schema is walked and compiled
 * recursively, and a 32,000 character schema can nest thousands of levels, which overflows the
 * stack. Every schema level costs two or three levels here (the schema, its `properties`, its
 * `items`), so 64 allows roughly 25 levels of nested data, deeper than any result worth reading.
 */
export const RUN_OUTPUT_MAX_SCHEMA_DEPTH = 64;

/**
 * How many turns of one run may end without a submission before the run gives up on its result:
 * the turn it was asked in and one automatic re-prompt. A second chance catches an agent that
 * answered in prose; a third would only repeat a turn that already ignored the tool twice.
 */
export const RUN_OUTPUT_MAX_UNSUBMITTED_TURNS = 2;

/**
 * The longest JSON text a submission may carry. A result is copied into every thread snapshot and
 * read reply, so it stays far below the size of a message; 64,000 characters is about 16,000
 * tokens, enough for a long structured report. A longer result belongs in a file the result names.
 */
export const RUN_OUTPUT_MAX_CHARS = 64_000;

/**
 * The tool parameter's own bound. A request this large is a mistake the parser refuses unread;
 * anything between `RUN_OUTPUT_MAX_CHARS` and this gets the full explanation from the server.
 */
export const RUN_OUTPUT_MAX_REQUEST_CHARS = 1_000_000;

/** How much of a submission's problem is shown to the agent that wrote it. */
const REJECTION_DETAIL_CHARS = 2_000;

/**
 * How much of a rejection is kept on the run. It can echo the agent's own value, and a record
 * every client of the thread holds is not the place for a secret the agent pasted by mistake;
 * 300 characters still names the field and the rule that failed.
 */
export const RUN_OUTPUT_ERROR_DETAIL_CHARS = 300;

/** How much of a value that is not JSON text is quoted back to the agent. */
const VALUE_EXCERPT_CHARS = 80;

/**
 * How many distinct schemas keep their compiled form. A workflow sends the same few schemas over
 * and over; 32 covers them, and a bound keeps a stream of one-off schemas from growing the heap.
 */
const COMPILED_SCHEMA_CACHE_SIZE = 32;

/**
 * JSON Schema keywords this server cannot enforce. `pattern` and `patternProperties` are refused
 * by the schema compiler (a user-supplied pattern can stall the process), and `format` would be
 * ignored without a word, so a schema relying on it would accept any value.
 */
const UNSUPPORTED_KEYWORDS = ["pattern", "patternProperties", "format"] as const;

/** Keywords whose values are data, not schemas, so a key inside them is not a keyword. */
const DATA_KEYWORDS = new Set(["const", "enum", "default", "examples"]);

/** Keywords whose value maps names the user chose to schemas, so only the values are schemas. */
const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
]);

/** Keywords whose schema applies to the same value, so a `$ref` under them nests no deeper. */
const SAME_VALUE_KEYWORDS = ["anyOf", "oneOf", "allOf", "not", "if", "then", "else"] as const;

/** The compiled decoder threw instead of returning a failure. */
class OutputDecoderThrew extends Data.TaggedError("OutputDecoderThrew")<{
  readonly message: string;
}> {}

interface CompiledSchema {
  readonly check: (value: Schema.Json) => Effect.Effect<Result.Result<unknown, unknown>>;
}

const compiledSchemas = new Map<string, Result.Result<CompiledSchema, unknown>>();

// The codec comes from the schema a run carries, so it cannot be a module constant. It is built
// once per distinct schema, with its decoder, and kept in a bounded cache.
const compile = (schema: OutputSchema): Result.Result<CompiledSchema, unknown> => {
  const key = JSON.stringify(schema);
  const cached = compiledSchemas.get(key);
  if (cached !== undefined) return cached;
  const compiled = Result.map(
    Result.try(
      () =>
        // A schema built from JSON Schema needs no services, which its `Schema.Top` type cannot say.
        SchemaRepresentation.fromJsonSchemaDocument(
          JsonSchema.fromSchemaDraft2020_12(schema),
        ) as Schema.Codec<unknown>,
    ),
    (codec): CompiledSchema => {
      // oxlint-disable-next-line houston/no-inline-schema-compile -- Built once per distinct run schema and cached above; a run's schema is data, so no module-level decoder can exist.
      const decode = Schema.decodeEffect(codec);
      return {
        // The compiler can throw while decoding a schema it accepted, so a throw is a failed check
        // of this submission, not a defect that skips the rejection count.
        check: (value) =>
          Effect.suspend(() => decode(value, { errors: "all", onExcessProperty: "error" })).pipe(
            Effect.catchDefect((defect) =>
              Effect.fail(new OutputDecoderThrew({ message: causeText(defect) })),
            ),
            Effect.result,
          ),
      };
    },
  );
  if (compiledSchemas.size >= COMPILED_SCHEMA_CACHE_SIZE) {
    const oldest = compiledSchemas.keys().next();
    if (!oldest.done) compiledSchemas.delete(oldest.value);
  }
  compiledSchemas.set(key, compiled);
  return compiled;
};

/** The deepest nesting of objects and arrays in a value, counted without recursion. */
const nestingDepth = (root: unknown): number => {
  let deepest = 0;
  const pending: Array<readonly [unknown, number]> = [[root, 1]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, depth] = next;
    if (typeof node !== "object" || node === null) continue;
    deepest = Math.max(deepest, depth);
    for (const child of Object.values(node)) pending.push([child, depth + 1]);
  }
  return deepest;
};

/** The path and name of the first keyword in a schema that the server cannot enforce. */
const unsupportedKeyword = (
  node: unknown,
  path: ReadonlyArray<string>,
): { readonly keyword: string; readonly path: ReadonlyArray<string> } | null => {
  if (Array.isArray(node)) {
    for (const [index, child] of node.entries()) {
      const found = unsupportedKeyword(child, [...path, String(index)]);
      if (found !== null) return found;
    }
    return null;
  }
  if (typeof node !== "object" || node === null) return null;
  const record = node as Record<string, unknown>;
  for (const keyword of UNSUPPORTED_KEYWORDS) {
    // A property that is itself named `format` holds a schema, so only a keyword's own value is
    // a string, except `patternProperties`, which holds a map.
    if (
      keyword in record &&
      (keyword === "patternProperties" || typeof record[keyword] === "string")
    ) {
      return { keyword, path };
    }
  }
  for (const [key, child] of Object.entries(record)) {
    if (DATA_KEYWORDS.has(key)) continue;
    if (SCHEMA_MAP_KEYWORDS.has(key) && typeof child === "object" && child !== null) {
      // The names in the map are the user's own, so only what they hold is a schema.
      for (const [name, schema] of Object.entries(child)) {
        const found = unsupportedKeyword(schema, [...path, key, name]);
        if (found !== null) return found;
      }
      continue;
    }
    const found = unsupportedKeyword(child, [...path, key]);
    if (found !== null) return found;
  }
  return null;
};

const decodePointerSegment = (segment: string): string => {
  const decoded = Result.try(() => decodeURIComponent(segment));
  return (Result.isSuccess(decoded) ? decoded.success : segment)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
};

/** The node a local `$ref` such as `#/$defs/a` points at, or undefined when it points nowhere. */
const resolveLocalRef = (root: unknown, ref: string): unknown => {
  if (!ref.startsWith("#")) return undefined;
  let node: unknown = root;
  for (const segment of ref.slice(1).split("/").slice(1)) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[decodePointerSegment(segment)];
  }
  return node;
};

/** The `$ref`s a schema reaches without descending into a property, an item or another value. */
const sameValueRefs = (node: unknown, found: Array<string> = []): ReadonlyArray<string> => {
  if (typeof node !== "object" || node === null || Array.isArray(node)) return found;
  const record = node as Record<string, unknown>;
  if (typeof record.$ref === "string") found.push(record.$ref);
  for (const keyword of SAME_VALUE_KEYWORDS) {
    const child = record[keyword];
    for (const schema of Array.isArray(child) ? child : [child]) sameValueRefs(schema, found);
  }
  return found;
};

/**
 * A local `$ref` that leads back to itself without passing through a property or an item. No
 * value can be checked against it, and the compiler recurses on it until the stack overflows. A
 * `$ref` under `properties` or `items` is how a tree is described and is left alone.
 */
const unguardedRefCycle = (root: unknown): string | null => {
  const settled = new Set<string>();
  const walk = (ref: string, path: ReadonlyArray<string>): string | null => {
    if (path.includes(ref)) return ref;
    if (settled.has(ref)) return null;
    for (const next of sameValueRefs(resolveLocalRef(root, ref))) {
      const found = walk(next, [...path, ref]);
      if (found !== null) return found;
    }
    settled.add(ref);
    return null;
  };
  for (const ref of sameValueRefs(root)) {
    const found = walk(ref, []);
    if (found !== null) return found;
  }
  return null;
};

const excerpt = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit)}…`;

/** Text cut to a limit, with an ellipsis, for a record that outlives the conversation. */
export const truncateForRecord = excerpt;

const causeText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

/** Why a declared output schema cannot be used, or null when it can. */
export const outputSchemaProblem = (schema: OutputSchema): string | null => {
  const depth = nestingDepth(schema);
  if (depth > RUN_OUTPUT_MAX_SCHEMA_DEPTH) {
    return `The output schema is nested more than ${RUN_OUTPUT_MAX_SCHEMA_DEPTH} levels deep (found ${depth} levels); flatten it.`;
  }
  const size = JSON.stringify(schema).length;
  if (size > RUN_OUTPUT_MAX_SCHEMA_CHARS) {
    return `The output schema is ${size} characters, over the ${RUN_OUTPUT_MAX_SCHEMA_CHARS} character limit.`;
  }
  const unsupported = unsupportedKeyword(schema, []);
  if (unsupported !== null) {
    const where = unsupported.path.length === 0 ? "the schema" : unsupported.path.join(".");
    return `\`${unsupported.keyword}\` is not supported in an output schema (found at ${where}); remove it. A result is checked against the rest of the schema, and ${UNSUPPORTED_KEYWORDS.map((keyword) => `\`${keyword}\``).join(", ")} cannot be enforced.`;
  }
  const cycle = unguardedRefCycle(schema);
  if (cycle !== null) {
    return `The output schema's \`$ref\` "${cycle}" refers back to itself without passing through a property or an item, so no value can match it. Expected a recursive \`$ref\` only under \`properties\` or \`items\`.`;
  }
  const compiled = compile(schema);
  return Result.isFailure(compiled)
    ? `The output schema is not a usable JSON Schema (expected a draft 2020-12 object schema such as {"type":"object","properties":{…}}): ${excerpt(causeText(compiled.failure), REJECTION_DETAIL_CHARS)}`
    : null;
};

/** Whether a message is a command its provider runs itself, which takes no appended instructions. */
export const isProviderCommand = (message: {
  readonly text: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}): boolean =>
  (message.attachments?.length ?? 0) === 0 &&
  (["/compact", "/logout"].includes(message.text.trim().toLowerCase()) ||
    parseGoalCommand(message) !== null);

/** Why a message cannot be asked for a result under this schema, or null when it can. */
export const outputRequestProblem = (
  schema: OutputSchema,
  message: { readonly text: string; readonly attachments?: ReadonlyArray<unknown> | undefined },
): string | null =>
  isProviderCommand(message)
    ? `The message "${excerpt(message.text.trim(), VALUE_EXCERPT_CHARS)}" is a command the provider runs itself, so it cannot be asked for a result. Ask for the result in an ordinary message.`
    : outputSchemaProblem(schema);

/**
 * Why a provider cannot be asked for a result, or null when it can. The agent hands the result
 * back through a Houston MCP tool, so a provider that cannot call MCP tools cannot return one.
 */
export const outputProviderProblem = (
  providerInstanceId: string,
  capabilities: Pick<OrchestrationV2ProviderCapabilities, "tools">,
): string | null =>
  capabilities.tools.supportsMcpTools
    ? null
    : `Provider ${providerInstanceId} cannot return a result as data: it lacks the capability to call MCP tools (tools.supportsMcpTools is false), and a result is handed back through the ${SUBMIT_OUTPUT_TOOL} tool. Send the message without an outputSchema, or use a provider that supports MCP tools.`;

/** Appended to the turn's prompt: the agent learns the shape and how to hand the result back. */
export const outputInstructions = (schema: OutputSchema): string =>
  [
    "A program reads the result of this turn, not a person.",
    `When the work is done, call the \`${SUBMIT_OUTPUT_TOOL}\` tool once with \`json\` set to JSON text matching this JSON Schema:`,
    JSON.stringify(schema),
    `If you could not finish, still submit, with the fields that say so. A rejected submission names what did not fit: correct it and submit again, at most ${RUN_OUTPUT_MAX_REJECTIONS} rejections are allowed.`,
  ].join("\n");

/**
 * What the server says when a turn ended without a submission and the run is still owed one. It
 * repeats the tool and the schema because the agent may have lost both with its context.
 */
export const outputReprompt = (schema: OutputSchema): string =>
  [
    `Your last turn ended without calling the \`${SUBMIT_OUTPUT_TOOL}\` tool, and the result of this work is still owed.`,
    `Call \`${SUBMIT_OUTPUT_TOOL}\` now with \`json\` set to JSON text matching this JSON Schema, even if you could not finish (use the fields that say so):`,
    JSON.stringify(schema),
    `If this turn also ends without it, the run records an error and no result.`,
  ].join("\n");

/** Whether a message is the server's own re-prompt, which already carries the schema and the tool. */
export const isOutputReprompt = (text: string, schema: OutputSchema): boolean =>
  text === outputReprompt(schema);

type OutputRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "status" | "outputSchema" | "output" | "outputError" | "outputOfRunId"
>;

/**
 * The run that holds a result: the run itself, or the run it works toward when it is a re-prompt
 * or a continuation. Keeping one holder is what lets a waiter, the submit limit and the
 * once-only rule see the same result across a chain of runs.
 */
export const outputOwner = <Run extends OutputRun>(runs: ReadonlyArray<Run>, run: Run): Run =>
  run.outputOfRunId === undefined
    ? run
    : (runs.find((candidate) => candidate.id === run.outputOfRunId) ?? run);

/** Whether a run still owes the result it was asked for. */
export const owesOutput = (run: OutputRun): boolean =>
  run.outputSchema !== undefined && run.output === undefined && run.outputError === undefined;

/** The owner's own run and every run that works toward its result, oldest first. */
export const outputChain = <Run extends OutputRun>(
  runs: ReadonlyArray<Run>,
  owner: OutputRun,
): ReadonlyArray<Run> =>
  runs
    .filter((run) => run.id === owner.id || run.outputOfRunId === owner.id)
    .toSorted((left, right) => left.ordinal - right.ordinal);

/** Why a submission was turned down. What did not fit is in `cause`, never in the problem. */
export interface OutputRejection {
  readonly problem: string;
  readonly cause?: unknown;
}

/** The rejection as told to whoever wrote the value: the problem, then what in it did not fit. */
export const rejectionText = (rejection: OutputRejection): string => {
  if (rejection.cause === undefined) return rejection.problem;
  return `${rejection.problem}\n${excerpt(causeText(rejection.cause), REJECTION_DETAIL_CHARS)}`;
};

/** What the run records when its submissions used up the limit. */
export const outputErrorMessage = (input: {
  readonly rejections: number;
  readonly limit: number;
  readonly problem: string;
}): string =>
  `The result was rejected ${input.rejections} times, which reaches the limit of ${input.limit} rejected submissions per run, so the run takes no more. Last rejection: ${excerpt(input.problem, RUN_OUTPUT_ERROR_DETAIL_CHARS)}`;

/** What the run records when its turns ended without ever submitting. */
export const outputNotSubmittedMessage = (turns: number): string =>
  `The run ended ${turns} times without calling ${SUBMIT_OUTPUT_TOOL}, which reaches the limit of ${RUN_OUTPUT_MAX_UNSUBMITTED_TURNS} turns without a submission, so it records no result.`;

/** What the run records when it ended for a reason other than a submission. */
export const outputRunEndedMessage = (input: {
  readonly runId: string;
  readonly status: string;
}): string =>
  `Run ${input.runId} ended ${input.status} before ${SUBMIT_OUTPUT_TOOL} was called, so it records no result.`;

/** What the run records when its agent could not call the tool at all. */
export const outputToolsUnavailableMessage = (reason: string): string =>
  `The agent could not call ${SUBMIT_OUTPUT_TOOL}, so the run records no result: ${excerpt(reason, RUN_OUTPUT_ERROR_DETAIL_CHARS)}`;

/**
 * Checks what an agent submitted against the schema its run declared. The value is kept as
 * submitted. A schema that closes its object turns down keys it does not name; an open one keeps
 * them.
 */
export const checkOutput = Effect.fn("runOutput.checkOutput")(function* (
  schema: OutputSchema,
  json: string,
) {
  if (json.length > RUN_OUTPUT_MAX_CHARS) {
    return Result.fail<OutputRejection>({
      problem: `\`json\` is ${json.length} characters, over the ${RUN_OUTPUT_MAX_CHARS} character limit for a result. Submit a smaller result: keep long content in a file and return its path.`,
    });
  }
  const parsed = Result.try(() => JSON.parse(json) as Schema.Json);
  if (Result.isFailure(parsed)) {
    return Result.fail<OutputRejection>({
      problem: `\`json\` is not valid JSON text (got "${excerpt(json, VALUE_EXCERPT_CHARS)}"): ${causeText(parsed.failure)}`,
    });
  }
  const compiled = compile(schema);
  if (Result.isFailure(compiled)) {
    return Result.fail<OutputRejection>({
      problem: "The output schema is not a usable JSON Schema.",
      cause: compiled.failure,
    });
  }
  const decoded = yield* compiled.success.check(parsed.success);
  return Result.isFailure(decoded)
    ? Result.fail<OutputRejection>({
        problem: "The result does not match the schema.",
        cause: decoded.failure,
      })
    : Result.succeed(parsed.success);
});
