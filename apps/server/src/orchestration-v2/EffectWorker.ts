import { CommandId, type MessageId, type ProviderTurnId, type RunId } from "@houston-app/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import {
  increment,
  metricAttributes,
  orchestrationEffectClaimsTotal,
  orchestrationEffectQueueWait,
} from "../observability/Metrics.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";
import { userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";
import { MessageDeliveryWriter, steerFollowUpCommand } from "../houston/messageDelivery.ts";
import * as ThreadHistoryPurge from "../houston/threadHistoryPurge.ts";
import * as TraceContext from "../houston/observability/TraceContext.ts";
import * as WideEvents from "../houston/observability/WideEvents.ts";

const IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN = /is not active/i;
const IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_2 =
  /hard teardown is already in progress/i;
const IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_3 = /treating as already interrupted/i;
const IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_4 = /treating as already stopped/i;

export class OrchestrationEffectExecutionError extends Schema.TaggedError<OrchestrationEffectExecutionError>()(
  "OrchestrationEffectExecutionError",
  {
    effectId: Schema.String,
    effectType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    /** The run could not be ended, so the effect stays pending instead of failing. */
    runStillStarting: Schema.optional(Schema.Boolean),
  },
) {}

const isOrchestrationEffectExecutionError = Schema.is(OrchestrationEffectExecutionError);

/**
 * Do not apply this to `provider-turn.restart`: that compound effect also runs
 * detach and start. Swallowing a start failure that happens to mention
 * "is not active" would drop the outbox item without ever starting the
 * replacement turn.
 */
function isNonRetryableProviderTurnControlFailure(effectType: string, errorText: string): boolean {
  if (effectType !== "provider-turn.interrupt") {
    return false;
  }
  return (
    IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN.test(errorText) ||
    IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_2.test(errorText) ||
    IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_3.test(errorText) ||
    IS_NON_RETRYABLE_PROVIDER_TURN_CONTROL_FAILURE_PATTERN_4.test(errorText)
  );
}

export interface OrchestrationEffectExecutorV2Shape {
  readonly execute: (
    effect: EffectOutbox.OrchestrationEffectV2,
    options?: {
      readonly willRetry: boolean;
      /** Start attempts made, not counting retries that only re-save a given-up start. */
      readonly startAttempts?: number;
    },
  ) => Effect.Effect<void, OrchestrationEffectExecutionError>;
}

export class OrchestrationEffectExecutorV2 extends Context.Service<
  OrchestrationEffectExecutorV2,
  OrchestrationEffectExecutorV2Shape
>()("@houston-app/cli/orchestration-v2/EffectWorker/OrchestrationEffectExecutorV2") {}

export const layerExecutor: Layer.Layer<
  OrchestrationEffectExecutorV2,
  never,
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunFinalizationService.RunFinalizationService
  | CheckpointRollbackService.CheckpointRollbackServiceV2
  | ProviderTurnControlService.ProviderTurnControlServiceV2
  | ProviderTurnStartService.ProviderTurnStartServiceV2
  | RuntimeRequestService.RuntimeRequestServiceV2
  | ThreadTitleRegenerationService.ThreadTitleRegenerationService
  | ThreadManagementService.ThreadManagementService
  | ServerSettings.ServerSettingsService
  | SqlClient.SqlClient
> = Layer.effect(
  OrchestrationEffectExecutorV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runFinalization = yield* RunFinalizationService.RunFinalizationService;
    const resourceCleanup = yield* ResourceCleanupService.ResourceCleanupService;
    const checkpointRollback = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const providerTurnControl = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
    const providerTurnStart = yield* ProviderTurnStartService.ProviderTurnStartServiceV2;
    const runtimeRequests = yield* RuntimeRequestService.RuntimeRequestServiceV2;
    const threadTitleRegeneration =
      yield* ThreadTitleRegenerationService.ThreadTitleRegenerationService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const deliveries = yield* Effect.serviceOption(MessageDeliveryWriter);
    const withDeliveries = (
      record: (writer: MessageDeliveryWriter["Service"]) => Effect.Effect<void>,
    ): Effect.Effect<void> =>
      Option.match(deliveries, { onNone: () => Effect.void, onSome: record });
    // Houston: a message's effect that fails for good drops its delivery with the error.
    const failedDelivery = (cause: unknown) => ({
      type: "failed" as const,
      message: userFacingDispatchErrorMessage(cause) ?? "The provider did not take the message.",
    });
    // A start with no attempts left must not leave its run starting, which blocks the thread.
    const endGivenUpRun =
      (input: {
        readonly effect: EffectOutbox.OrchestrationEffectV2;
        readonly runId: RunId;
        readonly willRetry: boolean;
        readonly startAttempts: number;
        readonly beforeEnd?: (startCause: unknown) => Effect.Effect<void, unknown>;
      }) =>
      (execution: Effect.Effect<void, OrchestrationEffectExecutionError>) =>
        execution.pipe(
          Effect.catchCauseIf(
            (cause) => !input.willRetry && !Cause.hasInterruptsOnly(cause),
            (cause) => {
              const { effect, runId } = input;
              const squashed = Cause.squash(cause);
              const startCause = isOrchestrationEffectExecutionError(squashed)
                ? squashed.cause
                : squashed;
              const end = providerTurnStart.failStartingRun({
                threadId: effect.threadId,
                runId,
                attempts: input.startAttempts,
                cause: startCause,
              });
              // Cleanup reports its own failure and never replaces the start's, unless interrupted.
              const attempted = <E>(
                step: Effect.Effect<void, E>,
                message: string,
                onFailure: Effect.Effect<void, OrchestrationEffectExecutionError> = Effect.void,
              ) =>
                step.pipe(
                  Effect.catchCause((stepCause) =>
                    Cause.hasInterruptsOnly(stepCause)
                      ? Effect.interrupt
                      : Effect.logWarning(message, {
                          effectId: effect.id,
                          runId,
                          cause: stepCause,
                        }).pipe(Effect.andThen(onFailure)),
                  ),
                );
              return attempted(
                input.beforeEnd?.(startCause) ?? Effect.void,
                "Failed to close the session of a given-up restart",
              ).pipe(
                Effect.andThen(
                  attempted(
                    end,
                    "Failed to end the run of a given-up turn start",
                    Effect.fail(
                      new OrchestrationEffectExecutionError({
                        effectId: effect.id,
                        effectType: effect.request.type,
                        cause: startCause,
                        runStillStarting: true,
                      }),
                    ),
                  ),
                ),
                Effect.andThen(Effect.failCause(cause)),
              );
            },
          ),
        );
    return OrchestrationEffectExecutorV2.of({
      execute: Effect.fn("OrchestrationEffectExecutorV2.execute")(function (effect, options) {
        const willRetry = options?.willRetry ?? false;
        const startAttempts = options?.startAttempts ?? effect.attemptCount;
        switch (effect.request.type) {
          case "provider-runtime.continue": {
            const sourceRunId = effect.request.sourceRunId;
            return continueRestartedRun({ threadId: effect.threadId, sourceRunId }).pipe(
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.provideService(ServerSettings.ServerSettingsService, settings),
              Effect.tapError(() =>
                willRetry
                  ? Effect.void
                  : threads.recoverDelegatedTask(effect.threadId, sourceRunId),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "provider-session.detach":
            return providerSessions
              .detach({
                providerSessionId: effect.request.providerSessionId,
                threadId: effect.threadId,
                ...(effect.request.detail === undefined ? {} : { detail: effect.request.detail }),
                ...(effect.request.revokeMcpCredential === undefined
                  ? {}
                  : { revokeMcpCredential: effect.request.revokeMcpCredential }),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.start": {
            const runId = effect.request.runId;
            return providerTurnStart.start({ threadId: effect.threadId, runId, willRetry }).pipe(
              Effect.tap(() =>
                withDeliveries((writer) =>
                  writer.settleTurnStart({ threadId: effect.threadId, runId }),
                ),
              ),
              Effect.tapError((cause) =>
                willRetry
                  ? Effect.void
                  : withDeliveries((writer) =>
                      DateTime.now.pipe(
                        Effect.flatMap((at) =>
                          writer.applyToRun({
                            threadId: effect.threadId,
                            runId,
                            signal: { ...failedDelivery(cause), at },
                          }),
                        ),
                      ),
                    ),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
              endGivenUpRun({ effect, runId, willRetry, startAttempts }),
            );
          }
          case "provider-turn.interrupt": {
            const request = effect.request;
            return providerTurnControl
              .interrupt({
                threadId: effect.threadId,
                providerSessionId: request.providerSessionId,
                providerThreadId: request.providerThreadId,
                providerTurnId: request.providerTurnId,
                ...(request.subagent === undefined
                  ? {}
                  : {
                      subagent: {
                        ...request.subagent,
                        requestedAt: DateTime.makeUnsafe(effect.createdAt),
                      },
                    }),
              })
              .pipe(
                Effect.tapError((cause) =>
                  request.subagent === undefined
                    ? Effect.void
                    : Effect.logWarning("orchestration-v2.subagent-stop-failed", {
                        effectId: effect.id,
                        cause,
                      }),
                ),
                Effect.map((outcome) => ({ unresponsive: false, outcome }) as const),
                // Settling here would end the run while the agent may still be running; the
                // user decides with Force stop instead.
                Effect.catchIf(
                  (cause) => request.subagent === undefined && cause.unresponsive === true,
                  () => Effect.succeed({ unresponsive: true, outcome: undefined } as const),
                ),
                Effect.catchIf(
                  (cause) =>
                    request.subagent === undefined &&
                    isNonRetryableProviderTurnControlFailure(
                      request.type,
                      Cause.pretty(Cause.fail(cause)),
                    ),
                  () => Effect.succeed({ unresponsive: false, outcome: undefined } as const),
                ),
                Effect.andThen(({ unresponsive, outcome }) =>
                  unresponsive
                    ? threads.dispatch({
                        type: "thread.interrupt.unresponsive",
                        commandId: CommandId.make(`${effect.id}:unresponsive`),
                        threadId: effect.threadId,
                        providerThreadId: request.providerThreadId,
                        providerTurnId: request.providerTurnId,
                      })
                    : request.subagent !== undefined && outcome === undefined
                      ? Effect.void
                      : threads.dispatch({
                          type: "thread.background-work.settle",
                          commandId: CommandId.make(`${effect.id}:background-work-settled`),
                          ...(request.subagent === undefined || outcome === undefined
                            ? {}
                            : {
                                subagent: {
                                  id: request.subagent.id,
                                  stoppedAt: DateTime.makeUnsafe(effect.createdAt),
                                  outcome,
                                },
                              }),
                          threadId: effect.threadId,
                          providerThreadId: request.providerThreadId,
                          providerTurnId: request.providerTurnId,
                        }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: request.type,
                      cause,
                    }),
                ),
              );
          }
          case "provider-turn.steer":
            return providerTurnControl
              .steer({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                providerTurnId: effect.request.providerTurnId,
                messageId: effect.request.messageId,
              })
              .pipe(
                Effect.tap((receipt) =>
                  effect.request.type !== "provider-turn.steer" || receipt === undefined
                    ? Effect.void
                    : withDeliveries((writer) =>
                        DateTime.now.pipe(
                          Effect.flatMap((at) =>
                            writer.apply({
                              threadId: effect.threadId,
                              messageId: (effect.request as { readonly messageId: MessageId })
                                .messageId,
                              signal: {
                                type: "delivered",
                                providerTurnId: (
                                  effect.request as { readonly providerTurnId: ProviderTurnId }
                                ).providerTurnId,
                                adoption: receipt.adoption,
                                at,
                              },
                            }),
                          ),
                        ),
                      ),
                ),
                Effect.tap(() =>
                  Effect.gen(function* () {
                    if (effect.request.type !== "provider-turn.steer") return;
                    const messageId = effect.request.messageId;
                    const projection = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages", "runs"],
                      { messageIds: [effect.request.messageId] },
                    );
                    const message = projection.messages.find((row) => row.id === messageId);
                    if (message?.delegatedCompletion === undefined) return;
                    yield* threads.dispatch({
                      type: "notification.delivery.accept",
                      commandId: CommandId.make(`command:mailbox-accepted:${effect.id}`),
                      threadId: effect.threadId,
                      messageId: message.id,
                    });
                  }),
                ),
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    if (
                      !("turnCompleted" in error) ||
                      !error.turnCompleted ||
                      effect.request.type !== "provider-turn.steer"
                    ) {
                      return yield* error;
                    }
                    const projection = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages", "runs"],
                      { messageIds: [effect.request.messageId] },
                    );
                    const messageId = effect.request.messageId;
                    const message = projection.messages.find((item) => item.id === messageId);
                    const run = projection.runs.find((item) => item.id === message?.runId);
                    if (message === undefined || run === undefined) return yield* error;
                    yield* withDeliveries((writer) =>
                      DateTime.now.pipe(
                        Effect.flatMap((at) =>
                          writer.apply({
                            threadId: effect.threadId,
                            messageId,
                            signal: { type: "rerouted", reason: "turnEnded", at },
                          }),
                        ),
                      ),
                    );
                    yield* threads
                      .dispatch(
                        steerFollowUpCommand({
                          commandId: CommandId.make(`command:steer-follow-up:${effect.id}`),
                          message,
                          run,
                        }),
                      )
                      .pipe(
                        // A disabled instance cannot retry this completed turn; its result stands.
                        Effect.catchTags({
                          ThreadManagementProviderInstanceDisabledError: (disabledError) =>
                            Effect.logInfo(
                              "orchestration-v2.effect-worker.steer-follow-up-disabled",
                              {
                                threadId: effect.threadId,
                                messageId: message.id,
                                projectId: disabledError.projectId,
                                instanceId: disabledError.instanceId,
                              },
                            ),
                        }),
                      );
                  }),
                ),
                Effect.tapError((cause) =>
                  willRetry || effect.request.type !== "provider-turn.steer"
                    ? Effect.void
                    : withDeliveries((writer) =>
                        DateTime.now.pipe(
                          Effect.flatMap((at) =>
                            writer.apply({
                              threadId: effect.threadId,
                              messageId: (effect.request as { readonly messageId: MessageId })
                                .messageId,
                              signal: { ...failedDelivery(cause), at },
                            }),
                          ),
                        ),
                      ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.restart":
            return providerTurnControl
              .interruptAndAwaitTerminal({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                providerTurnId: effect.request.providerTurnId,
                interruptedAttemptId: effect.request.interruptedAttemptId,
                ...(effect.request.sessionTransition?.type === "replace"
                  ? {
                      replacementProviderSessionId:
                        effect.request.sessionTransition.replacementProviderSessionId,
                    }
                  : {}),
              })
              .pipe(
                Effect.andThen(
                  effect.request.sessionTransition?.type === "replace"
                    ? providerSessions.detach({
                        providerSessionId: effect.request.providerSessionId,
                        threadId: effect.threadId,
                        detail: "Selection change requires a provider session restart.",
                      })
                    : effect.request.sessionTransition?.type === "detach"
                      ? providerSessions.detach({
                          providerSessionId: effect.request.providerSessionId,
                          threadId: effect.threadId,
                          detail: "Provider thread handoff replaced this session binding.",
                        })
                      : Effect.void,
                ),
                Effect.andThen(
                  providerTurnStart.start({
                    threadId: effect.threadId,
                    runId: effect.request.runId,
                    willRetry,
                  }),
                ),
                Effect.tap(() =>
                  withDeliveries((writer) =>
                    writer.settleTurnStart({
                      threadId: effect.threadId,
                      runId: (effect.request as { readonly runId: RunId }).runId,
                    }),
                  ),
                ),
                Effect.tapError((cause) =>
                  willRetry
                    ? Effect.void
                    : withDeliveries((writer) =>
                        DateTime.now.pipe(
                          Effect.flatMap((at) =>
                            writer.applyToRun({
                              threadId: effect.threadId,
                              runId: (effect.request as { readonly runId: RunId }).runId,
                              signal: { ...failedDelivery(cause), at },
                            }),
                          ),
                        ),
                      ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
                endGivenUpRun({
                  effect,
                  runId: effect.request.runId,
                  willRetry,
                  startAttempts,
                  // A failed run has no Stop, so a turn the restart could not stop would keep
                  // running, and the provider would refuse every later one.
                  beforeEnd: (startCause) =>
                    effect.request.type === "provider-turn.restart" &&
                    Predicate.isTagged(startCause, "ProviderTurnControlError")
                      ? providerSessions.detach({
                          providerSessionId: effect.request.providerSessionId,
                          threadId: effect.threadId,
                          detail: "The provider did not stop the turn a restart was replacing.",
                        })
                      : Effect.void,
                }),
              );
          case "runtime-request.respond": {
            const requestId = effect.request.requestId;
            return runtimeRequests
              .respond({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                requestId: effect.request.requestId,
                ...(effect.request.decision === undefined
                  ? {}
                  : { decision: effect.request.decision }),
                ...(effect.request.feedback === undefined
                  ? {}
                  : { feedback: effect.request.feedback }),
                ...(effect.request.answers === undefined
                  ? {}
                  : { answers: effect.request.answers }),
              })
              .pipe(
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "runtime-request.delivery.fail",
                          commandId: CommandId.make(`${effect.commandId}:delivery-failed`),
                          threadId: effect.threadId,
                          requestId,
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record answer delivery failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          }
          case "thread.user-input.park": {
            const requestId = effect.request.requestId;
            return runtimeRequests
              .park({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                requestId,
                notice: effect.request.notice,
              })
              .pipe(
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "runtime-request.delivery.fail",
                          commandId: CommandId.make(`${effect.commandId}:delivery-failed`),
                          threadId: effect.threadId,
                          requestId,
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record park delivery failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          }
          case "provider-thread.rollback":
            return checkpointRollback
              .execute({
                threadId: effect.threadId,
                providerThreadId: effect.request.providerThreadId,
                checkpointId: effect.request.checkpointId,
                scopeId: effect.request.scopeId,
                ...(effect.request.restoreFiles === undefined
                  ? {}
                  : { restoreFiles: effect.request.restoreFiles }),
              })
              .pipe(
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "checkpoint.rollback.fail",
                          commandId: CommandId.make(`${effect.commandId}:rollback-failed`),
                          threadId: effect.threadId,
                          requestId: effect.commandId,
                          message: Option.match(Cause.findErrorOption(cause), {
                            onNone: () => CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE,
                            onSome: CheckpointRollbackService.rollbackFailureClientMessage,
                          }),
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record rollback failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "checkpoint.capture":
            return runFinalization
              .finalize({
                threadId: effect.threadId,
                runId: effect.request.runId,
                scopeId: effect.request.scopeId,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "scheduled-tasks.cleanup":
            return resourceCleanup.cleanupScheduledTasks(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "terminal.cleanup":
            return resourceCleanup.cleanupTerminals(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "preview.cleanup":
            return resourceCleanup.cleanupPreviews(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "attachment.cleanup":
            return resourceCleanup.cleanupAttachments(effect.request.attachmentIds).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "thread.history-purge":
            return ThreadHistoryPurge.purgeThreadHistory(effect.threadId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "thread-title.generate":
            return threadTitleRegeneration
              .execute({
                threadId: effect.threadId,
                requestId: effect.commandId,
                kind: effect.request.kind,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "delegated-tasks.stop":
            return threads
              .stopDelegatedTasks({
                threadId: effect.threadId,
                commandId: effect.commandId,
                reason: effect.request.reason,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
        }
      }),
    });
  }),
);

// A running effect blocks later work on its thread and its lease is never reclaimed in-process,
// so a stop that hangs must give up and fall through to the normal retry/fail path.
const DELEGATED_TASKS_STOP_TIMEOUT = Duration.seconds(30);

const boundExecution =
  (effect: EffectOutbox.OrchestrationEffectV2) =>
  (execution: Effect.Effect<void, OrchestrationEffectExecutionError>) =>
    effect.request.type === "delegated-tasks.stop"
      ? execution.pipe(
          Effect.timeoutOrElse({
            duration: DELEGATED_TASKS_STOP_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new OrchestrationEffectExecutionError({
                  effectId: effect.id,
                  effectType: effect.request.type,
                  cause: `Timed out after ${Duration.format(DELEGATED_TASKS_STOP_TIMEOUT)}.`,
                }),
              ),
          }),
        )
      : execution;

export class OrchestrationEffectWorkerError extends Schema.TaggedError<OrchestrationEffectWorkerError>()(
  "OrchestrationEffectWorkerError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isOrchestrationEffectWorkerError = Schema.is(OrchestrationEffectWorkerError);

// Only a lock timeout proves that nothing committed, so only it repeats the same write.
const isLockTimeout = (error: EffectOutbox.EffectOutboxError) =>
  SqlError.isSqlError(error.cause) && error.cause.reason._tag === "LockTimeoutError";
// Each try holds the event loop for busy_timeout (5 s); three match the ingestor's event writes.
const SETTLEMENT_LOCK_RETRIES = 2;
// busy_timeout as persistence/Sqlite.ts sets it; named in the warning about a kept settlement.
const SETTLEMENT_LOCK_WAIT_MS = 5_000;
// The pause between two such tries lets the server answer clients, which drop it after 15 s.
const SETTLEMENT_LOCK_BACKOFF = Schedule.exponential("500 millis");

export interface OrchestrationEffectWorkerV2Shape {
  readonly awaitWork: Effect.Effect<void>;
  readonly runOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly runRecoveryOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly nextClaimableAt: Effect.Effect<
    Option.Option<DateTime.Utc>,
    OrchestrationEffectWorkerError
  >;
  readonly drain: (maxEffects?: number) => Effect.Effect<number, OrchestrationEffectWorkerError>;
}

export class OrchestrationEffectWorkerV2 extends Context.Service<
  OrchestrationEffectWorkerV2,
  OrchestrationEffectWorkerV2Shape
>()("@houston-app/cli/orchestration-v2/EffectWorker/OrchestrationEffectWorkerV2") {}

export interface OrchestrationEffectWorkerOptions {
  readonly workerId?: string;
  readonly maxAttempts?: number;
}

export const layerWithOptions = (
  options: OrchestrationEffectWorkerOptions = {},
): Layer.Layer<
  OrchestrationEffectWorkerV2,
  never,
  EffectOutbox.EffectOutboxV2 | OrchestrationEffectExecutorV2
> =>
  Layer.effect(
    OrchestrationEffectWorkerV2,
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const executor = yield* OrchestrationEffectExecutorV2;
      const workerId = options.workerId ?? `orchestration-v2:${process.pid}`;
      const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
      const wasCancelled = (effectId: string) =>
        outbox.get(effectId).pipe(
          Effect.map(
            Option.match({
              onNone: () => false,
              onSome: (effect) => effect.status === "cancelled",
            }),
          ),
        );
      type Recover = (cause: Cause.Cause<unknown>) => Effect.Effect<void>;
      interface Settlement {
        readonly effect: EffectOutbox.OrchestrationEffectV2;
        readonly write: Effect.Effect<boolean, EffectOutbox.EffectOutboxError>;
        /** Runs when the write fails for another reason than a lock. */
        readonly recover: Recover;
      }
      // A running row blocks its thread until a restart, so settlements that outlast the retries
      // stay here and the next run writes them before it claims.
      const unwritten = new Map<string, Settlement>();
      const keepUnwritten = (settlement: Settlement) =>
        Effect.sync(() => {
          unwritten.set(settlement.effect.id, settlement);
        });
      const hasLockTimeout = (cause: Cause.Cause<EffectOutbox.EffectOutboxError>) =>
        Option.exists(Cause.findErrorOption(cause), isLockTimeout);
      /** False when the worker no longer holds the claim. A kept settlement fails the run, so the daemon cools off. */
      const settle = (settlement: Settlement) =>
        settlement.write.pipe(
          Effect.retry({
            while: isLockTimeout,
            times: SETTLEMENT_LOCK_RETRIES,
            schedule: SETTLEMENT_LOCK_BACKOFF,
          }),
          // Claim recovery runs uninterruptibly; a shutdown must not wait for a backoff there.
          Effect.interruptible,
          Effect.onError((cause) =>
            hasLockTimeout(cause) ? Effect.void : settlement.recover(cause),
          ),
          Effect.catchIf(isLockTimeout, (error) =>
            Effect.gen(function* () {
              yield* keepUnwritten(settlement);
              yield* Effect.logWarning("Effect settlement kept until the database lock is free", {
                effectId: settlement.effect.id,
                effectType: settlement.effect.request.type,
                operation: error.operation,
                tries: SETTLEMENT_LOCK_RETRIES + 1,
                lockWaitMsPerTry: SETTLEMENT_LOCK_WAIT_MS,
                keptSettlements: unwritten.size,
              });
              return yield* new OrchestrationEffectWorkerError({
                operation: "settle",
                effectId: settlement.effect.id,
                cause: error,
              });
            }),
          ),
        );
      const writeUnwritten = Effect.suspend(() =>
        Effect.forEach(
          Array.from(unwritten.values()),
          (settlement) =>
            Effect.suspend(() =>
              // Another fiber of this worker may have taken it since.
              unwritten.delete(settlement.effect.id)
                ? settlement.write.pipe(
                    Effect.tap((written) =>
                      written
                        ? Effect.logInfo("Wrote the kept effect settlement", {
                            effectId: settlement.effect.id,
                            effectType: settlement.effect.request.type,
                            keptSettlements: unwritten.size,
                          })
                        : Effect.void,
                    ),
                    Effect.onError((cause) =>
                      Cause.hasInterruptsOnly(cause) || hasLockTimeout(cause)
                        ? keepUnwritten(settlement)
                        : settlement.recover(cause),
                    ),
                  )
                : Effect.void,
            ),
          { discard: true },
        ),
      );

      const requeueClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ): Effect.Effect<void> =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : settle({
              effect,
              write: outbox
                .retry({
                  effectId: effect.id,
                  workerId,
                  attemptCount: effect.attemptCount,
                  error: `Worker failed before settling the claimed effect: ${Cause.pretty(cause)}`,
                  delayMs: 0,
                })
                .pipe(
                  Effect.tap((requeued) =>
                    requeued
                      ? Effect.logWarning("Requeued effect after unexpected worker failure", {
                          effectId: effect.id,
                          effectType: effect.request.type,
                        })
                      : Effect.logWarning("Could not requeue effect after worker lost its lease", {
                          effectId: effect.id,
                          effectType: effect.request.type,
                        }),
                  ),
                ),
              recover: (requeueCause) =>
                Cause.hasInterruptsOnly(requeueCause)
                  ? Effect.void
                  : Effect.logError("Failed to requeue effect after unexpected worker failure", {
                      effectId: effect.id,
                      effectType: effect.request.type,
                      error: Cause.pretty(requeueCause),
                    }),
            }).pipe(Effect.ignoreCause);
      const terminalizeClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ): Effect.Effect<void> =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : settle({
              effect,
              write: outbox
                .fail({
                  effectId: effect.id,
                  workerId,
                  error: `Worker failed to settle a process-bound effect after execution started: ${Cause.pretty(cause)}`,
                })
                .pipe(
                  Effect.tap((failed) =>
                    failed
                      ? Effect.logError(
                          "Terminalized process-bound effect after settlement failure",
                          { effectId: effect.id, effectType: effect.request.type },
                        )
                      : Effect.logWarning(
                          "Could not terminalize process-bound effect after worker lost its lease",
                          { effectId: effect.id, effectType: effect.request.type },
                        ),
                  ),
                ),
              recover: (failCause) =>
                Cause.hasInterruptsOnly(failCause)
                  ? Effect.void
                  : Effect.logError(
                      "Failed to terminalize process-bound effect after settlement failure",
                      {
                        effectId: effect.id,
                        effectType: effect.request.type,
                        error: Cause.pretty(failCause),
                      },
                    ),
            }).pipe(Effect.ignoreCause);
      const recoverPostSuccessSettlement = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) =>
        EffectOutbox.REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS.some(
          (effectType) => effectType === effect.request.type,
        )
          ? requeueClaim(effect, cause)
          : terminalizeClaim(effect, cause);

      // The worker probes for work repeatedly, including when the outbox is empty.
      const runOnce = Effect.fnUntraced(
        function* (excludeRestartContinuations = false) {
          yield* writeUnwritten;
          const claimExit = yield* Effect.exit(
            outbox.claimNext({ workerId, excludeRestartContinuations }),
          );
          yield* increment(orchestrationEffectClaimsTotal, {
            result: Exit.isFailure(claimExit)
              ? "error"
              : Option.isNone(claimExit.value)
                ? "empty"
                : "claimed",
          });
          if (Exit.isFailure(claimExit)) return yield* Effect.failCause(claimExit.cause);
          const claimed = claimExit.value;
          if (Option.isNone(claimed)) {
            return false;
          }
          const effect = claimed.value;
          // Arm cancellation before rereading durable state to close the read-to-registration race.
          const cancellation = outbox
            .awaitCancellation(effect.id)
            .pipe(Effect.as("cancelled" as const));
          const cancelledBeforeExecution = yield* Effect.gen(function* () {
            const claimedAt = DateTime.toEpochMillis(yield* DateTime.now);
            const eligibleAt = Math.max(
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.createdAt)),
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.availableAt)),
            );
            yield* Metric.update(
              Metric.withAttributes(
                orchestrationEffectQueueWait,
                metricAttributes({ effect_type: effect.request.type }),
              ),
              Duration.millis(Math.max(0, claimedAt - eligibleAt)),
            );
            // Recheck durable cancellation after registering the Deferred; cancellation may have committed after claim.
            if (yield* wasCancelled(effect.id)) {
              yield* outbox.clearCancellation(effect.id);
              return true;
            }
            return false;
          }).pipe(Effect.onError((cause) => requeueClaim(effect, cause)));
          if (cancelledBeforeExecution) return true;

          const execution = executor
            .execute(effect, {
              willRetry: effect.attemptCount < maxAttempts,
              startAttempts: Math.min(effect.attemptCount, maxAttempts),
            })
            .pipe(
              boundExecution(effect),
              Effect.as("executed" as const),
              WideEvents.linkToCommand(
                effect.commandId,
                TraceContext.forOutboxEffect(effect).runId,
              ),
              TraceContext.withinTraceContext(TraceContext.forOutboxEffect(effect)),
            );
          const exit = yield* Effect.exit(Effect.raceFirst(execution, cancellation)).pipe(
            Effect.ensuring(outbox.clearCancellation(effect.id)),
          );
          if (Exit.isSuccess(exit) && exit.value === "cancelled") {
            return true;
          }
          if (Exit.isSuccess(exit)) {
            const recover: Recover = (cause) => recoverPostSuccessSettlement(effect, cause);
            const completed = yield* settle({
              effect,
              write: outbox.succeed({ effectId: effect.id, workerId }),
              recover,
            });
            if (completed) return true;
            return yield* Effect.gen(function* () {
              if (yield* wasCancelled(effect.id)) return true;
              return yield* new OrchestrationEffectWorkerError({
                operation: "complete",
                effectId: effect.id,
                cause: "The worker no longer owns the effect lease.",
              });
            }).pipe(Effect.onError((cause) => recover(cause)));
          }

          const error = Cause.pretty(exit.cause);
          const nonRetryable = isNonRetryableProviderTurnControlFailure(effect.request.type, error);
          yield* Effect.logWarning("Orchestration effect execution failed", {
            effectId: effect.id,
            effectType: effect.request.type,
            attemptCount: effect.attemptCount,
            nonRetryable,
            error,
          });
          const terminalize: Recover = (cause) => terminalizeClaim(effect, cause);
          const runStillStarting = Option.exists(
            Cause.findErrorOption(exit.cause),
            (failure) =>
              isOrchestrationEffectExecutionError(failure) && failure.runStillStarting === true,
          );
          const updated = yield* settle(
            nonRetryable
              ? {
                  effect,
                  write: outbox.succeed({ effectId: effect.id, workerId }),
                  recover: terminalize,
                }
              : effect.attemptCount >= maxAttempts && !runStillStarting
                ? {
                    effect,
                    write: outbox.fail({ effectId: effect.id, workerId, error }),
                    recover: terminalize,
                  }
                : {
                    effect,
                    write: outbox.retry({
                      effectId: effect.id,
                      workerId,
                      attemptCount: effect.attemptCount,
                      error,
                      delayMs: Math.min(30_000, 100 * 2 ** Math.max(0, effect.attemptCount - 1)),
                    }),
                    recover: (cause) => requeueClaim(effect, cause),
                  },
          );
          if (!updated) {
            if (yield* wasCancelled(effect.id)) return true;
            return yield* new OrchestrationEffectWorkerError({
              operation: "reschedule",
              effectId: effect.id,
              cause: "The worker no longer owns the effect lease.",
            });
          }
          return true;
        },
        (effect, _excludeRestartContinuations?: boolean) =>
          effect.pipe(
            Effect.mapError((cause) =>
              isOrchestrationEffectWorkerError(cause)
                ? cause
                : new OrchestrationEffectWorkerError({ operation: "run", cause }),
            ),
          ),
      );

      return OrchestrationEffectWorkerV2.of({
        awaitWork: outbox.awaitAvailable,
        runOnce: runOnce(),
        runRecoveryOnce: runOnce(true),
        nextClaimableAt: outbox.nextClaimableAt.pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationEffectWorkerError({
                operation: "next-claimable",
                cause,
              }),
          ),
        ),
        drain: Effect.fn("EffectWorker.drain")(function* (maxEffects = Number.MAX_SAFE_INTEGER) {
          let completed = 0;
          while (completed < maxEffects && (yield* runOnce())) {
            completed += 1;
          }
          return completed;
        }),
      });
    }),
  );

export const layer = layerWithOptions();

export interface OrchestrationEffectDaemonOptions {
  readonly concurrency?: number;
  readonly livenessPollIntervalMs?: number;
}

const DEFAULT_EFFECT_WORKER_CONCURRENCY = 4;
const DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS = 30_000;

export const runDaemonWithOptions = (options: OrchestrationEffectDaemonOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const worker = yield* OrchestrationEffectWorkerV2;
      const requestedConcurrency = options.concurrency ?? DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const concurrency = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.floor(requestedConcurrency))
        : DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const requestedLivenessPollIntervalMs =
        options.livenessPollIntervalMs ?? DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      const livenessPollIntervalMs = Number.isFinite(requestedLivenessPollIntervalMs)
        ? Math.max(1, Math.floor(requestedLivenessPollIntervalMs))
        : DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      // Notifications wake promptly; availableAt persists retry timing, and liveness polling recovers missed wakeups.
      const runWorker = Effect.gen(function* () {
        while (true) {
          const outcome = yield* worker.runOnce.pipe(
            Effect.map((worked) => (worked ? ("worked" as const) : ("idle" as const))),
            Effect.catchCause((cause) =>
              Effect.logWarning("Orchestration effect worker failed", cause).pipe(
                Effect.as("failed" as const),
              ),
            ),
          );
          if (outcome === "worked") {
            yield* Effect.yieldNow;
            continue;
          }
          if (outcome === "failed") {
            // Failed claims can leave overdue rows; cool off instead of rescheduling at the one-millisecond floor.
            yield* Effect.sleep(Duration.millis(Math.min(1_000, livenessPollIntervalMs)));
            continue;
          }

          const nextClaimableAt = yield* worker.nextClaimableAt.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "Failed to read the next orchestration effect deadline",
                cause,
              ).pipe(Effect.as(Option.none<DateTime.Utc>())),
            ),
          );
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const sleepMs = Option.match(nextClaimableAt, {
            onNone: () => livenessPollIntervalMs,
            onSome: (availableAt) => {
              const untilAvailable = DateTime.toEpochMillis(availableAt) - now;
              return Math.min(livenessPollIntervalMs, untilAvailable > 0 ? untilAvailable : 25);
            },
          });
          yield* Effect.raceFirst(
            worker.awaitWork.pipe(Effect.as("notified" as const)),
            Effect.sleep(Duration.millis(sleepMs)).pipe(Effect.as("scheduled" as const)),
          );
        }
      });

      return yield* Effect.all(
        Array.from({ length: concurrency }, () => runWorker),
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
    }),
  );

export const runDaemon = runDaemonWithOptions();
