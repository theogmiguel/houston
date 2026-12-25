import { assert, it } from "@effect/vitest";

import { printable } from "./approvalCli.ts";

it("what the server sends is printed with no character a terminal would act on", () => {
  const printed = printable("ok\u001b[2J\rhidden‮");
  assert.notMatch(printed, /[\u001b\r‮]/);
  assert.include(printed, "\\u{001B}");
});

it("plain text is printed as it is", () => {
  assert.equal(printable("release.ts  abc123"), "release.ts  abc123");
});
