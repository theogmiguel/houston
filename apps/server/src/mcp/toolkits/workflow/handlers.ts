import { OrchestratorMcpFailure } from "@houston-app/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { type WorkflowRun } from "../../../workflows/WorkflowStore.ts";
import * as WorkflowRuntime from "../../../workflows/WorkflowRuntime.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TOKEN_WITHHELD, WORKFLOW_READ_ACTIONS, WorkflowToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const refused = (error: Workflows.WorkflowError) => invalid(error.message);
/** The URL a sender posts to ends in its secret token; no MCP result carries it. */
const LAST_SEGMENT = /[^/]+$/;
export const withholdToken = (path: string) => path.replace(LAST_SEGMENT, TOKEN_WITHHELD);
const isRead = (action: string): action is (typeof WORKFLOW_READ_ACTIONS)[number] =>
  (WORKFLOW_READ_ACTIONS as ReadonlyArray<string>).includes(action);

/**
 * The reads an agent in a thread has: the approval views of workflow files, and the runs started
 * from this thread (and what they started), which `list`, `read` and `questions` narrow to.
 * `store` holds what other workflows keep, so it is not here.
 */
const THREAD_READ_ACTIONS: ReadonlySet<string> = new Set(
  WORKFLOW_READ_ACTIONS.filter((action) => action !== "store"),
);
/**
 * What else an agent in a thread may do with the tool: ask a person to approve a workflow it wrote,
 * start and follow its own runs. Hooks (secret URLs), the store, signals and withdrawals reach
 * other workflows' runs, and revoking an approval is a person's.
 */
const THREAD_ACTIONS: ReadonlySet<string> = new Set(["start", "request_approval", "resume", "cancel"]);
const THREAD_RUN_ACTIONS: ReadonlySet<string> = new Set(["resume", "cancel"]);

/** The thread an MCP call acts as, when it comes from one. */
const callerThread = Effect.map(
  McpInvocationContext.McpInvocationContext,
  (scope) => scope.thread?.threadId,
);

/** The longest chain of parent runs followed to find the thread a run came from. */
const MAX_RUN_ANCESTRY = 32;

/**
 * Whether `run` started from `thread`, or from a run that did: the runs a thread's agent may see.
 * A run found through `known` costs no read; a parent outside it is read once.
 */
const startedFromThread = Effect.fn("WorkflowTool.startedFromThread")(function* (
  workflows: Workflows.Workflows["Service"],
  thread: string,
  run: WorkflowRun,
  known: ReadonlyMap<string, WorkflowRun>,
) {
  let current: WorkflowRun | undefined = run;
  for (let depth = 0; current !== undefined && depth < MAX_RUN_ANCESTRY; depth++) {
    if (current.originThreadId === thread) return true;
    const parent: string | null = current.parentRunId;
    if (parent === null) return false;
    current =
      known.get(parent) ??
      (yield* workflows.get(parent).pipe(
        Effect.map((found) => found.run),
        Effect.orElseSucceed(() => undefined),
      ));
  }
  return false;
});

/** Where a refused start of an unknown workflow points an agent, which cannot see the file list. */
const NOT_REGISTERED_HINT =
  " If you wrote its file, read it with action `approval` and ask for it with `request_approval`, passing the `hash` it printed and `workflow`, `input` and `idempotencyKey` to start it once a person approves.";

export const layer = McpToolAccess.toLayer(WorkflowToolkit, {
  houston_workflow_run: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const thread = yield* callerThread;
        if (thread !== undefined && !THREAD_READ_ACTIONS.has(input.action)) {
          return yield* invalid(
            `An agent in a thread cannot use \`${input.action}\` on workflows: it holds what other workflows keep. Ask the person, or have them use the Houston app or the \`houston workflow\` command.`,
          );
        }
        if (input.action === "approvals" || input.action === "approval") {
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          if (input.action === "approvals") return { approvals: yield* definitions.approvals };
          const file = yield* required(input.file, "file");
          return {
            approval: yield* definitions
              .approvalDetail(file)
              .pipe(Effect.mapError((error) => invalid(error.message))),
          };
        }
        if (input.action === "questions") {
          const all = yield* workflows.questions.pipe(Effect.mapError(refused));
          const questions =
            thread === undefined
              ? all
              : yield* Effect.filter(all, (question) =>
                  workflows.get(question.runId).pipe(
                    Effect.flatMap(({ run }) =>
                      startedFromThread(workflows, thread, run, new Map()),
                    ),
                    Effect.orElseSucceed(() => false),
                  ),
                );
          return {
            questions:
              input.kind === undefined
                ? questions
                : questions.filter((question) => question.kind === input.kind),
          };
        }
        if (input.action === "store") {
          return {
            entries: yield* workflows.stored(input.key ?? "").pipe(Effect.mapError(refused)),
          };
        }
        if (input.action === "list") {
          const paged = input.limit !== undefined || input.before !== undefined;
          const limit = input.limit ?? 500;
          if (thread !== undefined) {
            // A thread sees only its own runs, so the page is cut from the runs it may see.
            const every = yield* workflows
              .list({
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.tag === undefined ? {} : { tag: input.tag }),
                ...(input.subject === undefined ? {} : { subject: input.subject }),
              })
              .pipe(Effect.mapError(refused));
            const known = new Map(every.map((run) => [run.runId, run]));
            const mine = yield* Effect.filter(every, (run) =>
              startedFromThread(workflows, thread, run, known),
            );
            const at =
              input.before === undefined ? -1 : mine.findIndex((run) => run.runId === input.before);
            // A `before` this thread cannot see is the end of its list, not the start of it.
            const from = input.before !== undefined && at < 0 ? mine.length : at + 1;
            const page = mine.slice(from, from + limit);
            return paged
              ? { runs: page, more: from + limit < mine.length }
              : { runs: mine };
          }
          const runs = yield* workflows
            .list({
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.tag === undefined ? {} : { tag: input.tag }),
              ...(input.subject === undefined ? {} : { subject: input.subject }),
              // One more than asked, to tell whether more follow.
              ...(paged ? { limit: limit + 1 } : {}),
              ...(input.before === undefined ? {} : { before: input.before }),
            })
            .pipe(Effect.mapError(refused));
          return paged ? { runs: runs.slice(0, limit), more: runs.length > limit } : { runs };
        }
        const runId = yield* required(input.runId, "runId");
        const found = yield* workflows.get(runId).pipe(Effect.mapError(refused));
        if (
          thread !== undefined &&
          !(yield* startedFromThread(workflows, thread, found.run, new Map()))
        ) {
          return yield* invalid(
            `Run ${runId} was not started from this thread, so this thread cannot read it. \`list\` shows the runs it started.`,
          );
        }
        return found;
      }),
    ),
    McpToolAccess.writesOwnerWork("start or change workflow runs, or list their hooks", (input) =>
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const thread = yield* callerThread;
        if (thread !== undefined) {
          if (!THREAD_ACTIONS.has(input.action)) {
            return yield* invalid(
              `An agent in a thread cannot use \`${input.action}\` on workflows. Ask the person, or have them use the Houston app or the \`houston workflow\` command.`,
            );
          }
          if (THREAD_RUN_ACTIONS.has(input.action)) {
            const runId = yield* required(input.runId, "runId");
            const run = yield* workflows.get(runId).pipe(Effect.mapError(refused));
            if (run.run.originThreadId !== thread) {
              return yield* invalid(
                `Run ${runId} was not started from this thread, so this thread cannot ${input.action} it.`,
              );
            }
          }
        }
        if (input.action === "request_approval" || input.action === "revoke_approval") {
          const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
          const file = yield* required(input.file, "file");
          if (input.action === "revoke_approval") {
            return { approvalRevoked: yield* definitions.revoke(file) };
          }
          const hash = yield* required(input.hash, "hash");
          const starting =
            input.workflow === undefined
              ? undefined
              : {
                  workflow: input.workflow,
                  input: input.input,
                  idempotencyKey: yield* required(
                    input.idempotencyKey,
                    "idempotencyKey (with `workflow`, it names the run that starts once a person approves)",
                  ),
                };
          // The same approved content asks nothing: with a workflow to start, it just starts.
          const standing = (yield* definitions.approvals).files.find(
            (candidate) => candidate.name === file,
          );
          if (standing?.state === "approved" && standing.hash === hash) {
            if (!standing.enabled) {
              return yield* invalid(
                `${file} is approved but switched off. A person switches it on in Settings → Workflows.`,
              );
            }
            if (starting === undefined) {
              return yield* invalid(
                `${file} is already approved at ${hash}; nothing to ask. Run it with action \`start\`.`,
              );
            }
            const { runId } = yield* workflows
              .start(starting.workflow, starting.input ?? {}, {
                idempotencyKey: starting.idempotencyKey,
                ...(thread === undefined ? {} : { originThreadId: thread }),
              })
              .pipe(Effect.mapError(refused));
            return yield* workflows.get(runId).pipe(Effect.mapError(refused));
          }
          return {
            approvalRequest: yield* definitions
              .requestApproval(file, hash, {
                ...(thread === undefined ? {} : { requestedBy: thread }),
                ...(starting === undefined ? {} : { thenStart: starting }),
              })
              .pipe(Effect.mapError((error) => invalid(error.message))),
          };
        }
        // A hook's path ends in its secret token, which stays in the secret store.
        if (input.action === "hooks") {
          const hooks = yield* workflows.hooks.pipe(Effect.mapError(refused));
          return { hooks: hooks.map((hook) => ({ ...hook, path: withholdToken(hook.path) })) };
        }
        if (input.action === "start") {
          const name = yield* required(input.workflow, "workflow");
          const idempotencyKey = yield* required(input.idempotencyKey, "idempotencyKey");
          const { runId } = yield* workflows
            .start(name, input.input === undefined ? {} : input.input, {
              idempotencyKey,
              ...(thread === undefined ? {} : { originThreadId: thread }),
            })
            .pipe(
              Effect.mapError((error) =>
                invalid(
                  thread !== undefined && error._tag === "WorkflowNotRegisteredError"
                    ? `${error.message}${NOT_REGISTERED_HINT}`
                    : error.message,
                ),
              ),
            );
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
        if (input.action === "signal") {
          const value = yield* required(input.value, "value");
          const byRun = input.runId !== undefined || input.wait !== undefined;
          const byChannel = input.workflow !== undefined || input.channel !== undefined;
          if (byRun && byChannel) {
            return yield* invalid(
              "Address a signal with `runId` and `wait`, or with `workflow` and `channel`, not both.",
            );
          }
          const address =
            input.runId !== undefined && input.wait !== undefined
              ? { runId: input.runId, wait: input.wait }
              : input.workflow !== undefined && input.channel !== undefined
                ? { workflow: input.workflow, channel: input.channel }
                : undefined;
          if (address === undefined) {
            return yield* invalid(
              "Address a signal with `runId` and `wait`, or `workflow` and `channel`.",
            );
          }
          const random = yield* SecureRandom.SecureRandom;
          const id = input.signalId ?? (yield* random.uuidV4());
          // The server refuses a thread's call to this tool, so the caller is a client. An agent
          // answers through the CLI, a client it names after its thread.
          const answeredBy = (yield* McpInvocationContext.McpInvocationContext).client?.label;
          const delivery = yield* workflows
            .signal(address, value, { id, ...(answeredBy === undefined ? {} : { answeredBy }) })
            .pipe(Effect.mapError(refused));
          // Older CLIs read only `delivered` and `buffered`.
          return delivery === "already_delivered"
            ? { delivery: "delivered", alreadyDelivered: true }
            : { delivery };
        }
        if (input.action === "withdraw") {
          const runId = yield* required(input.runId, "runId");
          const wait = yield* required(input.wait, "wait");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const by =
            scope.thread !== undefined
              ? `thread ${scope.thread.threadId}`
              : (scope.client?.label ?? "a person");
          const withdrawal = yield* workflows
            .withdraw(runId, wait, { by, reason: input.reason })
            .pipe(Effect.mapError(refused));
          return { withdrawal, ...(yield* workflows.get(runId).pipe(Effect.mapError(refused))) };
        }
        if (input.action === "store_set" || input.action === "store_delete") {
          const key = yield* required(input.key, "key");
          const value =
            input.action === "store_set" ? yield* required(input.value, "value") : undefined;
          yield* (
            value === undefined ? workflows.storeDelete(key) : workflows.storeSet(key, value)
          ).pipe(Effect.mapError(refused));
          return { entries: yield* workflows.stored(key).pipe(Effect.mapError(refused)) };
        }
        const runId = yield* required(input.runId, "runId");
        yield* (
          input.action === "resume"
            ? workflows.resume(runId)
            : workflows.cancel(runId, input.reason)
        ).pipe(Effect.mapError(refused));
        return yield* workflows.get(runId).pipe(Effect.mapError(refused));
      }),
    ),
  ),
});
