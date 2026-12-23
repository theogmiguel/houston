import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { keepLicenceComments } from "./lib/keep-licence-comments.ts";

NodeTest.test("licence notices in doc comments are marked as legal comments", () => {
  const { transform } = keepLicenceComments();
  const notice = "/**\n * Vendored.\n *\n * Copyright (c) 2022 Someone\n */\nexport {};";
  NodeAssert.deepEqual(transform(notice), { code: notice.replace("/**", "/*!"), map: null });
  NodeAssert.equal(transform("/**\n * Plain docs.\n */\n// Copyright (c)"), null);
  NodeAssert.equal(transform('const glob = "src/**";\n/*\n * Copyright (c)\n */'), null);
});
