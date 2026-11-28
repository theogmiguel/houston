import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@houston-app/contracts";
import type { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const presentations = vi.hoisted(() => ({
  atom: null as unknown as Atom.Writable<unknown>,
  phone: false,
}));

vi.mock(import("../../state/presentation"), async () => {
  const { Atom } = await import("effect/reactivity");
  // Kept alive: the tooltip mounts on hover, long after the test set the value.
  presentations.atom = Atom.make(new Map()).pipe(Atom.keepAlive) as never;
  return {
    environmentPresentations: { presentationsWithProvidersAtom: presentations.atom },
    environmentSummaries: {},
    useEnvironmentPresentation: () => ({ isReady: false, presentation: null }),
  } as never;
});
vi.mock(import("../../mobile/usePhone"), async (importOriginal) => ({
  ...(await importOriginal()),
  useIsPhone: () => presentations.phone,
}));
vi.mock("./SidebarUpdatePill", () => ({ SidebarUpdateArchitectureWarning: () => <></> }));
vi.mock("./SidebarUpdatesButton", () => ({ SidebarUpdatesButton: () => null }));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => <></> }));

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarChromeFooter } from "./SidebarChrome";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const CHECKED_AT = new Date(NOW - 2 * 60_000).toISOString();
const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const session = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent,
  resetsAt: inHours(2),
  windowDurationMins: 300,
});
const weekly = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  resetsAt: inHours(96),
  windowDurationMins: 10_080,
});

function account(
  id: string,
  windows: readonly ServerProviderUsageWindow[],
  auth: Partial<ServerProvider["auth"]> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "2.1.0",
    status: "ready",
    auth: { status: "authenticated", label: "Claude Max Subscription", ...auth },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: CHECKED_AT, windows },
  };
}

async function showFooter(providers: readonly ServerProvider[], router = "/") {
  appAtomRegistry.set(
    presentations.atom as never,
    new Map([
      [
        EnvironmentId.make("desk"),
        { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
      ],
    ]) as never,
  );
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <TooltipProvider delay={0}>
        <SidebarProvider defaultOpen>
          <div style={{ width: 240, position: "fixed", bottom: 0, left: 0 }}>
            <SidebarChromeFooter />
          </div>
        </SidebarProvider>
      </TooltipProvider>
    </RegistryContext.Provider>,
    { router },
  );
}

const popup = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
const usageButton = (screen: Awaited<ReturnType<typeof showFooter>>) =>
  screen.getByRole("button", { name: "Usage" }).element();

/** Fixes the clock the tooltip reads and puts the window and phone flag back when the test ends. */
async function enter(
  options: { readonly phone?: boolean; readonly viewport?: [number, number] } = {},
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  presentations.phone = options.phone ?? false;
  if (options.viewport) await page.viewport(...options.viewport);
  return {
    async [Symbol.asyncDispose]() {
      vi.useRealTimers();
      presentations.phone = false;
      await page.viewport(1280, 720);
    },
  };
}

describe("the Usage button", () => {
  it("sits beside Settings and the theme button", async () => {
    await using _env = await enter();
    await using screen = await showFooter([]);
    const rect = (name: string | RegExp) =>
      screen.getByRole("button", { name }).element().getBoundingClientRect();
    const [settings, usage, theme] = [rect("Settings"), rect("Usage"), rect(/^Theme:/)];
    expect(usage.top).toBe(settings.top);
    expect(usage.top).toBe(theme.top);
    expect(usage.width).toBe(28);
    expect(settings.right).toBeLessThanOrEqual(usage.left);
    expect(usage.right).toBeLessThanOrEqual(theme.left);
  });

  it("opens Settings ▸ Usage on a desktop", async () => {
    await using _env = await enter();
    await using screen = await showFooter([]);
    await userEvent.click(usageButton(screen));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings/usage"));
  });

  it("opens the Usage page on a phone", async () => {
    await using _env = await enter({ phone: true });
    await using screen = await showFooter([]);
    await userEvent.click(usageButton(screen));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));
  });
});

describe("the Usage tooltip", () => {
  it("is only the label when no provider reports limits", async () => {
    await using _env = await enter();
    await using screen = await showFooter([]);
    await userEvent.hover(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toBe("Usage"));
  });

  it("is only the label when a provider's limits could not be read", async () => {
    await using _env = await enter();
    const failed = {
      ...account("work", []),
      usageLimits: {
        checkedAt: CHECKED_AT,
        windows: [],
        unavailable: { reason: "probeFailed" as const },
      },
    };
    await using screen = await showFooter([failed]);
    await userEvent.hover(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toBe("Usage"));
  });

  it("opens on keyboard focus and summarises one account", async () => {
    await using _env = await enter();
    await using screen = await showFooter([
      account("work", [session(12), weekly(70)], { email: "work@example.com" }),
    ]);
    screen.getByRole("button", { name: "Settings" }).element().focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toContain("88% left"));
    const text = popup()!.textContent!;
    expect(text).toContain("Claude");
    expect(text).toContain("Max");
    expect(text).not.toContain("Subscription");
    expect(text).toContain("Session");
    expect(text).toContain("30% left");
    expect(text).toContain("resets in");
    expect(text).not.toContain("more");
    expect(text).not.toContain("work@example.com");
  });

  it("cuts to four rows and counts the rest", async () => {
    await using _env = await enter();
    await using screen = await showFooter(
      ["a", "b", "c"].map((id) => account(id, [session(10), weekly(20)])),
    );
    await userEvent.hover(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toContain("and 2 more"));
    expect(popup()!.querySelectorAll("[aria-hidden] > div")).toHaveLength(4);
  });

  it("stays inside a short window, with fewer rows", async () => {
    await using _env = await enter({ viewport: [900, 360] });
    await using screen = await showFooter(
      ["a", "b", "c"].map((id) => account(id, [session(10), weekly(20)])),
    );
    await userEvent.hover(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toMatch(/and \d+ more/));
    const rect = popup()!.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(popup()!.querySelectorAll("[aria-hidden] > div").length).toBeLessThan(4);
  });

  it("truncates long account names instead of widening", async () => {
    await using _env = await enter();
    await using screen = await showFooter([
      account("work", [session(10)], { label: "Claude Max Subscription for a very long plan" }),
      {
        ...account("home", [session(10)]),
        displayName: "An account name that is far too long to fit on one line of the tooltip",
      },
    ]);
    await userEvent.hover(usageButton(screen));
    await vi.waitFor(() => expect(popup()?.textContent).toContain("far too long"));
    const rect = popup()!.getBoundingClientRect();
    expect(rect.width).toBeLessThanOrEqual(272);
    expect(popup()!.scrollHeight).toBeLessThanOrEqual(popup()!.clientHeight);
  });
});
