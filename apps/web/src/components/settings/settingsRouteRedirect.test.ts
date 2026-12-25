import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route } from "../../routes/_chat.settings";

async function redirectFor(pathname: string, hash = ""): Promise<string | null> {
  try {
    await Route.options.beforeLoad?.({ location: { pathname, hash }, search: {} } as never);
    return null;
  } catch (error) {
    if (!isRedirect(error)) throw error;
    return String(error.options.to);
  }
}

describe("settings route redirects", () => {
  it("sends an old link to the page its row moved to before the route renders", async () => {
    expect(await redirectFor("/settings/general", "time-format")).toBe("/settings/app");
    expect(await redirectFor("/settings/worktrees")).toBe("/settings/threads");
    expect(await redirectFor("/settings/connections", "remote-environments")).toBe(
      "/settings/machines",
    );
  });

  it("leaves a current page alone", async () => {
    expect(await redirectFor("/settings/app", "time-format")).toBeNull();
  });
});
