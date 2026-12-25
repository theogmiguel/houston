import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";

/**
 * A saved arrangement with every item on a row and all three lines kept, for tests of what the
 * items and lines do wherever someone puts them.
 */
export const FULL_ROW_SETTINGS = {
  ...DEFAULT_CLIENT_SETTINGS,
  sidebarRowLayout: {
    top: ["projectName", "spacer", "time"],
    middle: ["title:truncate"],
    bottom: [
      "branch:wide",
      "tags",
      "spacer",
      "terminals",
      "environment:compact",
      "subagents",
      "pullRequest",
      "agents",
    ],
    hidden: ["issues"],
    keep: ["middle", "bottom"],
  },
};
