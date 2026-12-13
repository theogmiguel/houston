import { parseGoalCommand, type OrchestrationV2ProviderCapabilities } from "@houston-app/contracts";
import { splitsSurrogatePair } from "@houston-app/shared/assistantCitations";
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

/** How much of a submission's problem is kept for the agent and for the run's record. */
const REJECTION_DETAIL_CHARS = 2_000;

/** How much of a value that is not JSON text is quoted back to the agent. */
const VALUE_EXCERPT_CHARS = 80;

// A schema built from JSON Schema needs no services, which its `Schema.Top` type cannot say.
const compile = (schema: OutputSchema) =>
  Result.try(
    () =>
      SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft2020_12(schema),
      ) as Schema.Codec<unknown>,
  );

const excerpt = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, splitsSurrogatePair(text, limit) ? limit - 1 : limit)}…`;

const causeText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

/** Why a declared output schema cannot be used, or null when it can. */
export const outputSchemaProblem = (schema: OutputSchema): string | null => {
  const size = JSON.stringify(schema).length;
  if (size > RUN_OUTPUT_MAX_SCHEMA_CHARS) {
    return `The output schema is ${size} characters, over the ${RUN_OUTPUT_MAX_SCHEMA_CHARS} character limit.`;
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
  `The result was rejected ${input.rejections} times, which reaches the limit of ${input.limit} rejected submissions per run, so the run takes no more. Last rejection: ${excerpt(input.problem, REJECTION_DETAIL_CHARS)}`;

/**
 * Checks what an agent submitted against the schema its run declared. The value is kept as
 * submitted. A schema that closes its object turns down keys it does not name; an open one keeps
 * them.
 */
export const checkOutput = Effect.fn("runOutput.checkOutput")(function* (
  schema: OutputSchema,
  json: string,
) {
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
  // oxlint-disable-next-line houston/no-inline-schema-compile -- The schema is supplied per run, so there is nothing to hoist.
  const decoded = yield* Schema.decodeEffect(compiled.success)(parsed.success, {
    errors: "all",
    onExcessProperty: "error",
  }).pipe(Effect.result);
  return Result.isFailure(decoded)
    ? Result.fail<OutputRejection>({
        problem: "The result does not match the schema.",
        cause: decoded.failure,
      })
    : Result.succeed(parsed.success);
});
