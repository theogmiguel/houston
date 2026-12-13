// Approving a workflow file is the owner's decision, so it is made from the owner's own terminal,
// beside the server, and is not a tool an agent or an outside MCP client is offered. These commands
// read the workflows folder and write the approval to the server's state directly; the running
// server takes it in at its next look at the folder.
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as HostProcess from "@houston-app/shared/HostProcess";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "../../cli/config.ts";
import { jsonFlag, printJson, reportThreadErrors, ThreadUsageError } from "../../cli/thread.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { definitionsFolder } from "../../workflows/WorkflowRuntime.ts";
import * as HoustonSecrets from "../secrets/HoustonSecrets.ts";
import * as Approvals from "./approvals.ts";
import * as HookTokens from "./hookTokens.ts";

/**
 * Why this process may not approve a workflow file, or undefined. An agent's shell carries its
 * thread's id and has no terminal; approving what an agent wrote is the owner's act, not its own.
 */
export const approvalRefusal = (
  environment: Readonly<Record<string, string | undefined>>,
  hasTerminal: boolean,
): string | undefined => {
  const thread = environment.HOUSTON_THREAD_ID?.trim();
  if (thread) {
    return `This shell belongs to thread ${thread}: an agent does not approve workflow files. Run \`houston workflow approve\` from your own terminal.`;
  }
  return hasTerminal
    ? undefined
    : "Approving a workflow file needs an interactive terminal on this machine; stdin and stdout here are not one.";
};

type Flags = { readonly baseDir: Option.Option<string> };

const withLocalState = Effect.fn("cli.workflow.withLocalState")(function* <A, E, R>(
  flags: Flags,
  run: (folder: string) => Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  const layers = Approvals.layer.pipe(
    Layer.provideMerge(SqlitePersistence.layerCliConfig),
    Layer.provideMerge(HoustonSecrets.layerWithoutImport),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ServerConfig.layer(config)),
    Layer.provideMerge(ServerConfig.layer(config)),
    Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
  );
  return yield* Effect.gen(function* () {
    const { directory } = yield* definitionsFolder;
    return yield* run(directory);
  }).pipe(Effect.provide(layers), Effect.scoped);
});

const WORKFLOW_FILE = /^[A-Za-z0-9_][\w.-]*\.(ts|mts|js|mjs)$/;
const LAST_SEGMENT = /[^/]+$/;

const nameArgument = Argument.String("file").pipe(
  Argument.withDescription("The file's name in the workflows folder, such as release.ts."),
);

const approvalsCommand = Command.make("approvals", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List the workflow files, and which of them are approved to run."),
  Command.withHandler((flags) =>
    withLocalState(
      flags,
      Effect.fn("cli.workflow.approvals")(function* (directory) {
        const approvals = yield* Approvals.WorkflowApprovals;
        const fileSystem = yield* FileSystem.FileSystem;
        const names = (yield* fileSystem
          .readDirectory(directory)
          .pipe(Effect.orElseSucceed(() => [])))
          .filter((entry) => WORKFLOW_FILE.test(entry))
          .toSorted();
        const rows = yield* Effect.forEach(names, (name) =>
          Effect.map(approvals.inspect(directory, name), (found) => ({ name, ...found })),
        );
        if (flags.json) return yield* printJson(rows);
        for (const row of rows) {
          yield* Console.log(`${row.state.padEnd(8)}  ${row.name}  ${row.hash ?? "unreadable"}`);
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
    withLocalState(
      flags,
      Effect.fn("cli.workflow.inspect")(function* (directory) {
        const approvals = yield* Approvals.WorkflowApprovals;
        const detail = yield* approvals
          .detail(directory, flags.file)
          .pipe(Effect.mapError((error) => new ThreadUsageError({ detail: error.message })));
        yield* Console.log(`${detail.approval.state}  hash ${detail.approval.hash}`);
        for (const file of detail.current) {
          yield* Console.log(`\n--- ${file.path} ---\n${file.source}`);
        }
        yield* Console.log(
          `\nTo run it as it is: houston workflow approve ${flags.file} --hash ${detail.approval.hash}`,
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
}).pipe(
  Command.withDescription("Approve a workflow file, as the exact content whose hash you pass."),
  Command.withHandler((flags) =>
    withLocalState(
      flags,
      Effect.fn("cli.workflow.approve")(function* (directory) {
        const refusal = approvalRefusal(
          yield* HostProcess.Environment,
          Boolean(process.stdin.isTTY && process.stdout.isTTY),
        );
        if (refusal !== undefined) return yield* new ThreadUsageError({ detail: refusal });
        const approvals = yield* Approvals.WorkflowApprovals;
        if (Option.isNone(flags.hash)) {
          return yield* new ThreadUsageError({
            detail: `Pass --hash with the hash of the file you reviewed. Read it with: houston workflow inspect ${flags.file}`,
          });
        }
        yield* approvals
          .approve(directory, flags.file, flags.hash.value)
          .pipe(Effect.mapError((error) => new ThreadUsageError({ detail: error.message })));
        // The server looks at the folder when a file changes; a touch makes it look now.
        const fileSystem = yield* FileSystem.FileSystem;
        const now = DateTime.toDateUtc(yield* DateTime.now);
        yield* fileSystem
          .utimes(`${directory}/${flags.file}`, now, now)
          .pipe(Effect.ignore({ log: true }));
        yield* Console.log(
          `Approved ${flags.file} (${flags.hash.value}). A running server starts it within a few seconds, if workflows are on.`,
        );
      }),
    ).pipe(reportThreadErrors),
  ),
);

const revokeCommand = Command.make("revoke", { ...projectLocationFlags, file: nameArgument }).pipe(
  Command.withDescription(
    "Take a file's approval away. It stops once its unfinished runs end; cancel them to stop it now.",
  ),
  Command.withHandler((flags) =>
    withLocalState(
      flags,
      Effect.fn("cli.workflow.revoke")(function* (directory) {
        const approvals = yield* Approvals.WorkflowApprovals;
        const had = yield* approvals.revoke(flags.file);
        const fileSystem = yield* FileSystem.FileSystem;
        const now = DateTime.toDateUtc(yield* DateTime.now);
        yield* fileSystem
          .utimes(`${directory}/${flags.file}`, now, now)
          .pipe(Effect.ignore({ log: true }));
        yield* Console.log(had ? `Revoked ${flags.file}.` : `${flags.file} had no approval.`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

/** A hook's secret token, read from the secret store on this machine. */
export const revealHookPath = Effect.fn("WorkflowApprovalCli.revealHookPath")(function* (
  flags: Flags,
  path: string,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  const hookId = decodeURIComponent(path.split("/").at(-2) ?? "");
  return yield* Effect.gen(function* () {
    const secrets = yield* HoustonSecrets.HoustonSecrets;
    const kept = yield* secrets.get(yield* HookTokens.entryName(hookId));
    return Option.isSome(kept) ? path.replace(LAST_SEGMENT, Redacted.value(kept.value)) : path;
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
