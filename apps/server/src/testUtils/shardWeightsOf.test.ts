import { assert, it } from "@effect/vitest";

import { shardWeightsOf } from "./shardWeightsOf.ts";

const report = (files: Readonly<Record<string, number>>) => ({
  testResults: Object.entries(files).map(([name, seconds]) => ({
    name,
    startTime: 1_000,
    endTime: 1_000 + seconds * 1_000,
  })),
});

it("weighs each file by its median over the reports, whichever platform wrote them", () => {
  assert.deepStrictEqual(
    shardWeightsOf([
      report({ "D:\\a\\apps\\server\\src\\b.test.ts": 900, "/ci/apps/server/src/a.test.ts": 2 }),
      report({ "/ci/apps/server/src/b.test.ts": 10.04, "/ci/apps/server/src/short.test.ts": 0.2 }),
      report({ "/ci/apps/server/src/b.test.ts": 12 }),
    ]),
    { "src/a.test.ts": 2, "src/b.test.ts": 12 },
  );
});

it("refuses a report from outside the server package", () => {
  assert.throws(
    () => shardWeightsOf([report({ "/ci/apps/web/src/a.test.ts": 2 })]),
    /apps\/server/,
  );
});
