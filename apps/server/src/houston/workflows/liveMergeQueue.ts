// The merge queue behind `WorkflowHouston`: a pull request is put in line through the queue's own
// service, and its place is read from the queue's snapshots, which the queue publishes whenever a
// row or its log changes.
import { type HoustonMergeQueueSnapshot } from "@houston-app/contracts/houston/mergeQueue";
import { ProjectId } from "@houston-app/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ProjectService from "../../project/ProjectService.ts";
import { isProjectPath } from "../../workflows/WorkflowAgents.ts";
import type { HoustonMergeQueueService } from "../mergeQueue/Service.ts";
import {
  type HoustonPullRequestAddress,
  type MergeQueuePosition,
  type WorkflowHouston,
  WorkflowHoustonError,
} from "./houstonServices.ts";

/**
 * How long a pull request that is neither in line nor in the log is given to show up as merged.
 * The queue takes the row out when GitHub has merged it and writes the merge to its log only after
 * it has read the base branch from the remote, which is a network call; a wait that decided in
 * between would call a landed pull request removed. Thirty seconds is several times a remote read
 * and short next to the hours a pull request spends in line.
 */
export const MERGE_LOG_GRACE = Duration.seconds(30);
// How often the log is read again while that grace runs.
const MERGE_LOG_LOOK = Duration.seconds(2);

const sameRepository = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

type Standing = "queued" | "merged" | "absent";

/** Where a pull request is in one snapshot of its project's queue. */
export const standingIn = (
  snapshot: Pick<HoustonMergeQueueSnapshot, "entries" | "log">,
  pullRequest: Pick<HoustonPullRequestAddress, "number" | "repository">,
): Standing => {
  const is = (row: { readonly number: number; readonly repository: string }) =>
    row.number === pullRequest.number && sameRepository(row.repository, pullRequest.repository);
  if (snapshot.entries.some(is)) return "queued";
  if (snapshot.log.some((row) => row.kind === "merge" && is(row))) return "merged";
  return "absent";
};

const queueFailure = (what: string) => (cause: { readonly message: string }) =>
  new WorkflowHoustonError({ reason: `${what}: ${cause.message}` });

/**
 * Where workflows reach the merge queue. The queue is built above the orchestration runtime that
 * holds the workflow engine (it reads and notifies threads through it), so the engine cannot take
 * the queue as a dependency; the server hands it over here once both exist, and a call before that
 * says so.
 */
export class MergeQueueLink extends Context.Service<
  MergeQueueLink,
  {
    readonly set: (queue: HoustonMergeQueueService["Service"]) => Effect.Effect<void>;
    readonly get: Effect.Effect<HoustonMergeQueueService["Service"], WorkflowHoustonError>;
  }
>()("@houston-app/cli/houston/workflows/liveMergeQueue/MergeQueueLink") {}

export const makeMergeQueueLink = Effect.gen(function* () {
  const held = yield* Ref.make(Option.none<HoustonMergeQueueService["Service"]>());
  return MergeQueueLink.of({
    set: Effect.fn("MergeQueueLink.set")(function* (queue) {
      yield* Ref.set(held, Option.some(queue));
    }),
    get: Effect.flatMap(Ref.get(held), (found) =>
      Effect.mapError(
        Effect.fromOption(found),
        () =>
          new WorkflowHoustonError({
            reason:
              "The merge queue is not reachable from workflows on this server: it was not handed to the workflow engine at startup.",
          }),
      ),
    ),
  });
});

export const layerMergeQueueLink = Layer.effect(MergeQueueLink, makeMergeQueueLink);

export const makeMergeQueue = (
  link: MergeQueueLink["Service"],
  projects: ProjectService.ProjectService["Service"],
): WorkflowHouston["Service"]["mergeQueue"] => {
  const projectIdOf = Effect.fn("WorkflowHouston.mergeQueue.projectIdOf")(function* (
    project: string,
  ) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(queueFailure("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowHoustonError({ reason: `No project is registered at ${project}.` });
    }
    return found.value.id;
  });

  const settled = Effect.fn("WorkflowHouston.mergeQueue.settled")(function* (
    queue: HoustonMergeQueueService["Service"],
    projectId: ProjectId,
    pullRequest: HoustonPullRequestAddress,
  ) {
    const looks = Math.ceil(Duration.toMillis(MERGE_LOG_GRACE) / Duration.toMillis(MERGE_LOG_LOOK));
    for (let look = 0; look < looks; look += 1) {
      yield* Effect.sleep(MERGE_LOG_LOOK);
      const standing = standingIn(yield* queue.get({ projectId }), pullRequest);
      if (standing !== "absent") return standing;
    }
    return "removed" as const;
  });

  return {
    enqueue: Effect.fn("WorkflowHouston.mergeQueue.enqueue")(function* (pullRequest) {
      const queue = yield* link.get;
      const projectId = yield* projectIdOf(pullRequest.project);
      yield* queue
        .enqueue({ projectId, pullRequest: pullRequest.url })
        .pipe(
          Effect.mapError(queueFailure(`The merge queue refused ${pullRequest.url}`)),
        );
    }),
    positions: (pullRequest) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* link.get;
          const projectId = yield* projectIdOf(pullRequest.project);
          return queue.subscribe({ projectId }).pipe(
            Stream.mapEffect(
              (snapshot): Effect.Effect<MergeQueuePosition, WorkflowHoustonError> => {
                const standing = standingIn(snapshot, pullRequest);
                return standing === "absent"
                  ? settled(queue, projectId, pullRequest).pipe(
                      Effect.mapError(queueFailure("Could not read the merge queue")),
                    )
                  : Effect.succeed(standing);
              },
            ),
            Stream.changes,
            // A project the queue no longer knows has nothing in line.
            Stream.catch((error) =>
              error._tag === "HoustonMergeQueueError" && error.kind === "not_found"
                ? Stream.succeed<MergeQueuePosition>("removed")
                : Stream.fail(queueFailure("Could not follow the merge queue")(error)),
            ),
          );
        }),
      ),
  };
};
