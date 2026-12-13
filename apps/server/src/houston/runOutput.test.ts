import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  checkOutput,
  isProviderCommand,
  outputErrorMessage,
  outputInstructions,
  outputProviderProblem,
  outputRequestProblem,
  outputSchemaProblem,
  rejectionText,
  RUN_OUTPUT_MAX_REJECTIONS,
  RUN_OUTPUT_MAX_SCHEMA_CHARS,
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
