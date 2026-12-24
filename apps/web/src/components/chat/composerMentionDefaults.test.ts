import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  recentMentionModels,
  recentMentionThreads,
  threadChangedPaths,
} from "./composerMentionDefaults";

const environmentId = EnvironmentId.make("local");

const summary = (...paths: string[]) => ({ files: paths.map((path) => ({ path })) }) as never;

describe("threadChangedPaths", () => {
  it("lists the newest turn first, once each, up to three", () => {
    expect(threadChangedPaths([summary("a", "b"), summary("c", "a")])).toEqual(["c", "a", "b"]);
    expect(threadChangedPaths([summary("a", "b", "c", "d")])).toEqual(["a", "b", "c"]);
  });
});

describe("recentMentionThreads", () => {
  const shell = (id: string, at: string, patch: object = {}) =>
    ({
      id,
      environmentId,
      title: id,
      archivedAt: null,
      lineage: {},
      latestUserMessageAt: at,
      updatedAt: at,
      ...patch,
    }) as never;

  it("offers the latest two other live threads of a reachable machine", () => {
    const items = recentMentionThreads({
      shells: [
        shell("old", "2026-01-01"),
        shell("current", "2026-05-01"),
        shell("archived", "2026-04-01", { archivedAt: "2026-04-02" }),
        shell("elsewhere", "2026-04-01", { environmentId: EnvironmentId.make("other") }),
        shell("newest", "2026-03-01"),
        shell("second", "2026-02-01"),
      ],
      environmentId,
      linkedEnvironments: new Map(),
      excludeThreadId: "current" as never,
    });
    expect(items.map((item) => item.label)).toEqual(["newest", "second"]);
  });
});

describe("recentMentionModels", () => {
  const provider = (id: string) => ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(id),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      { slug: `${id}-1`, name: `${id} one`, isCustom: false, capabilities: null },
      { slug: `${id}-2`, name: `${id} two`, isCustom: false, capabilities: null },
    ],
    skills: [],
    slashCommands: [],
  });
  const instanceEntries = deriveProviderInstanceEntries([provider("codex"), provider("cursor")]);
  const modelOptionsByInstance = new Map(
    instanceEntries.map((entry) => [entry.instanceId, entry.models] as const),
  );

  it("puts favourites first, then each provider's first model", () => {
    const models = recentMentionModels({
      instanceEntries,
      modelOptionsByInstance,
      favorites: [{ provider: ProviderInstanceId.make("cursor"), model: "cursor-2" }],
    });
    expect(models.map((item) => item.model)).toEqual(["cursor-2", "codex-1"]);
  });
});
