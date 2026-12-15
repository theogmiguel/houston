// These commands ask the running server and read no database or signing key. `approve` only
// records a pending request and prints its one-time code: the server takes the confirmation
// only from a person's own client.
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as Schema from "effect/Schema";
import {
  HoustonWorkflowApprovalDetail,
  HoustonWorkflowApprovalRequested,
  HoustonWorkflowApprovalResult,
  HoustonWorkflowApprovals,
} from "@houston-app/contracts";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../../cli/config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  ThreadUsageError,
  withThreadTools,
} from "../../cli/thread.ts";
import * as ServerConfig from "../../config.ts";
import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";
import * as HookTokens from "./hookTokens.ts";
import { STARTS_PREFIX } from "./permissions.ts";
import { forReview } from "./reviewText.ts";

type Flags = { readonly baseDir: Option.Option<string> };

const LAST_SEGMENT = /[^/]+$/;

/** What the server sent, written so no character in it can act on this terminal. */
/**
 * The lines that tell what an approval covers beyond the file's own run: the permissions it
 * declares, and the workflows it may start, which run with their own approved permissions.
 */
const permissionLines = (
  declares: string,
  starts: string,
  entries: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const started = entries.filter((entry) => entry.startsWith(STARTS_PREFIX));
  const declared = entries.filter((entry) => !entry.startsWith(STARTS_PREFIX));
  return [
    ...(declared.length > 0 ? [`${declares}: ${declared.map(printable).join(", ")}`] : []),
    ...(started.length > 0
      ? [
          `${starts}: ${started.map((entry) => printable(entry.slice(STARTS_PREFIX.length))).join(", ")} (each runs with its own approved permissions)`,
        ]
      : []),
  ];
};

export const printable = (text: string): string => forReview(text).text;

const nameArgument = Argument.String("file").pipe(
  Argument.withDescription("The file's name in the workflows folder, such as release.ts."),
);

const ApprovalsResult = Schema.Struct({ approvals: HoustonWorkflowApprovals });
const DetailResult = Schema.Struct({ approval: HoustonWorkflowApprovalDetail });
const RequestResult = Schema.Struct({ approvalRequest: HoustonWorkflowApprovalRequested });
const RevokeResult = Schema.Struct({ approvalRevoked: HoustonWorkflowApprovalResult });

const approvalsCommand = Command.make("approvals", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List the workflow files, and which of them are approved to run."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.workflow.approvals")(function* (tools) {
        const { approvals } = yield* tools.call(
          "houston_workflow_run",
          { action: "approvals" },
          ApprovalsResult,
        );
        if (flags.json) return yield* printJson(approvals.files);
        for (const file of approvals.files) {
          const waiting =
            file.pendingRequest === null
              ? ""
              : `  confirm in Houston: ${printable(file.pendingRequest.code)}`;
          yield* Console.log(
            `${file.state.padEnd(8)}  ${printable(file.name)}  ${file.hash === "" ? "unreadable" : file.hash}${waiting}`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const inspectCommand = Command.make("inspect", {
  ...projectLocationFlags,
  file: nameArgument,
}).pipe(
  Command.withDescription(
    "Print a workflow file, and the local files it imports, with the hash that approves them.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.workflow.inspect")(function* (tools) {
        const { approval: detail } = yield* tools.call(
          "houston_workflow_run",
          { action: "approval", file: flags.file },
          DetailResult,
        );
        yield* Console.log(`${detail.approval.state}  hash ${detail.approval.hash}`);
        if (detail.approval.runtimeModes.length > 0) {
          yield* Console.log(
            `Agent steps ask for runtime mode: ${detail.approval.runtimeModes.map(printable).join(", ")}`,
          );
        }
        for (const line of permissionLines(
          "Declares permissions",
          "May start workflows",
          detail.approval.permissions,
        )) {
          yield* Console.log(line);
        }
        for (const warning of detail.warnings) yield* Console.log(`WARNING: ${printable(warning)}`);
        for (const file of detail.current) {
          yield* Console.log(`\n--- ${printable(file.path)} ---\n${printable(file.source)}`);
        }
        yield* Console.log(
          `\nApproving it lets it run code as the user running the Houston server, with network and file access. To ask for that: houston workflow approve ${flags.file} --hash ${detail.approval.hash}`,
        );
      }),
    ).pipe(reportThreadErrors),
  ),
);

const approveCommand = Command.make("approve", {
  ...projectLocationFlags,
  file: nameArgument,
  hash: Flag.String("hash").pipe(
    Flag.withDescription(
      "The hash `workflow inspect` printed for the file you read. A file that changed since is refused.",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Ask for the approval of a workflow file, as the exact content whose hash you pass. A person confirms it in Houston.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (Option.isNone(flags.hash)) {
        return yield* new ThreadUsageError({
          detail: `Pass --hash with the hash of the file you reviewed. Read it with: houston workflow inspect ${flags.file}`,
        });
      }
      const hash = flags.hash.value;
      yield* withThreadTools(
        flags,
        Effect.fn("cli.workflow.approve")(function* (tools) {
          const { approvalRequest } = yield* tools.call(
            "houston_workflow_run",
            { action: "request_approval", file: flags.file, hash },
            RequestResult,
          );
          if (flags.json) return yield* printJson(approvalRequest);
          const { request } = approvalRequest;
          yield* Console.log(
            `Asked for the approval of ${printable(flags.file)} (${request.hash}). Nothing is approved yet.`,
          );
          yield* Console.log(
            `Confirm in Houston with code ${printable(request.code)} before ${printable(request.expiresAt)}.`,
          );
          if (approvalRequest.runtimeModes.length > 0) {
            yield* Console.log(
              `Its agent steps ask for runtime mode: ${approvalRequest.runtimeModes.map(printable).join(", ")}`,
            );
          }
          for (const line of permissionLines(
            "It declares permissions",
            "It may start workflows",
            approvalRequest.permissions,
          )) {
            yield* Console.log(line);
          }
          for (const warning of approvalRequest.warnings) {
            yield* Console.log(`WARNING: ${printable(warning)}`);
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const revokeCommand = Command.make("revoke", { ...projectLocationFlags, file: nameArgument }).pipe(
  Command.withDescription(
    "Take a file's approval away. It stops once its unfinished runs end; cancel them to stop it now.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.workflow.revoke")(function* (tools) {
        const { approvalRevoked } = yield* tools.call(
          "houston_workflow_run",
          { action: "revoke_approval", file: flags.file },
          RevokeResult,
        );
        yield* Console.log(
          approvalRevoked.changed
            ? `Revoked ${printable(flags.file)}.`
            : `${printable(flags.file)} had no approval.`,
        );
      }),
    ).pipe(reportThreadErrors),
  ),
);

/**
 * Why a hook's secret token may not be printed here, or `undefined` when it may. A token starts
 * runs, so it is shown only to a person at their own terminal: not inside an agent's thread
 * shell and not where no one is reading the output.
 */
export const revealRefusal = (
  environment: NodeJS.ProcessEnv,
  interactive: boolean,
): string | undefined => {
  const thread = environment.HOUSTON_THREAD_ID?.trim();
  if (thread !== undefined && thread !== "") {
    return `--reveal prints secrets that start runs, so it does not run inside an agent's thread (HOUSTON_THREAD_ID=${thread}). Run it in your own terminal: houston workflow hooks --reveal`;
  }
  if (!interactive) {
    return "--reveal prints secrets that start runs, so it needs an interactive terminal (stdin is not a TTY). Run it in your own terminal: houston workflow hooks --reveal";
  }
  return undefined;
};

/** The hooks with each secret token read from the secret store on this machine, opened once. */
export const revealHookPaths = Effect.fn("WorkflowApprovalCli.revealHookPaths")(function* <
  Hook extends { readonly path: string },
>(flags: Flags, hooks: ReadonlyArray<Hook>) {
  const environment = yield* HostProcess.Environment;
  const refusal = revealRefusal(environment, Boolean(process.stdin.isTTY));
  if (refusal !== undefined) return yield* new ThreadUsageError({ detail: refusal });
  if (hooks.length === 0) return hooks;
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  return yield* Effect.gen(function* () {
    const secrets = yield* HoustonSecrets.HoustonSecrets;
    return yield* Effect.forEach(hooks, (hook) =>
      Effect.gen(function* () {
        const hookId = decodeURIComponent(hook.path.split("/").at(-2) ?? "");
        const kept = yield* secrets.get(yield* HookTokens.entryName(hookId));
        return Option.isSome(kept)
          ? { ...hook, path: hook.path.replace(LAST_SEGMENT, Redacted.value(kept.value)) }
          : hook;
      }),
    );
  }).pipe(
    Effect.provide(
      HoustonSecrets.layerWithoutImport.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
    Effect.mapError((error) => new ThreadUsageError({ detail: error.message })),
  );
});

export const approvalCommands = [approvalsCommand, inspectCommand, approveCommand, revokeCommand];
