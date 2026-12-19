import { OrchestratorMcpFailure } from "@houston-app/contracts";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { searchHelpIndex } from "../helpDocs.ts";
import { helpDocsDirectories, loadHelpIndex } from "../helpDocsFiles.ts";
import { HELP_SEARCH_DEFAULT_LIMIT, HoustonHelpToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(HoustonHelpToolkit, {
  houston_help_search: McpToolAccess.reads(({ query, limit }) =>
    Effect.gen(function* () {
      const index = yield* loadHelpIndex(yield* helpDocsDirectories()).pipe(
        Effect.catchTags({
          HelpDocsUnavailableError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
            ),
          HelpDocsUnreadableError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
            ),
        }),
      );
      const found = searchHelpIndex(index, query, limit ?? HELP_SEARCH_DEFAULT_LIMIT);
      return {
        results: found.map(({ title, section, settingsPaths, text }) => ({
          page: title,
          section,
          settingsPaths,
          text,
        })),
        ...(found.length === 0
          ? {
              hint: `No section matched "${query}". Try other words from the user's question. The pages are: ${index.documents.map(({ title }) => title).join(", ")}.`,
            }
          : {}),
      };
    }),
  ),
});
