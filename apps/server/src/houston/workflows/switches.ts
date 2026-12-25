// Two parts of workflows reach off the machine: a webhook that a sender calls, and the trackers a
// workflow reads and writes. Each has a setting of its own, read at the moment of each call, so
// turning one off takes effect on the next request and nothing is sent or served while it is off.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ServerSettings from "../../serverSettings.ts";
import * as WorkflowForge from "../../workflows/WorkflowForge.ts";
import { boundDeep } from "./untrusted.ts";
import type * as Workflows from "../../workflows/Workflows.ts";

type SettingsReader = Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;

const enabled = (
  settings: SettingsReader,
  read: (current: { readonly [key: string]: unknown }) => unknown,
) =>
  settings.getSettings.pipe(
    // Only an explicit `true` turns a switch on: a missing value is off, as the defaults are.
    Effect.map((current) => read(current) === true),
    // A setting that cannot be read leaves the feature off: it is the safe side of the switch.
    Effect.orElseSucceed(() => false),
  );

export const FORGE_OFF =
  'Workflows do not reach GitHub or other trackers while "workflowForgePollingEnabled" is off in the settings. Turn it on to let triggers and steps read and write issues and pull requests.';

/** A forge whose every call is refused while `workflowForgePollingEnabled` is off. */
export const guardForge = (
  forge: WorkflowForge.WorkflowForge["Service"],
  settings: SettingsReader,
): WorkflowForge.WorkflowForge["Service"] => {
  const on = enabled(settings, (current) => current.workflowForgePollingEnabled);
  // What a call returns is tracker text, so it reaches the workflow bounded.
  const guarded =
    <Args extends ReadonlyArray<unknown>, A>(
      call: (...args: Args) => Effect.Effect<A, WorkflowForge.WorkflowForgeError>,
    ) =>
    (...args: Args) =>
      Effect.flatMap(on, (allowed) =>
        allowed
          ? Effect.map(call(...args), boundDeep)
          : Effect.fail(new WorkflowForge.WorkflowForgeError({ reason: FORGE_OFF })),
      );
  return {
    issues: {
      list: guarded(forge.issues.list),
      read: guarded(forge.issues.read),
      comment: guarded(forge.issues.comment),
      setState: guarded(forge.issues.setState),
      create: guarded(forge.issues.create),
    },
    pullRequests: {
      list: guarded(forge.pullRequests.list),
      listPage: guarded(forge.pullRequests.listPage),
      read: guarded(forge.pullRequests.read),
      comment: guarded(forge.pullRequests.comment),
      commentTimes: guarded(forge.pullRequests.commentTimes),
      act: guarded(forge.pullRequests.act),
    },
  };
};

/** A workflow service that answers no webhook while `workflowWebhooksEnabled` is off. */
export const guardWebhooks = (
  service: Workflows.Workflows["Service"],
  settings: SettingsReader,
): Workflows.Workflows["Service"] => {
  const on = enabled(settings, (current) => current.workflowWebhooksEnabled);
  return {
    ...service,
    // The sender is told what it is told for a hook that does not exist.
    deliver: Effect.fn("WorkflowSwitches.deliver")(function* (delivery) {
      const allowed = yield* on;
      return allowed ? yield* service.deliver(delivery) : Option.none();
    }),
    verifyHook: Effect.fn("WorkflowSwitches.verifyHook")(function* (hookId, token) {
      const allowed = yield* on;
      return allowed ? yield* service.verifyHook(hookId, token) : false;
    }),
    // The URLs are not offered either: they would lead nowhere.
    hooks: Effect.flatMap(on, (allowed) => (allowed ? service.hooks : Effect.succeed([]))),
  };
};
