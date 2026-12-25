import {
  ProjectId,
  PullRequestOperationError,
  PullRequestUnavailableError,
  SourceControlProviderKind,
  ThreadId,
  type OrchestrationV2ServerCommand as OrchestrationCommand,
  type PullRequestActivity,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestRef,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@houston-app/contracts";
import { PullRequestProviderError } from "@houston-app/source-control-core/server/PullRequestProvider";
import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";

import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";

const NOW = "2026-08-28T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("watch-project");
const THREAD_ID = ThreadId.make("watch-thread");

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(3));

const watchStartedAt = "2026-08-28T11:00:00.000Z";

function makeWatch(overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch {
  return {
    startedAt: watchStartedAt,
    headSha: "abc1234def",
    failedChecks: [],
    passed: false,
    passedChecks: [],
    remarksThrough: "2026-08-28T11:00:00.000Z",
    remarkIds: [],
    conflicting: false,
    wakes: 0,
    ...overrides,
  };
}

function makeLink(
  overrides: Partial<ThreadPullRequestLink> = {},
  watch: ThreadPullRequestWatch = makeWatch(),
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "owner/repository",
    number: 7,
    url: "https://github.com/owner/repository/pull/7",
    source: "agent",
    linkedAt: "2026-08-28T10:00:00.000Z",
    snapshot: {
      state: "open",
      title: "Watched pull request",
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: "2026-08-28T11:00:00.000Z",
      syncedAt: "2026-08-28T11:30:00.000Z",
    },
    stack: null,
    watch,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    capabilities: {
      diff: true,
      comment: true,
      actions: [],
      mergeMethods: [],
      search: false,
      checksAlwaysReport: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      resolve: true,
      verdicts: [],
      requestReviewers: false,
    },
    projectId: PROJECT_ID,
    projectTitle: "Watch",
    workspaceRoot: "/workspace/watch",
    repository: "owner/repository",
    number: 7,
    title: "Watched pull request",
    body: "",
    url: "https://github.com/owner/repository/pull/7",
    author: { login: "agent-user", name: null, avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    headBranch: "feature",
    headSha: "abc1234def",
    baseBranch: "main",
    createdAt: "2026-08-28T10:00:00.000Z",
    updatedAt: NOW,
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [{ name: "build", status: "pending", description: null, url: null, required: true }],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    viewer: "agent-user",
    ...overrides,
  };
}

const rateLimited = (operation: string, retryAt: number) =>
  new PullRequestOperationError({
    operation,
    detail: "host rate limit",
    cause: new PullRequestProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation,
      reason: "rate-limited",
      detail: "host rate limit",
      retryAt,
    }),
  });

type PausedOptions = { readonly allowPaused?: boolean } | undefined;

type WatchSyncCommand = Extract<
  OrchestrationCommand,
  { readonly type: "thread.pull-request-watch.sync" }
>;

interface HarnessOptions {
  readonly link?: ThreadPullRequestLink;
  readonly fingerprint?: (
    input: PullRequestRef,
    options: PausedOptions,
  ) => Effect.Effect<
    { status: string; remarks: string } | null,
    PullRequestService.PullRequestError
  >;
  readonly detail?: (
    input: PullRequestRef,
    options: PausedOptions,
  ) => Effect.Effect<PullRequestDetail, PullRequestService.PullRequestError>;
  readonly activity?: (
    input: PullRequestRef,
    options: PausedOptions,
  ) => Effect.Effect<PullRequestActivity, PullRequestService.PullRequestError>;
}

const emptyActivity = {
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
};

const newRemark = (createdAt: string): PullRequestComment => ({
  id: `remark-${createdAt}`,
  kind: "review-comment",
  author: { login: "reviewer", name: null, avatarUrl: null },
  body: "Please rename this.",
  createdAt,
  url: null,
  path: null,
  reviewState: null,
});

const makeHarness = Effect.fn("makePullRequestWatchHarness")(function* (
  options: HarnessOptions = {},
) {
  const links = yield* Ref.make<ReadonlyArray<ThreadPullRequestLink>>([options.link ?? makeLink()]);
  const commands = yield* Ref.make<ReadonlyArray<WatchSyncCommand>>([]);
  const fingerprintCalls = yield* Ref.make<ReadonlyArray<PausedOptions>>([]);
  const detailCalls = yield* Ref.make<ReadonlyArray<PausedOptions>>([]);
  const activityCalls = yield* Ref.make<ReadonlyArray<PausedOptions>>([]);
  const threadCommentCalls = yield* Ref.make<ReadonlyArray<PausedOptions>>([]);

  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) => {
    if (command.type !== "thread.pull-request-watch.sync") {
      return Effect.die(new Error(`Unexpected command: ${command.type}`));
    }
    return Ref.update(commands, (recorded) => [...recorded, command]).pipe(
      Effect.as({ sequence: 1, storedEvents: [] }),
    );
  };

  const layer = PullRequestWatchReactor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: (input, readOptions) =>
            Ref.update(fingerprintCalls, (calls) => [...calls, readOptions]).pipe(
              Effect.andThen(options.fingerprint?.(input, readOptions) ?? Effect.succeed(null)),
            ),
          detail: (input, readOptions) =>
            Ref.update(detailCalls, (calls) => [...calls, readOptions]).pipe(
              Effect.andThen(options.detail?.(input, readOptions) ?? Effect.succeed(makeDetail())),
            ),
          activity: (input, readOptions) =>
            Ref.update(activityCalls, (calls) => [...calls, readOptions]).pipe(
              Effect.andThen(
                options.activity?.(input, readOptions) ?? Effect.succeed(emptyActivity),
              ),
            ),
          threadComments: (_input, readOptions) =>
            Ref.update(threadCommentCalls, (calls) => [...calls, readOptions]).pipe(
              Effect.as({ comments: [], nextCursor: null }),
            ),
          invalidate: () => Effect.void,
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadsWithPullRequests: () =>
            Ref.get(links).pipe(
              Effect.map((current) => [
                {
                  id: THREAD_ID,
                  projectId: PROJECT_ID,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: THREAD_ID,
                  },
                  settledOverride: null,
                  settledAt: null,
                  pullRequests: current,
                },
              ]),
            ),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({ dispatch }),
        Layer.succeed(SecureRandom.SecureRandom, testCrypto),
      ),
    ),
  );

  const applyCommands = Effect.gen(function* () {
    const recorded = yield* Ref.get(commands);
    yield* Ref.update(links, (current) =>
      current.map((link) => {
        const command = recorded.findLast(
          (candidate) => candidate.threadId === THREAD_ID && candidate.number === link.number,
        );
        if (command === undefined) return link;
        const { watch: _watch, ...rest } = link;
        return command.watch === null || command.watch === undefined
          ? rest
          : { ...rest, watch: command.watch };
      }),
    );
    yield* Ref.set(commands, recorded);
  });

  return {
    layer,
    links,
    commands,
    fingerprintCalls,
    detailCalls,
    activityCalls,
    threadCommentCalls,
    applyCommands,
  };
});

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

const wakesOf = (fixture: Harness) =>
  Ref.get(fixture.commands).pipe(
    Effect.map((commands) =>
      commands.flatMap((command) =>
        command.wake === undefined
          ? []
          : [{ text: command.wake.text, number: command.number, watch: command.watch }],
      ),
    ),
  );

const passedDetail = () =>
  makeDetail({
    checks: [{ name: "build", status: "success", description: null, url: null, required: true }],
  });

describe("PullRequestWatchReactor rate-limit pause", () => {
  it.effect("bypasses a renewed pause at the first retry time and wakes on finished checks", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let bypassed = false;
        const fixture = yield* makeHarness({
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) {
                bypassed = true;
                return { status: "open pending", remarks: "none" };
              }
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: (_input, options) =>
            Effect.suspend(() => {
              assert.isTrue(options?.allowPaused === true);
              assert.isTrue(bypassed);
              return Effect.succeed(passedDetail());
            }),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          // t+0: paused until t+2m, no bypass yet.
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          assert.deepStrictEqual(yield* Ref.get(fixture.fingerprintCalls), [undefined]);
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), []);
          assert.deepStrictEqual(yield* wakesOf(fixture), []);

          // t+2m: the first retry time has passed and the pause was renewed (retryAt moved),
          // so one bypass sweep reads everything under the allowance and wakes once.
          yield* TestClock.adjust("2 minutes");
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          assert.deepStrictEqual(yield* Ref.get(fixture.fingerprintCalls), [
            undefined,
            undefined,
            {
              allowPaused: true,
            },
          ]);
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [{ allowPaused: true }]);
          assert.deepStrictEqual(yield* Ref.get(fixture.activityCalls), [{ allowPaused: true }]);
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "check passed");
          // The watch stays on after the wake.
          assert.isDefined(wakes[0]?.watch);
          const [link] = yield* Ref.get(fixture.links);
          assert.isDefined(link?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("bounds bypass sweeps under renewal and wakes once for a long unread pause", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          fingerprint: (_input, _options) =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () => Effect.die("detail must not be read while every fingerprint is paused"),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          for (let index = 0; index < 31; index += 1) {
            yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
            yield* TestClock.adjust("2 minutes");
          }

          const fingerprintCalls = yield* Ref.get(fixture.fingerprintCalls);
          const bypasses = fingerprintCalls.filter((options) => options?.allowPaused === true);
          // Exactly one bypass sweep per 15 minutes over the hour, never one per sweep.
          assert.strictEqual(bypasses.length, 4);
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), []);

          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "github.com");
          assert.include(wakes[0]?.text ?? "", "rate-limit");
          assert.include(wakes[0]?.text ?? "", "Check the pull request yourself");
          assert.isDefined(wakes[0]?.watch);
          const [link] = yield* Ref.get(fixture.links);
          assert.isDefined(link?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("bounds bypass sweeps and wakes once for a long pause without a fingerprint", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          link: makeLink({
            host: "bitbucket.org",
            repository: "acme/web",
            url: "https://bitbucket.org/acme/web/pull-requests/7",
          }),
          fingerprint: () => Effect.succeed(null),
          detail: () =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("detail", now + 120_000);
            }),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          for (let index = 0; index < 31; index += 1) {
            yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
            yield* TestClock.adjust("2 minutes");
          }
          const detailCalls = yield* Ref.get(fixture.detailCalls);
          const bypasses = detailCalls.filter((options) => options?.allowPaused === true);
          // One bypass sweep per 15 minutes over the hour, each preceded by a normal read.
          assert.strictEqual(bypasses.length, 4);
          assert.isTrue(detailCalls.length > bypasses.length);
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "bitbucket.org");
          const [link] = yield* Ref.get(fixture.links);
          assert.isDefined(link?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("wakes once on a new remark in a bypass sweep", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) return { status: "open pending", remarks: "none" };
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () => Effect.succeed(makeDetail()),
          activity: () =>
            Effect.succeed({
              ...emptyActivity,
              commentCount: 1,
              comments: [newRemark("2026-08-28T11:30:00.000Z")],
            }),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          assert.deepStrictEqual(yield* wakesOf(fixture), []);
          yield* TestClock.adjust("2 minutes");
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "new comment");
          assert.isDefined(wakes[0]?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("wakes once on a moved head in a bypass sweep", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) return { status: "open pending", remarks: "none" };
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () =>
            Effect.succeed(
              makeDetail({
                headSha: "9999999aaa",
                checks: [
                  {
                    name: "build",
                    status: "success",
                    description: null,
                    url: null,
                    required: true,
                  },
                ],
              }),
            ),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          assert.deepStrictEqual(yield* wakesOf(fixture), []);
          yield* TestClock.adjust("2 minutes");
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "9999999");
          assert.isDefined(wakes[0]?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("re-arms the fallback wake after a successful read ends the pause", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let phase: "paused" | "open" = "paused";
        const fixture = yield* makeHarness({
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) {
                const now = yield* Clock.currentTimeMillis;
                return yield* rateLimited("watchFingerprint", now + 120_000);
              }
              if (phase === "open") return { status: "open pending", remarks: "none" };
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () => Effect.succeed(makeDetail()),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const run = () => reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          for (let index = 0; index < 12; index += 1) {
            yield* run();
            yield* TestClock.adjust("2 minutes");
          }
          assert.strictEqual((yield* wakesOf(fixture)).length, 1);

          // The pause ends: the next sweep reads without the allowance and re-arms.
          phase = "open";
          for (let index = 0; index < 3; index += 1) {
            yield* run();
            yield* TestClock.adjust("2 minutes");
          }
          assert.strictEqual((yield* wakesOf(fixture)).length, 1);
          // A read after the pause ended is a normal read, never one under the allowance.
          assert.isTrue(
            (yield* Ref.get(fixture.detailCalls)).every((options) => options === undefined),
          );

          // A new pause, unread for 15 minutes, wakes once more.
          phase = "paused";
          for (let index = 0; index < 12; index += 1) {
            yield* run();
            yield* TestClock.adjust("2 minutes");
          }
          assert.strictEqual((yield* wakesOf(fixture)).length, 2);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect(
    "reads a watch with no fingerprint under the allowance while the pause is renewed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse(NOW));
          const retryAt = Date.parse(NOW) + 240_000;
          const fixture = yield* makeHarness({
            link: makeLink({
              host: "bitbucket.org",
              repository: "acme/web",
              url: "https://bitbucket.org/acme/web/pull-requests/7",
            }),
            fingerprint: () => Effect.succeed(null),
            detail: (_input, options) =>
              options?.allowPaused === true
                ? Effect.succeed(
                    makeDetail({
                      provider: SourceControlProviderKind.make("bitbucket"),
                      repository: "acme/web",
                      url: "https://bitbucket.org/acme/web/pull-requests/7",
                      checks: [
                        {
                          name: "build",
                          status: "failure",
                          description: null,
                          url: null,
                          required: true,
                        },
                      ],
                    }),
                  )
                : Effect.fail(rateLimited("detail", retryAt)),
          });

          yield* Effect.gen(function* () {
            const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
            const run = () => reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
            yield* run();
            assert.deepStrictEqual(yield* wakesOf(fixture), []);
            yield* TestClock.adjust("2 minutes");
            yield* run();
            assert.deepStrictEqual(yield* wakesOf(fixture), []);
            // At the retry time the renewed pause is read normally first, then under the
            // allowance, and the failed check wakes the thread.
            yield* TestClock.adjust("2 minutes");
            yield* run();
            assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [
              undefined,
              undefined,
              undefined,
              { allowPaused: true },
            ]);
            const wakes = yield* wakesOf(fixture);
            assert.strictEqual(wakes.length, 1);
            assert.include(wakes[0]?.text ?? "", "Checks failed");
          }).pipe(Effect.provide(fixture.layer));
        }),
      ),
  );

  it.effect("reads a pause that ended normally instead of spending the bypass", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let phase: "paused" | "open" = "paused";
        const fixture = yield* makeHarness({
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) {
                return { status: "open pending", remarks: "none" };
              }
              if (phase === "open") return { status: "open pending", remarks: "none" };
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () => Effect.succeed(makeDetail()),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const run = () => reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          yield* run();
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), []);

          // The pause ends at the first retry time: the read is normal, not under the
          // allowance, so the bypass slot stays unspent.
          yield* TestClock.adjust("2 minutes");
          phase = "open";
          yield* run();
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [undefined]);

          // A renewed pause gets its bypass at the next retry time, not 15 minutes later.
          yield* TestClock.adjust("2 minutes");
          phase = "paused";
          yield* run();
          yield* TestClock.adjust("2 minutes");
          yield* run();
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [
            undefined,
            { allowPaused: true },
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("reads a pause that ended normally for a host without a fingerprint", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let paused = true;
        const fixture = yield* makeHarness({
          link: makeLink({
            host: "bitbucket.org",
            repository: "acme/web",
            url: "https://bitbucket.org/acme/web/pull-requests/7",
          }),
          fingerprint: () => Effect.succeed(null),
          detail: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused === true) return yield* Effect.succeed(passedDetail());
              if (paused) {
                const now = yield* Clock.currentTimeMillis;
                return yield* rateLimited("detail", now + 120_000);
              }
              // A pending check keeps the next sweep reading, as a host without a fingerprint does.
              return yield* Effect.succeed(makeDetail());
            }),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const run = () => reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          yield* run();
          yield* TestClock.adjust("2 minutes");
          paused = false;
          yield* run();
          // The plain read succeeds, so no allowance read is made.
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [undefined, undefined]);

          // The unspent bypass still fires at once when the pause returns.
          yield* TestClock.adjust("2 minutes");
          paused = true;
          yield* run();
          yield* TestClock.adjust("2 minutes");
          yield* run();
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [
            undefined,
            undefined,
            undefined,
            undefined,
            { allowPaused: true },
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("stops the watch at once when the host needs credentials", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const requirement =
          "Bitbucket needs API credentials on the server. Add them in Settings → Connections → Source control and issue trackers.";
        const fixture = yield* makeHarness({
          link: makeLink({
            host: "bitbucket.org",
            repository: "acme/private",
            url: "https://bitbucket.org/acme/private/pull-requests/7",
          }),
          fingerprint: () => Effect.succeed(null),
          detail: () =>
            Effect.fail(
              new PullRequestUnavailableError({
                reason: "cli-missing",
                provider: SourceControlProviderKind.make("bitbucket"),
                requirement,
                cause: new PullRequestProviderError({
                  provider: SourceControlProviderKind.make("bitbucket"),
                  operation: "detail",
                  reason: "missing-tool",
                  detail: "Bitbucket needs API credentials on the server.",
                }),
              }),
            ),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", requirement);
          assert.isNull(wakes[0]?.watch);
          const [link] = yield* Ref.get(fixture.links);
          assert.isUndefined(link?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("keeps watching while paused without waking before the fallback is due", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        const fixture = yield* makeHarness({
          fingerprint: (_input, _options) =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 600_000);
            }),
        });
        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          yield* TestClock.adjust("4 minutes");
          yield* reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));
          assert.deepStrictEqual(yield* wakesOf(fixture), []);
          assert.deepStrictEqual(
            (yield* Ref.get(fixture.commands)).filter((command) => command.watch === null),
            [],
          );
          const [link] = yield* Ref.get(fixture.links);
          assert.isDefined(link?.watch);
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );

  it.effect("re-arms the fallback wake on a quiet successful read after a short pause", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW));
        let phase: "open" | "paused" = "open";
        const fixture = yield* makeHarness({
          link: makeLink({}, makeWatch({ passed: true, passedChecks: ["build"] })),
          fingerprint: (_input, options) =>
            Effect.gen(function* () {
              if (options?.allowPaused !== true && phase === "open") {
                return { status: "open passed", remarks: "none" };
              }
              const now = yield* Clock.currentTimeMillis;
              return yield* rateLimited("watchFingerprint", now + 120_000);
            }),
          detail: () => Effect.succeed(passedDetail()),
        });

        yield* Effect.gen(function* () {
          const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
          const run = () => reactor.sweep.pipe(Effect.andThen(fixture.applyCommands));

          // t+0: a successful read settles the watch, with nothing in flight.
          yield* run();
          assert.deepStrictEqual(yield* wakesOf(fixture), []);
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [undefined]);

          // t+2m: a short pause.
          yield* TestClock.adjust("2 minutes");
          phase = "paused";
          yield* run();
          assert.deepStrictEqual(yield* wakesOf(fixture), []);

          // t+4m to t+18m: the pause has ended but nothing changed, so the fingerprint
          // reads succeed and the detail read is skipped.
          phase = "open";
          for (let index = 0; index < 8; index += 1) {
            yield* TestClock.adjust("2 minutes");
            yield* run();
          }
          assert.deepStrictEqual(yield* Ref.get(fixture.detailCalls), [undefined]);
          assert.deepStrictEqual(yield* wakesOf(fixture), []);

          // t+20m: a new pause. The quiet successful reads re-armed the fallback, so it
          // waits the full window instead of reusing the first pause's start.
          yield* TestClock.adjust("2 minutes");
          phase = "paused";
          yield* run();
          assert.deepStrictEqual(yield* wakesOf(fixture), []);
          for (let index = 0; index < 7; index += 1) {
            yield* TestClock.adjust("2 minutes");
            yield* run();
            assert.deepStrictEqual(yield* wakesOf(fixture), []);
          }
          yield* TestClock.adjust("2 minutes");
          yield* run();
          const wakes = yield* wakesOf(fixture);
          assert.strictEqual(wakes.length, 1);
          assert.include(wakes[0]?.text ?? "", "for 16 minutes");
          assert.include(wakes[0]?.text ?? "", "rate-limiting");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
  );
});
