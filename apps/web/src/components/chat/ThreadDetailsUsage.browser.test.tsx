import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@houston-app/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import { ThreadDetailsUsage } from "./ThreadDetailsUsage";

const INSTANCE = ProviderInstanceId.make("claude-main");
// Far enough ahead that every reset is still in the future when the test runs.
const BASE_MS = Date.parse("2099-01-01T00:00:00.000Z");
const CHECKED_AT = new Date(BASE_MS).toISOString();
const inHours = (hours: number) => new Date(BASE_MS + hours * 3_600_000).toISOString();

const window = (
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  label: string,
  usedPercent: number,
): ServerProviderUsageWindow => ({
  id,
  kind,
  label,
  usedPercent,
  resetsAt: inHours(kind === "session" ? 2 : 96),
  windowDurationMins: kind === "session" ? 300 : 10_080,
});

function provider(windows: readonly ServerProviderUsageWindow[]): ServerProvider {
  return {
    instanceId: INSTANCE,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Main",
    enabled: true,
    installed: true,
    version: "2.1.0",
    status: "ready",
    auth: { status: "authenticated", email: "main@example.com" },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: CHECKED_AT, windows },
  };
}

function freshStorage(): Disposable {
  localStorage.clear();
  return { [Symbol.dispose]: () => localStorage.clear() };
}

async function showUsage(windows: readonly ServerProviderUsageWindow[]) {
  return render(
    <TooltipProvider delay={0}>
      <ThreadDetailsUsage
        providerInstanceId={INSTANCE}
        providers={[provider(windows)]}
        sources={[]}
        contextWindow={null}
      />
    </TooltipProvider>,
    { router: "/chat" },
  );
}

const SESSION = window("five_hour", "session", "Session", 30);
const WEEKLY = window("seven_day", "weekly", "Weekly", 60);

describe("thread details usage limits", () => {
  it("lists the windows open and folds them into one provider row that remembers the choice", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([SESSION, WEEKLY]);
    const toggle = screen.getByRole("button", { name: /Claude Main/ });

    await expect.element(page.getByRole("link", { name: "Session: 70% left" })).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Weekly: 40% left" })).toBeVisible();

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(page.getByRole("link", { name: "Session: 70% left" }))
      .not.toBeInTheDocument();
    expect(toggle.element().textContent).toContain("70%");
    expect(toggle.element().textContent).toContain("40%");

    await screen.unmount();
    await using remounted = await showUsage([SESSION, WEEKLY]);
    await expect
      .element(remounted.getByRole("button", { name: /Claude Main/ }))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("counts the windows a folded row leaves out past three", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([
      SESSION,
      WEEKLY,
      window("opus", "other", "Opus", 10),
      window("sonnet", "other", "Sonnet", 20),
    ]);
    await userEvent.click(screen.getByRole("button", { name: /Claude Main/ }));
    const toggle = screen.getByRole("button", { name: /Claude Main/ });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.element().textContent).toContain("70%");
    expect(toggle.element().textContent).toContain("40%");
    expect(toggle.element().textContent).toContain("+2");
    expect(toggle.element().textContent).not.toContain("90%");
  });

  it("opens Usage on the Limits view when a window row is clicked", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([SESSION, WEEKLY]);
    await userEvent.click(page.getByRole("link", { name: "Weekly: 40% left" }));
    expect(readUsagePagePreferences().metric).toBe("limits");
    expect(screen.router?.state.location.pathname).toBe("/usage");
  });
});
