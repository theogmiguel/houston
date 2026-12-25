import { describe, expect, it } from "@effect/vitest";

import { storedHeaders } from "./hookRequest.ts";

describe("workflow hook request", () => {
  it("keeps event and delivery headers and drops every credential", () => {
    expect(
      storedHeaders({
        Authorization: "Bearer secret",
        cookie: "session=1",
        "X-Hub-Signature-256": "sha256=abc",
        "x-api-key": "k",
        "x-gitlab-token": "t",
        "x-github-event": "push",
        "X-GitHub-Delivery": "d1",
        "content-type": "application/json",
      }),
    ).toEqual({
      "x-github-event": "push",
      "x-github-delivery": "d1",
      "content-type": "application/json",
    });
  });
});
