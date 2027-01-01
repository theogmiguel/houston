import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";

import * as RecordingTracer from "../observability/testing/RecordingTracer.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as HoustonProjectFileLoader from "./HoustonProjectFileLoader.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(HoustonProjectFileLoader.layer),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "houston-project-favicon-",
  });
});

const writeTextFile = Effect.fn("writeTextFile")(function* (
  cwd: string,
  relativePath: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolutePath = path.join(cwd, relativePath);
  yield* fileSystem
    .makeDirectory(path.dirname(absolutePath), { recursive: true })
    .pipe(Effect.orDie);
  yield* fileSystem.writeFileString(absolutePath, contents).pipe(Effect.orDie);
});

const makeResolverWithFileSystem = (fileSystem: FileSystem.FileSystem) => {
  const layerFileSystem = Layer.succeed(FileSystem.FileSystem, fileSystem);
  return ProjectFaviconResolver.make.pipe(
    Effect.provide([
      WorkspacePaths.layer.pipe(Layer.provide(layerFileSystem)),
      HoustonProjectFileLoader.layer.pipe(Layer.provide(layerFileSystem)),
    ]),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
  );
};

const resolvedPath = (resolution: ProjectFaviconResolver.ProjectFaviconResolution) =>
  resolution._tag === "Found" ? resolution.path : null;

it.layer(layerTest)("ProjectFaviconResolverLive", (it) => {
  describe("resolvePath", () => {
    it.effect("finds a favicon added after a cached miss once the workspace is invalidated", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;

        // A clone's project exists while its folder is still empty.
        expect(resolvedPath(yield* resolver.resolvePath(cwd))).toBeNull();
        yield* writeTextFile(cwd, "favicon.ico", "icon");
        expect(resolvedPath(yield* resolver.resolvePath(cwd))).toBeNull();

        yield* resolver.invalidate(cwd);
        expect(resolvedPath(yield* resolver.resolvePath(cwd))).toBe(path.join(cwd, "favicon.ico"));
      }),
    );

    it.effect("falls back at once when a cached favicon is deleted", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "favicon.svg", "<svg>favicon</svg>");

        expect(resolvedPath(yield* resolver.resolvePath(cwd))).not.toBeNull();

        yield* fileSystem.remove(path.join(cwd, "favicon.svg")).pipe(Effect.orDie);

        expect(resolvedPath(yield* resolver.resolvePath(cwd))).toBeNull();
      }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("prefers a houston.json iconPath over well-known files", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "houston.json", '{ "iconPath": "brand/mark.svg" }');
        yield* writeTextFile(cwd, "brand/mark.svg", "<svg>mark</svg>");
        yield* writeTextFile(cwd, "favicon.svg", "<svg>favicon</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).not.toBeNull();
        expect(resolved).toBe(path.join(cwd, "brand", "mark.svg"));
      }),
    );

    it.effect("uses a saved project favicon override", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "brand/custom.svg", "<svg>custom</svg>");
        yield* writeTextFile(cwd, "favicon.svg", "<svg>automatic</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd, "brand/custom.svg"));

        expect(resolved).not.toBeNull();
        expect(resolved).toBe(path.join(cwd, "brand", "custom.svg"));
      }),
    );

    it.effect("uses a saved project favicon outside the workspace", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        const pictures = yield* makeTempDir;
        yield* writeTextFile(pictures, "custom.png", "image");
        const externalPath = path.join(pictures, "custom.png");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd, externalPath));

        expect(resolved).toBe(externalPath);
      }),
    );

    it.effect("falls back when a saved override is missing from a checkout", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "favicon.svg", "<svg>automatic</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd, "brand/missing.svg"));

        expect(resolved).not.toBeNull();
        expect(resolved).toContain("favicon.svg");
      }),
    );

    it.effect("ignores invalid houston.json files", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "houston.json", "{ not json");
        yield* writeTextFile(cwd, "favicon.svg", "<svg>favicon</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).not.toBeNull();
        expect(resolved).toContain("favicon.svg");
      }),
    );

    it.effect("does not resolve a houston.json iconPath outside the workspace root", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const parent = yield* makeTempDir;
        const cwd = `${parent}/app`;
        yield* writeTextFile(parent, "secret.svg", "<svg>secret</svg>");
        yield* writeTextFile(cwd, "houston.json", '{ "iconPath": "../secret.svg" }');

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).toBeNull();
      }),
    );

    it.effect("resolves icon hrefs from project source files", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "index.html", '<link rel="icon" href="/brand/logo.svg">');
        yield* writeTextFile(cwd, "public/brand/logo.svg", "<svg>brand</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).not.toBeNull();
        expect(resolved).toBe((yield* Path.Path).join(cwd, "public", "brand", "logo.svg"));
      }),
    );

    it.effect("resolves icon hrefs from object-literal route metadata", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(
          cwd,
          "src/routes/__root.tsx",
          `export const Route = createRootRoute({
  head: () => ({
    links: [
      { rel: "stylesheet", href: "/app.css" },
      { rel: "icon", href: "/brand/logo.svg" },
    ],
  }),
});`,
        );
        yield* writeTextFile(cwd, "public/brand/logo.svg", "<svg>brand</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).not.toBeNull();
        expect(resolved).toBe((yield* Path.Path).join(cwd, "public", "brand", "logo.svg"));
      }),
    );

    // regression: #5538 favicon resolution pinned the event loop
    it.effect("skips icon metadata without an href and keeps scanning", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(
          cwd,
          "src/root.tsx",
          `const links = [{ rel: "icon" }, { rel: "icon", href: "/brand/logo.svg" }];`,
        );
        yield* writeTextFile(cwd, "public/brand/logo.svg", "<svg>brand</svg>");

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).not.toBeNull();
        expect(resolved).toBe((yield* Path.Path).join(cwd, "public", "brand", "logo.svg"));
      }),
    );

    it.effect("returns a found favicon without waiting for lower-ranked probes", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "favicon.svg", "<svg>root</svg>");
        const stuckPath = path.join(cwd, "favicon.ico");
        const resolver = yield* makeResolverWithFileSystem(
          FileSystem.FileSystem.of({
            ...fileSystem,
            stat: (filePath) => (filePath === stuckPath ? Effect.never : fileSystem.stat(filePath)),
          }),
        );

        expect(resolvedPath(yield* resolver.resolvePath(cwd))).toBe(path.join(cwd, "favicon.svg"));
      }),
    );

    it.effect(
      "treats a missing workspace root as no favicon without failed spans or re-probing",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const parent = yield* makeTempDir;
          const missing = path.join(parent, "removed-worktree");
          const normalizeCalls = yield* Ref.make(0);
          const realWorkspacePaths = yield* Effect.service(WorkspacePaths.WorkspacePaths).pipe(
            Effect.provide(WorkspacePaths.layer),
          );
          const countingWorkspacePaths = WorkspacePaths.WorkspacePaths.of({
            normalizeWorkspaceRoot: (workspaceRoot, options) =>
              Ref.update(normalizeCalls, (count) => count + 1).pipe(
                Effect.andThen(realWorkspacePaths.normalizeWorkspaceRoot(workspaceRoot, options)),
              ),
            normalizeWorkspaceRootIfExists: (workspaceRoot) =>
              Ref.update(normalizeCalls, (count) => count + 1).pipe(
                Effect.andThen(realWorkspacePaths.normalizeWorkspaceRootIfExists(workspaceRoot)),
              ),
            resolveRelativePathWithinRoot: realWorkspacePaths.resolveRelativePathWithinRoot,
          });
          const resolver = yield* ProjectFaviconResolver.make.pipe(
            Effect.provide(HoustonProjectFileLoader.layer),
            Effect.provideService(WorkspacePaths.WorkspacePaths, countingWorkspacePaths),
          );
          const recording = RecordingTracer.make();

          yield* Effect.gen(function* () {
            for (let attempt = 0; attempt < 4; attempt += 1) {
              expect(yield* resolver.resolvePath(missing)).toEqual({
                _tag: "WorkspaceRootMissing",
              });
            }
          }).pipe(Effect.withTracer(recording.tracer));

          expect(yield* Ref.get(normalizeCalls)).toBe(1);
          expect(
            recording.ended.filter(
              (span) => span.status._tag === "Ended" && Exit.isFailure(span.status.exit),
            ),
          ).toEqual([]);
        }),
    );

    it.effect("rechecks a missing root after the short negative TTL or invalidation", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const parent = yield* makeTempDir;

        const expiredRoot = path.join(parent, "remounted-worktree");
        expect(yield* resolver.resolvePath(expiredRoot)).toEqual({
          _tag: "WorkspaceRootMissing",
        });
        yield* writeTextFile(expiredRoot, "favicon.svg", "<svg>restored</svg>");
        yield* TestClock.adjust("61 seconds");
        expect(yield* resolver.resolvePath(expiredRoot)).toEqual({
          _tag: "Found",
          path: path.join(expiredRoot, "favicon.svg"),
        });

        const invalidatedRoot = path.join(parent, "restored-worktree");
        expect(yield* resolver.resolvePath(invalidatedRoot)).toEqual({
          _tag: "WorkspaceRootMissing",
        });
        yield* writeTextFile(invalidatedRoot, "favicon.svg", "<svg>restored</svg>");
        yield* resolver.invalidate(invalidatedRoot);
        expect(yield* resolver.resolvePath(invalidatedRoot)).toEqual({
          _tag: "Found",
          path: path.join(invalidatedRoot, "favicon.svg"),
        });
      }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("skips icon metadata paths outside the workspace", () =>
      Effect.gen(function* () {
        const resolver = yield* ProjectFaviconResolver.ProjectFaviconResolver;
        const cwd = yield* makeTempDir;
        yield* writeTextFile(cwd, "index.html", '<link rel="icon" href="../../secret.svg">');

        const resolved = resolvedPath(yield* resolver.resolvePath(cwd));

        expect(resolved).toBeNull();
      }),
    );
  });
});
