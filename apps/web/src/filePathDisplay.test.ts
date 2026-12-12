import { describe, expect, it } from "vite-plus/test";

import { splitChangePath } from "./filePathDisplay";

describe("splitChangePath", () => {
  it.each([
    { path: "CHANGELOG.md", dir: "", name: "CHANGELOG.md" },
    { path: "atlas-api/CHANGELOG.md", dir: "atlas-api/", name: "CHANGELOG.md" },
    { path: "atlas/apps/web/chat/Row.tsx", dir: "…/chat/", name: "Row.tsx" },
    {
      path: "/tmp/claude-1000/-home-theo--houston-v2-scratch/d7bca/survey-cases-cleanup.py",
      dir: "…/d7bca/",
      name: "survey-cases-cleanup.py",
    },
  ])("keeps the file name and the nearest folder of $path", ({ path, dir, name }) => {
    expect(splitChangePath(path)).toEqual({ dir, name });
  });
});
