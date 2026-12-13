// `fs`: a wait on a file inside a project registered in Houston. It looks at the file now and again
// after each burst of changes beside it, reading nothing in between, so it costs no model tokens.
import * as Effect from "effect/Effect";
import type * as Duration from "effect/Duration";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { checkOptions } from "../../workflows/options.ts";
import { type InRun, step, waitAs } from "../../workflows/workflow.ts";
import { FILE_UNTIL, FileReached, type FileUntil, type FileWatch } from "./fileWatch.ts";
import { HoustonStep } from "./houstonStep.ts";

export const fs = {
  /**
   * Wait until a file gets where `until` says: `exists` once it does (at once if it already
   * does), `removed` once it does not, `changed` once it is written or created after the wait
   * began. The path is absolute and inside a project registered in Houston; any other is refused.
   * Gives the file's state, or nothing after `timeout`.
   */
  // oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
  wait: (
    name: string,
    path: string,
    options: { readonly until: FileUntil; readonly timeout?: Duration.Input },
  ): Effect.Effect<Option.Option<FileReached>, never, InRun> => {
    const what = `fs.wait("${name}")`;
    checkOptions(what, options, ["until", "timeout"]);
    if (!FILE_UNTIL.includes(options.until)) {
      throw new Error(
        `${what} cannot wait until ${String(options.until)}: until is one of ${FILE_UNTIL.join(", ")}.`,
      );
    }
    return Effect.orDie(
      Effect.flatMap(
        step(
          `${name}/path`,
          { returns: Schema.String },
          Effect.flatMap(HoustonStep, (houston) => houston.watchablePath(path)),
        ),
        (real) =>
          waitAs("wait", name, {
            returns: FileReached,
            timeout: options.timeout,
            watch: { kind: "fs", until: options.until, path: real } satisfies FileWatch as never,
          }),
      ),
    );
  },
};
