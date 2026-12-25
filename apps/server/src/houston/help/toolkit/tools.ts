// Houston's help tool for agents: search the user documentation shipped with this build.
import { OrchestratorMcpFailure } from "@houston-app/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import { HELP_SECTION_MAX_CHARS } from "../helpDocs.ts";

/** Sections returned when the caller gives no limit. */
export const HELP_SEARCH_DEFAULT_LIMIT = 3;
/** The most sections one call returns, so the answer stays about 3,000 tokens. */
export const HELP_SEARCH_MAX_LIMIT = 6;
export const HELP_SEARCH_MAX_QUERY_CHARS = 200;

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, FileSystem.FileSystem, Path.Path],
};

const HelpSearchTool = Tool.make("houston_help_search", {
  ...shared,
  description:
    "Search Houston's own user documentation for how to use Houston: its settings, menus, shortcuts and features. Call it before answering a user's 'how do I … in Houston?' or 'where is …?' question, and quote the Settings or menu path it returns. Returns the best-matching sections, each with its page, heading path, and the `Settings ▸ …` paths it names.",
  parameters: Schema.Struct({
    query: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HELP_SEARCH_MAX_QUERY_CHARS),
    ).annotate({
      description: `What the user wants to do or find, in their words. At most ${HELP_SEARCH_MAX_QUERY_CHARS} characters.`,
    }),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HELP_SEARCH_MAX_LIMIT })).annotate({
        description: `Sections to return, 1 to ${HELP_SEARCH_MAX_LIMIT}. Default ${HELP_SEARCH_DEFAULT_LIMIT}.`,
      }),
    ),
  }),
  success: Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        page: Schema.String.annotate({ description: "Documentation page title." }),
        section: Schema.String.annotate({ description: "Heading path inside the page." }),
        settingsPaths: Schema.Array(Schema.String).annotate({
          description: "Settings paths this section names, as `Settings ▸ Page ▸ Section`.",
        }),
        text: Schema.String.annotate({
          description: `The section's Markdown, at most ${HELP_SECTION_MAX_CHARS} characters.`,
        }),
      }),
    ),
    hint: Schema.optionalKey(
      Schema.String.annotate({ description: "Present when nothing matched." }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const HoustonHelpToolkit = Toolkit.make(HelpSearchTool);
