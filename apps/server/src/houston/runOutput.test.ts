import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";

import {
  checkOutput,
  isProviderCommand,
  outputChain,
  outputErrorMessage,
  outputInstructions,
  outputNotSubmittedMessage,
  outputOwner,
  outputProviderProblem,
  outputReprompt,
  outputRequestProblem,
  outputRunEndedMessage,
  outputSchemaProblem,
  owesOutput,
  rejectionText,
  RUN_OUTPUT_ERROR_DETAIL_CHARS,
  RUN_OUTPUT_MAX_CHARS,
  RUN_OUTPUT_MAX_REJECTIONS,
  RUN_OUTPUT_MAX_SCHEMA_CHARS,
  RUN_OUTPUT_MAX_SCHEMA_DEPTH,
  RUN_OUTPUT_MAX_UNSUBMITTED_TURNS,
  SUBMIT_OUTPUT_TOOL,
} from "./runOutput.ts";

const open = { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] };
const closed = { ...open, additionalProperties: false };

describe("checkOutput", () => {
  it.effect("accepts a value that fits and keeps it as submitted", () =>
    Effect.gen(function* () {
      const checked = yield* checkOutput(open, '{"verdict":"merge"}');
      assert.deepStrictEqual(checked, Result.succeed({ verdict: "merge" }));
    }),
  );

  it.effect("a closed schema turns down a key it does not name, and an open one keeps it", () =>
    Effect.gen(function* () {
      const extra = '{"verdict":"merge","note":"kept"}';
      assert.deepStrictEqual(yield* checkOutput(open, extra), Result.succeed(JSON.parse(extra)));
      const rejected = yield* checkOutput(closed, extra);
      assert.isTrue(Result.isFailure(rejected));
      assert.isTrue(Result.isSuccess(yield* checkOutput(closed, '{"verdict":"merge"}')));
    }),
  );

  it.effect("turns down a value of the wrong type and says what did not fit", () =>
    Effect.gen(function* () {
      const rejected = yield* checkOutput(open, '{"verdict":7}');
      assert.isTrue(Result.isFailure(rejected));
      if (Result.isFailure(rejected)) {
        assert.equal(rejected.failure.problem, "The result does not match the schema.");
        assert.include(rejectionText(rejected.failure), "verdict");
      }
    }),
  );

  it.effect("turns down a missing required key", () =>
    Effect.gen(function* () {
      assert.isTrue(Result.isFailure(yield* checkOutput(open, "{}")));
    }),
  );

  it.effect("turns down text that is not JSON and quotes what it got", () =>
    Effect.gen(function* () {
      const rejected = yield* checkOutput(open, "verdict: merge");
      assert.isTrue(Result.isFailure(rejected));
      if (Result.isFailure(rejected)) {
        assert.include(rejected.failure.problem, "not valid JSON text");
        assert.include(rejected.failure.problem, "verdict: merge");
      }
    }),
  );

  it.effect("turns down a schema that cannot be compiled", () =>
    Effect.gen(function* () {
      const rejected = yield* checkOutput({ $ref: "#/$defs/Missing" }, "{}");
      assert.isTrue(Result.isFailure(rejected));
    }),
  );
});

describe("outputSchemaProblem", () => {
  it("accepts an ordinary object schema", () => {
    assert.isNull(outputSchemaProblem(open));
  });

  it("refuses a schema over the size limit and names the limit and the size", () => {
    const problem = outputSchemaProblem({
      type: "object",
      description: "x".repeat(RUN_OUTPUT_MAX_SCHEMA_CHARS),
    });
    assert.isNotNull(problem);
    assert.include(problem!, String(RUN_OUTPUT_MAX_SCHEMA_CHARS));
    assert.match(problem!, /schema is \d+ characters/);
  });

  it("refuses a schema that is not usable JSON Schema and names the expected shape", () => {
    const problem = outputSchemaProblem({ $ref: "#/$defs/Missing" });
    assert.isNotNull(problem);
    assert.include(problem!, "not a usable JSON Schema");
    assert.include(problem!, "draft 2020-12");
  });
});

describe("a schema that would overflow the stack", () => {
  const nested = (depth: number): Record<string, Schema.Json> => {
    let schema: Record<string, Schema.Json> = { type: "string" };
    for (let level = 0; level < depth; level += 1) {
      schema = { type: "object", properties: { a: schema } };
    }
    return schema;
  };

  it("refuses a schema nested past the depth limit and names the limit and the depth found", () => {
    const problem = outputSchemaProblem(nested(4_000));
    assert.isNotNull(problem);
    assert.include(problem!, `nested more than ${RUN_OUTPUT_MAX_SCHEMA_DEPTH} levels`);
    assert.match(problem!, /found \d+ levels/);
  });

  it("accepts a schema just inside the depth limit", () => {
    // Each level adds an object and its `properties` map, so the limit counts both.
    assert.isNull(outputSchemaProblem(nested(Math.floor(RUN_OUTPUT_MAX_SCHEMA_DEPTH / 2) - 1)));
  });

  it.each([
    ["a $ref that names itself", { $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" }],
    [
      "an alternative that leads back to itself",
      {
        $defs: { a: { anyOf: [{ $ref: "#/$defs/a" }, { type: "string" }] } },
        $ref: "#/$defs/a",
      },
    ],
    [
      "two definitions that name each other",
      {
        $defs: { a: { $ref: "#/$defs/b" }, b: { allOf: [{ $ref: "#/$defs/a" }] } },
        $ref: "#/$defs/a",
      },
    ],
  ])("refuses %s, which no value can be checked against", (_name, schema) => {
    const problem = outputSchemaProblem(schema);
    assert.isNotNull(problem);
    assert.include(problem!, "#/$defs/a");
    assert.include(problem!, "refers back to itself");
  });

  it("accepts a recursive schema whose $ref sits under a property or an item", () => {
    assert.isNull(
      outputSchemaProblem({
        $defs: {
          node: {
            type: "object",
            properties: { kids: { type: "array", items: { $ref: "#/$defs/node" } } },
          },
        },
        $ref: "#/$defs/node",
      }),
    );
  });

  it.effect("turns a schema the compiler cannot decode with into a rejection, not a throw", () =>
    Effect.gen(function* () {
      const rejected = yield* checkOutput(
        { $defs: { a: { $ref: "#/$defs/a" } }, $ref: "#/$defs/a" },
        '"x"',
      );
      assert.isTrue(Result.isFailure(rejected));
      if (Result.isFailure(rejected)) {
        assert.equal(rejected.failure.problem, "The result does not match the schema.");
      }
    }),
  );
});

describe("outputRequestProblem", () => {
  it.each(["/compact", "/logout", "/goal ship it", "/goal clear"])(
    "refuses %s, which its provider runs itself, and quotes it",
    (text) => {
      assert.isTrue(isProviderCommand({ text, attachments: [] }));
      const problem = outputRequestProblem(open, { text, attachments: [] });
      assert.isNotNull(problem);
      assert.include(problem!, text);
    },
  );

  it("takes an ordinary message, and a command that carries attachments", () => {
    assert.isNull(outputRequestProblem(open, { text: "Review this", attachments: [] }));
    assert.isNull(outputRequestProblem(open, { text: "/compact", attachments: [{}] }));
  });

  it("reports an unusable schema for an ordinary message", () => {
    assert.isNotNull(
      outputRequestProblem({ $ref: "#/$defs/Missing" }, { text: "Review", attachments: [] }),
    );
  });
});

describe("outputProviderProblem", () => {
  const tools = (supportsMcpTools: boolean) => ({
    tools: {
      exposesToolItemIds: true,
      emitsToolStarted: true,
      emitsToolCompleted: true,
      emitsToolOutput: true,
      supportsMcpTools,
      supportsDynamicToolCallbacks: false,
    },
  });

  it("lets a provider that can call MCP tools return a result", () => {
    assert.isNull(outputProviderProblem("codex", tools(true)));
  });

  it("refuses a provider that cannot, naming the provider and the missing capability", () => {
    const problem = outputProviderProblem("acp-agent", tools(false));
    assert.isNotNull(problem);
    assert.include(problem!, "Provider acp-agent");
    assert.include(problem!, "supportsMcpTools");
    assert.include(problem!, SUBMIT_OUTPUT_TOOL);
  });
});

describe("outputInstructions", () => {
  it("names the tool, the schema and the rejection limit", () => {
    const text = outputInstructions(open);
    assert.include(text, `\`${SUBMIT_OUTPUT_TOOL}\``);
    assert.include(text, JSON.stringify(open));
    assert.include(text, `${RUN_OUTPUT_MAX_REJECTIONS} rejections`);
  });
});

describe("rejectionText and outputErrorMessage", () => {
  it("bounds what a rejection says about the value", () => {
    const text = rejectionText({ problem: "Does not fit.", cause: new Error("x".repeat(5_000)) });
    assert.isBelow(text.length, 2_100);
    assert.isTrue(text.startsWith("Does not fit.\n"));
  });

  it("does not split a surrogate pair when it cuts", () => {
    const text = rejectionText({ problem: "p", cause: new Error(`${"a".repeat(1_999)}😀tail`) });
    assert.notMatch(text, /[\uD800-\uDBFF]…?$/);
  });

  it("names the limit, the count and the last problem when the attempts are used up", () => {
    const message = outputErrorMessage({
      rejections: 5,
      limit: 5,
      problem: "The result does not match the schema.",
    });
    assert.include(message, "rejected 5 times");
    assert.include(message, "limit of 5");
    assert.include(message, "does not match the schema");
  });
});

describe("a result that is too large", () => {
  it.effect("is turned down with the limit, the size it had and what to do instead", () =>
    Effect.gen(function* () {
      const json = JSON.stringify({ verdict: "x".repeat(RUN_OUTPUT_MAX_CHARS) });
      const rejected = yield* checkOutput(open, json);
      assert.isTrue(Result.isFailure(rejected));
      if (Result.isFailure(rejected)) {
        assert.include(rejected.failure.problem, `${json.length} characters`);
        assert.include(rejected.failure.problem, `${RUN_OUTPUT_MAX_CHARS} character limit`);
        assert.include(rejected.failure.problem, "file");
      }
    }),
  );

  it.effect("is accepted at exactly the limit", () =>
    Effect.gen(function* () {
      const filler = RUN_OUTPUT_MAX_CHARS - JSON.stringify({ verdict: "" }).length;
      const json = JSON.stringify({ verdict: "x".repeat(filler) });
      assert.equal(json.length, RUN_OUTPUT_MAX_CHARS);
      assert.isTrue(Result.isSuccess(yield* checkOutput(open, json)));
    }),
  );
});

describe("keywords the server cannot enforce", () => {
  it.each(["pattern", "format"] as const)("refuses `%s` and says to remove it", (keyword) => {
    const problem = outputSchemaProblem({
      type: "object",
      properties: { email: { type: "string", [keyword]: "x" } },
    });
    assert.include(problem ?? "", `\`${keyword}\` is not supported`);
    assert.include(problem ?? "", "properties.email");
    assert.include(problem ?? "", "remove it");
  });

  it("refuses patternProperties, which holds a map", () => {
    const problem = outputSchemaProblem({
      type: "object",
      patternProperties: { "^x": { type: "string" } },
    });
    assert.include(problem ?? "", "`patternProperties` is not supported");
  });

  it("finds one inside a list of alternatives", () => {
    const problem = outputSchemaProblem({
      type: "object",
      properties: { id: { anyOf: [{ type: "string", format: "uuid" }, { type: "null" }] } },
    });
    assert.include(problem ?? "", "properties.id.anyOf.0");
  });

  it("does not mistake a name the user chose for a keyword in any map of schemas", () => {
    assert.isNull(
      outputSchemaProblem({
        type: "object",
        properties: { patternProperties: { type: "string" } },
        $defs: { patternProperties: { type: "string" }, format: { type: "string" } },
        definitions: { patternProperties: { type: "string" } },
        required: ["patternProperties"],
      }),
    );
  });

  it("still finds a keyword inside the schema a map names", () => {
    const problem = outputSchemaProblem({
      type: "object",
      properties: { patternProperties: { type: "string", format: "uuid" } },
    });
    assert.include(problem ?? "", "`format` is not supported");
    assert.include(problem ?? "", "properties.patternProperties");
  });

  it("does not mistake a property, a required name or an enum value for the keyword", () => {
    assert.isNull(
      outputSchemaProblem({
        type: "object",
        properties: {
          format: { type: "string", enum: ["pattern", "format"] },
          pattern: { type: "string", default: "format" },
          note: { const: "pattern" },
        },
        required: ["format"],
      }),
    );
  });
});

describe("a schema used again", () => {
  it.effect("is checked the same each time, and a stream of other schemas does not break it", () =>
    Effect.gen(function* () {
      for (let round = 0; round < 3; round += 1) {
        assert.isTrue(Result.isSuccess(yield* checkOutput(closed, '{"verdict":"merge"}')));
        assert.isTrue(Result.isFailure(yield* checkOutput(closed, '{"verdict":1}')));
        // More distinct schemas than the cache keeps, so the first is evicted and rebuilt.
        for (let index = 0; index < 40; index += 1) {
          const other = {
            type: "object",
            properties: { [`field${round}x${index}`]: { type: "string" } },
          };
          assert.isTrue(Result.isSuccess(yield* checkOutput(other, "{}")));
        }
      }
    }),
  );
});

describe("what a rejection leaves on the run", () => {
  it("cuts the last problem, which can echo the agent's value, to the record bound", () => {
    const secret = `sk-${"x".repeat(1_000)}`;
    const message = outputErrorMessage({
      rejections: 5,
      limit: 5,
      problem: `Expected "merge" | "fix", got "${secret}"`,
    });
    assert.notInclude(message, secret);
    assert.isBelow(message.length, 500);
    assert.include(message, "limit of 5");
    assert.isAtMost(RUN_OUTPUT_ERROR_DETAIL_CHARS, 300);
  });
});

describe("the other ways a run ends without its result", () => {
  it("names the number of turns and the limit when turns ended without submitting", () => {
    const message = outputNotSubmittedMessage(2);
    assert.include(message, "ended 2 times without calling houston_submit_output");
    assert.include(message, `limit of ${RUN_OUTPUT_MAX_UNSUBMITTED_TURNS}`);
  });

  it("names the run and its status when it failed or was stopped", () => {
    const message = outputRunEndedMessage({ runId: "run:a", status: "interrupted" });
    assert.include(message, "run:a");
    assert.include(message, "interrupted");
    assert.include(message, SUBMIT_OUTPUT_TOOL);
  });

  it("restates the tool and the schema when the agent is asked once more", () => {
    const text = outputReprompt(open);
    assert.include(text, SUBMIT_OUTPUT_TOOL);
    assert.include(text, JSON.stringify(open));
    assert.include(text, "without calling");
  });
});

describe("the run that holds a result", () => {
  const run = (
    id: string,
    ordinal: number,
    extra: Record<string, unknown> = {},
  ): Parameters<typeof owesOutput>[0] & { readonly id: string } =>
    ({
      id,
      ordinal,
      status: "completed",
      outputSchema: open,
      ...extra,
    }) as never;

  it("is the run itself, or the run a re-prompt or continuation works toward", () => {
    const first = run("a", 1);
    const second = run("b", 2, { outputOfRunId: "a" });
    const third = run("c", 3, { outputOfRunId: "a" });
    const unrelated = run("d", 4);
    const runs = [third, first, unrelated, second];
    assert.equal(outputOwner(runs, second).id, "a");
    assert.equal(outputOwner(runs, first).id, "a");
    assert.deepEqual(
      outputChain(runs, first).map((candidate) => candidate.id),
      ["a", "b", "c"],
    );
  });

  it("owes its result until it has one or an error", () => {
    assert.isTrue(owesOutput(run("a", 1)));
    assert.isFalse(owesOutput(run("a", 1, { output: { value: {}, submittedAt: "" } })));
    assert.isFalse(owesOutput(run("a", 1, { outputError: { message: "m", failedAt: "" } })));
    assert.isFalse(owesOutput(run("a", 1, { outputSchema: undefined })));
  });
});
