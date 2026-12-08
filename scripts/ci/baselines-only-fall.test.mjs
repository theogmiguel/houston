import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { acceptedRaises, risenBaselines } from "./baselines-only-fall.mjs";

const lint = (counts) => JSON.stringify(counts);
const webStyle = (lines) => lines.join("\n");

NodeTest.test("a raised lint allowance is reported with both totals", () => {
  const risen = risenBaselines(
    new Map([["scripts/lint-baseline.json", lint({ "a.ts": 1 })]]),
    new Map([["scripts/lint-baseline.json", lint({ "a.ts": 2 })]]),
  );
  NodeAssert.deepEqual(risen, [{ path: "scripts/lint-baseline.json", was: 1, now: 2 }]);
});

NodeTest.test("an allowance carried to a renamed file passes", () => {
  const path = "scripts/web-style-baseline/copy.baseline";
  const risen = risenBaselines(
    new Map([[path, webStyle(["3 apps/web/src/Old.tsx"])]]),
    new Map([[path, webStyle(["3 apps/web/src/New.tsx"])]]),
  );
  NodeAssert.deepEqual(risen, []);
});

NodeTest.test("a new Windows known failure is reported", () => {
  const path = "scripts/ci/windows-known-failures.json";
  const risen = risenBaselines(
    new Map([[path, JSON.stringify({ failing: ["a"] })]]),
    new Map([[path, JSON.stringify({ failing: ["a", "b"] })]]),
  );
  NodeAssert.deepEqual(risen, [{ path, was: 1, now: 2 }]);
});

NodeTest.test("a new rule's baseline starts at its measured count", () => {
  const path = "scripts/web-style-baseline/new-rule.baseline";
  const risen = risenBaselines(new Map(), new Map([[path, webStyle(["1 apps/web/src/A.tsx"])]]));
  NodeAssert.deepEqual(risen, []);
});

NodeTest.test("a PR body accepts a raise only with a reason", () => {
  const body =
    "Baseline-raise: scripts/lint-baseline.json: generated code\nBaseline-raise: a.baseline:";
  NodeAssert.deepEqual([...acceptedRaises(body)], ["scripts/lint-baseline.json"]);
});
