import { describe, expect, it } from "vite-plus/test";

import type { HoustonWorkflowApprovalDetail } from "@houston-app/contracts";

import { DETAIL_RELEASE } from "../../../test/workflowFixtures";
import { resolveApprovalDetail } from "./workflowApprovalDetail.logic";

const hashed = (hash: string): HoustonWorkflowApprovalDetail => ({
  ...DETAIL_RELEASE,
  approval: { ...DETAIL_RELEASE.approval, hash },
});

describe("resolveApprovalDetail", () => {
  it("shows the detail of the hash the request covers", () => {
    const detail = hashed("aaaa1111");
    expect(
      resolveApprovalDetail(
        { data: detail, error: null, isPending: false },
        "deploy.ts",
        "aaaa1111",
      ),
    ).toEqual({ kind: "ready", detail });
  });

  it("does not show the last success of an earlier hash while the file is read again", () => {
    const view = resolveApprovalDetail(
      { data: hashed("aaaa1111"), error: null, isPending: true },
      "deploy.ts",
      "bbbb2222",
    );
    expect(view).toEqual({ kind: "loading" });
  });

  it("does not show the last success of an earlier hash after the read failed", () => {
    const view = resolveApprovalDetail(
      { data: hashed("aaaa1111"), error: "connection lost", isPending: false },
      "deploy.ts",
      "bbbb2222",
    );
    expect(view).toEqual({ kind: "failed", message: "Could not read deploy.ts: connection lost" });
  });

  it("names both hashes when the file settled on another one than the request covers", () => {
    const view = resolveApprovalDetail(
      { data: hashed("aaaa1111"), error: null, isPending: false },
      "deploy.ts",
      "bbbb2222",
    );
    expect(view.kind).toBe("changed");
    expect(view).toMatchObject({ message: expect.stringContaining("aaaa1111") });
    expect(view).toMatchObject({ message: expect.stringContaining("bbbb2222") });
  });

  it("shows a file read without a request's hash to check against", () => {
    const detail = hashed("aaaa1111");
    expect(
      resolveApprovalDetail({ data: detail, error: null, isPending: false }, "deploy.ts", null),
    ).toEqual({ kind: "ready", detail });
  });
});
