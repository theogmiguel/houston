import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import {
  HelpDocsUnavailableError,
  HelpDocsUnreadableError,
  loadHelpIndex,
} from "../helpDocsFiles.ts";
import * as HelpHandlers from "./handlers.ts";
import { HELP_SEARCH_DEFAULT_LIMIT, HoustonHelpToolkit } from "./tools.ts";

const layerTools = McpToolAccess.HandlersLayer.layer(HelpHandlers.layer).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:help"),
        requestNamespace: "provider:help",
        thread: {
          threadId: ThreadId.make("thread:help"),
          providerSessionId: "provider:help",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
    ),
  ),
);

const search = (params: { readonly query: string; readonly limit?: number }) =>
  Effect.gen(function* () {
    const toolkit = yield* HoustonHelpToolkit;
    return yield* toolkit.handle("houston_help_search", params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

type Results = {
  readonly results: ReadonlyArray<{
    readonly page: string;
    readonly section: string;
    readonly settingsPaths: ReadonlyArray<string>;
    readonly text: string;
  }>;
  readonly hint?: string;
};

it.effect("answers a how-do-I question with the section and its settings path", () =>
  Effect.gen(function* () {
    const found = (yield* search({ query: "defaultAutoPull" })) as Results;
    expect(found.results).toHaveLength(HELP_SEARCH_DEFAULT_LIMIT);
    expect(found.hint).toBeUndefined();
    expect(found.results[0]).toMatchObject({
      page: "Settings",
      settingsPaths: [
        "Settings ▸ Connections ▸ Source control and issue trackers",
        "Settings ▸ Threads ▸ Commits and merging",
        "Settings ▸ Threads ▸ New threads ▸ Automatically pull",
      ],
    });
  }).pipe(Effect.provide(layerTools)),
);

it.effect("honors the limit and says what to try when nothing matches", () =>
  Effect.gen(function* () {
    expect(((yield* search({ query: "notifications", limit: 1 })) as Results).results).toHaveLength(
      1,
    );
    const none = (yield* search({ query: "zzzqqq" })) as Results;
    expect(none.results).toEqual([]);
    expect(none.hint).toContain('No section matched "zzzqqq"');
    expect(none.hint).toContain("Keybindings");
  }).pipe(Effect.provide(layerTools)),
);

it.effect("names every folder it looked in when the docs are not installed", () =>
  Effect.gen(function* () {
    const error = yield* loadHelpIndex(["/nonexistent/docs", "/nonexistent/docs/user"]).pipe(
      Effect.flip,
    );
    expect(error).toBeInstanceOf(HelpDocsUnavailableError);
    expect(error.message).toBe(
      'Houston\'s user documentation is not installed: no Markdown files in /nonexistent/docs or /nonexistent/docs/user. The build copies docs/user into "docs" beside the server.',
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("fails naming a page it cannot read, and reads the folder again next time", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "houston-help-" });
    yield* fs.writeFileString(path.join(dir, "a.md"), "# A\n\nAlpha.");
    // A folder named like a page cannot be read as one on any platform.
    yield* fs.makeDirectory(path.join(dir, "broken.md"));
    const error = yield* loadHelpIndex([dir]).pipe(Effect.flip);
    expect(error).toBeInstanceOf(HelpDocsUnreadableError);
    expect(error.message).toContain(path.join(dir, "broken.md"));

    yield* fs.remove(path.join(dir, "broken.md"));
    yield* fs.writeFileString(path.join(dir, "broken.md"), "# B\n\nBeta.");
    const index = yield* loadHelpIndex([dir]);
    expect(index.documents.map(({ title }) => title)).toEqual(["A", "B"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
