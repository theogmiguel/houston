import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectEnrichment from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const SIMULATED_MINUTES = 100;
// Shell snapshots ask for every project roughly this often (23,257 asks per 100 minutes on one install).
const SWEEP_EVERY_SECONDS = 10;
const ROOT_KINDS = { withRemote: 10, localOnly: 25, notGit: 5 } as const;

const output = (stdout: string, code: number): ProcessRunner.ProcessRunOutput =>
  ({
    stdout,
    stderr: "",
    code,
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  }) as unknown as ProcessRunner.ProcessRunOutput;

it.effect("keeps git spawns bounded while shell reads poll every project for 100 minutes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "houston-polling-test-" });
    const roots: Array<{ readonly path: string; readonly kind: keyof typeof ROOT_KINDS }> = [];
    for (const [kind, count] of Object.entries(ROOT_KINDS) as Array<
      [keyof typeof ROOT_KINDS, number]
    >) {
      for (let index = 0; index < count; index += 1) {
        const path = `${base}/${kind}-${index}`;
        yield* fileSystem.makeDirectory(path, { recursive: true });
        roots.push({ path, kind });
      }
    }
    const spawns = yield* Ref.make(0);
    const faviconCalls = yield* Ref.make(0);
    const runner = ProcessRunner.ProcessRunner.of({
      run: (input) =>
        Ref.update(spawns, (count) => count + 1).pipe(
          Effect.as(
            (() => {
              const cwd = String(input.args[1]);
              const isRemote = input.args.includes("remote");
              if (cwd.includes("notGit")) return output("", 128);
              if (!isRemote) return output(`${cwd}\n`, 0);
              return cwd.includes("withRemote")
                ? output(`origin\thttps://example.test/${cwd.split("/").pop()}.git (fetch)\n`, 0)
                : output("", 0);
            })(),
          ),
        ),
    });
    const favicon = Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
      invalidate: () => Effect.void,
      resolvePath: () =>
        Ref.update(faviconCalls, (count) => count + 1).pipe(
          Effect.as({ _tag: "NotFound" as const }),
        ),
    });
    const identity = Layer.effect(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      RepositoryIdentityResolver.make(),
    ).pipe(Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)));
    const enrichment = Layer.effect(
      ProjectEnrichment.ProjectEnrichmentService,
      ProjectEnrichment.make(),
    ).pipe(Layer.provide(Layer.mergeAll(favicon, identity)));

    yield* Effect.gen(function* () {
      const service = yield* ProjectEnrichment.ProjectEnrichmentService;
      const settle = Effect.forEach(Array.from({ length: 30 }), () => Effect.yieldNow, {
        discard: true,
      });
      let getAvailableCalls = 0;
      for (let tick = 0; tick < (SIMULATED_MINUTES * 60) / SWEEP_EVERY_SECONDS; tick += 1) {
        yield* Effect.forEach(roots, (root) => service.getAvailable(root.path), {
          discard: true,
        });
        getAvailableCalls += roots.length;
        yield* settle;
        yield* TestClock.adjust(`${SWEEP_EVERY_SECONDS} seconds`);
      }
      const spawned = yield* Ref.get(spawns);
      const favicons = yield* Ref.get(faviconCalls);
      assert.equal(getAvailableCalls, 24_000);
      assert.equal(favicons, 280);
      // Measured 3306 spawns with a one-minute negative cache and 915 with five minutes.
      assert.isBelow(spawned, 1500);
    }).pipe(Effect.provide(enrichment));
  }).pipe(Effect.provide(NodeServices.layer)),
);
