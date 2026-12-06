import { assert, it } from "@effect/vitest";

import { MAX_NOT_FOUND_ENTRIES, makeBitbucketNotFoundMemory } from "./bitbucketNotFoundMemory.ts";

it("keeps every path of a sweep as large as the cap, and drops the oldest past it", () => {
  const memory = makeBitbucketNotFoundMemory();
  const path = (index: number) =>
    `https://api.test.local/2.0/repositories/acme/web/pullrequests/${index}`;
  for (let index = 0; index < MAX_NOT_FOUND_ENTRIES; index += 1) {
    memory.record("token", path(index), 0, false);
  }
  for (let index = 0; index < MAX_NOT_FOUND_ENTRIES; index += 1) {
    assert.isNotNull(memory.refusal("token", path(index), 1));
  }
  memory.record("token", path(MAX_NOT_FOUND_ENTRIES), 0, false);
  assert.isNull(memory.refusal("token", path(0), 1));
  assert.isNotNull(memory.refusal("token", path(1), 1));
});
