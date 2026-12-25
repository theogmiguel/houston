import type { EnvironmentProject } from "@houston-app/client-runtime/state/shell";
import type { EnvironmentId } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveOnlyProjectRef } from "./useHandleNewThread";

const environmentId = "env-1" as EnvironmentId;

function project(id: string, overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    id,
    environmentId,
    title: id,
    workspaceRoot: `/work/${id}`,
    archivedAt: null,
    ...overrides,
  } as unknown as EnvironmentProject;
}

const scratch = project("scratch", { isScratch: true });
const archived = project("archived", { archivedAt: "2026-01-01T00:00:00.000Z" });

describe("resolveOnlyProjectRef", () => {
  it("names the only real project, skipping scratch and archived ones", () => {
    expect(resolveOnlyProjectRef([scratch, project("real"), archived])).toEqual({
      environmentId,
      projectId: "real",
    });
  });

  it("names none when there is a choice to make", () => {
    expect(resolveOnlyProjectRef([project("one"), project("two")])).toBeNull();
  });

  it("names none when no real project exists", () => {
    expect(resolveOnlyProjectRef([])).toBeNull();
    expect(resolveOnlyProjectRef([scratch, archived])).toBeNull();
  });
});
