// The merge queue behind `WorkflowHouston`: a pull request is put in line through the queue's own
// service, and its place is read from the queue's snapshots, which the queue publishes whenever a
// row or its log changes.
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

// How long a pull request that is neither in line nor in the log may take to show up as merged:
// the queue drops the row, then reads the base branch from the remote, then logs the merge. Thirty
// seconds is several times a remote read and short next to the hours a pull request spends in line.
export const MERGE_LOG_GRACE = Duration.seconds(30);
// How often the log is read again while that grace runs.
const MERGE_LOG_LOOK = Duration.seconds(2);

const sameRepository = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

type Standing = "queued" | "merged" | "absent";

type LogRow = { readonly kind: string; readonly number: number; readonly repository: string };

/**
 * Where a pull request is: in the snapshot's entries, or landed by the queue according to its own
 * log rows. The snapshot carries only the newest rows of the log, so whether a pull request merged
 * is read from the rows of that pull request, which a busy queue's newer rows never push out.
 */
export const standingOf = (
  entries: ReadonlyArray<{ readonly number: number; readonly repository: string }>,
  log: ReadonlyArray<LogRow>,
  pullRequest: Pick<HoustonPullRequestAddress, "number" | "repository">,
): Standing => {
  const is = (row: { readonly number: number; readonly repository: string }) =>
    row.number === pullRequest.number && sameRepository(row.repository, pullRequest.repository);
  if (entries.some(is)) return "queued";
  if (log.some((row) => row.kind === "merge" && is(row))) return "merged";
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
  /** The project's id, or none when it is addressed by a folder no registered project has. */
  const findProjectId = Effect.fn("WorkflowHouston.mergeQueue.findProjectId")(function* (
    project: string,
  ) {
    if (!isProjectPath(project)) return Option.some(ProjectId.make(project));
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(queueFailure("Could not read the project")));
    return Option.map(found, (registered) => registered.id);
  });
  const projectIdOf = Effect.fn("WorkflowHouston.mergeQueue.projectIdOf")(function* (
    project: string,
  ) {
    const found = yield* findProjectId(project);
    if (Option.isNone(found)) {
      return yield* new WorkflowHoustonError({ reason: `No project is registered at ${project}.` });
    }
    return found.value;
  });

  const standing = Effect.fn("WorkflowHouston.mergeQueue.standing")(function* (
    queue: HoustonMergeQueueService["Service"],
    projectId: ProjectId,
    pullRequest: HoustonPullRequestAddress,
    entries: ReadonlyArray<{ readonly number: number; readonly repository: string }>,
  ) {
    if (standingOf(entries, [], pullRequest) === "queued") return "queued" as const;
    return standingOf(
      entries,
      yield* queue.logOf({ projectId, number: pullRequest.number }),
      pullRequest,
    );
  });

  const settled = Effect.fn("WorkflowHouston.mergeQueue.settled")(function* (
    queue: HoustonMergeQueueService["Service"],
    projectId: ProjectId,
    pullRequest: HoustonPullRequestAddress,
  ) {
    const looks = Math.ceil(Duration.toMillis(MERGE_LOG_GRACE) / Duration.toMillis(MERGE_LOG_LOOK));
    for (let look = 0; look < looks; look += 1) {
      yield* Effect.sleep(MERGE_LOG_LOOK);
      const found = yield* standing(
        queue,
        projectId,
        pullRequest,
        (yield* queue.get({ projectId })).entries,
      );
      if (found !== "absent") return found;
    }
    return "removed" as const;
  });

  return {
    enqueue: Effect.fn("WorkflowHouston.mergeQueue.enqueue")(function* (pullRequest) {
      const queue = yield* link.get;
      const projectId = yield* projectIdOf(pullRequest.project);
      // Automated: a head that already failed in the queue is not put back in line by a workflow.
      yield* queue
        .enqueue({ projectId, pullRequest: pullRequest.url }, undefined, { automated: true })
        .pipe(Effect.mapError(queueFailure(`The merge queue refused ${pullRequest.url}`)));
    }),
    // oxlint-disable-next-line houston/require-traced-definition -- it returns a stream of reads whose own services open the spans
    positions: (pullRequest) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* link.get;
          const projectId = yield* findProjectId(pullRequest.project);
          // A project that is not registered any more has nothing in line, as one the queue does
          // not know has.
          if (Option.isNone(projectId)) return Stream.succeed<MergeQueuePosition>("removed");
          return queue.subscribe({ projectId: projectId.value }).pipe(
            Stream.mapEffect((snapshot): Effect.Effect<MergeQueuePosition, WorkflowHoustonError> =>
              Effect.gen(function* () {
                const found = yield* standing(
                  queue,
                  projectId.value,
                  pullRequest,
                  snapshot.entries,
                );
                return found === "absent"
                  ? yield* settled(queue, projectId.value, pullRequest)
                  : found;
              }).pipe(Effect.mapError(queueFailure("Could not read the merge queue"))),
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
