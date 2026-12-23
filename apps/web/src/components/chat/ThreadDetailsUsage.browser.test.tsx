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
  it("draws one bar per window with the room left", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([SESSION, WEEKLY]);
    await expect.element(page.getByRole("link", { name: "Session: 70% left" })).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Weekly: 40% left" })).toBeVisible();
    const fills = [...screen.container.querySelectorAll<HTMLElement>("[data-usage-fill]")];
    expect(fills.map((fill) => fill.style.width)).toEqual(["70%", "40%"]);
  });

  it("keeps every window's name whole when a provider reports three", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([
      SESSION,
      WEEKLY,
      window("seven_day_opus", "weekly", "Weekly Opus", 12),
    ]);
    // The details card's width.
    screen.container.style.width = "280px";
    await expect.element(page.getByRole("link", { name: "Weekly Opus: 88% left" })).toBeVisible();
    const labels = [...screen.container.querySelectorAll<HTMLElement>("a .truncate")];
    expect(labels.map((label) => label.textContent)).toEqual(["Session", "Weekly", "Weekly Opus"]);
    for (const label of labels) {
      expect(label.scrollWidth, label.textContent ?? "").toBeLessThanOrEqual(label.clientWidth);
    }
    // The bar left over fills its line instead of leaving half of it empty.
    const [session, , opus] = screen.container.querySelectorAll("a");
    const width = (link?: Element) => link?.getBoundingClientRect().width ?? 0;
    expect(width(opus)).toBeGreaterThan(width(session) * 2);
  });

  it("marks a window that is used up", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([window("five_hour", "session", "Session", 100)]);
    await expect.element(page.getByRole("link", { name: "Session: 0% left" })).toBeVisible();
    expect(screen.container.querySelector('[data-usage-fill="empty"]')).not.toBeNull();
  });

  it("opens Usage when a window row is clicked", async () => {
    using _storage = freshStorage();
    await using screen = await showUsage([SESSION, WEEKLY]);
    await userEvent.click(page.getByRole("link", { name: "Weekly: 40% left" }));
    expect(screen.router?.state.location.pathname).toBe("/usage");
  });
});
