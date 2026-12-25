import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ModelPickerSidebar } from "./ModelPickerSidebar";

function provider(patch: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-30T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    ...patch,
  };
}

const signedOut = provider({
  instanceId: ProviderInstanceId.make("antigravity"),
  driver: ProviderDriverKind.make("antigravity"),
  displayName: "Antigravity",
  status: "error",
  auth: { status: "unauthenticated" },
  message: "Sign in with Google to use Antigravity.",
});

function sidebar(selected: ProviderInstanceId, phone = false) {
  return (
    <TooltipProvider delay={0}>
      <ModelPickerSidebar
        selectedInstanceId={selected}
        onSelectInstance={() => {}}
        onFocusSearch={() => {}}
        instanceEntries={deriveProviderInstanceEntries([provider(), signedOut])}
        showFavorites={false}
        phone={phone}
      />
    </TooltipProvider>
  );
}

it("keeps an unavailable provider in the phone row and says why", async () => {
  await using screen = await render(sidebar(ProviderInstanceId.make("claude"), true));

  const antigravity = screen.container.querySelector<HTMLElement>(
    '[data-model-picker-provider="antigravity"]',
  );
  expect(antigravity?.textContent).toContain("Antigravity");
  expect(antigravity?.textContent).toContain("Sign in with Google to use Antigravity.");
  expect(antigravity?.querySelector("button")?.disabled).toBe(true);
});

it("gives only the unavailable provider a reason line on the phone", async () => {
  await using screen = await render(sidebar(ProviderInstanceId.make("claude"), true));

  const reasons = screen.container.querySelectorAll("[data-model-picker-provider-reason]");
  expect(reasons).toHaveLength(1);

  const ready = screen.container.querySelector('[data-model-picker-provider="claude"]');
  expect(ready?.textContent).toBe("Claude");
});

it("draws icon tabs, names the open one, and keeps each provider's name and say why one is unavailable", async () => {
  await using screen = await render(sidebar(ProviderInstanceId.make("claude")));

  const tabs = Array.from(screen.container.querySelectorAll<HTMLButtonElement>("button"));
  const names = tabs.map((tab) => tab.getAttribute("aria-label"));
  expect(names[0]).toBe("Claude");
  expect(names[1]).toContain("Antigravity");
  expect(names[1]).toContain("Sign in with Google to use Antigravity.");
  for (const tab of tabs) {
    const box = tab.getBoundingClientRect();
    if (tab.getAttribute("aria-pressed") === "true") {
      expect(tab.textContent?.trim()).toBe("Claude");
      expect(box.width).toBeGreaterThan(box.height);
    } else {
      expect(tab.textContent?.trim()).toBe("");
      expect(box.width).toBe(box.height);
    }
  }
  expect(tabs[0]!.getAttribute("aria-pressed")).toBe("true");
  expect(tabs[1]!.disabled).toBe(true);
  // One row: every tab shares a top edge.
  expect(new Set(tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size).toBe(1);
});
