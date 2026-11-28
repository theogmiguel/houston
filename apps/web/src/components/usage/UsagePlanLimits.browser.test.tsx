import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@houston-app/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const presentations = vi.hoisted(() => ({
  atom: null as unknown as Atom.Writable<unknown>,
}));

vi.mock(import("../../state/presentation"), async () => {
  const { Atom } = await import("effect/reactivity");
  presentations.atom = Atom.make(new Map()) as never;
  return {
    environmentPresentations: { presentationsWithProvidersAtom: presentations.atom },
    environmentSummaries: {},
    useEnvironmentPresentation: () => ({ isReady: false, presentation: null }),
  } as never;
});

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { UsagePlanLimits } from "./UsagePlanLimits";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const CHECKED_AT = "2026-10-31T11:58:00.000Z";
const ENVIRONMENT = EnvironmentId.make("desk");

function provider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex_work"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "ChatGPT Work",
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated", email: "work@example.com", label: "Pro" },
    checkedAt: CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: CHECKED_AT,
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent: 90,
          resetsAt: "2026-10-31T13:00:00.000Z",
          windowDurationMins: 300,
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 100,
          resetsAt: "2026-11-04T12:00:00.000Z",
          windowDurationMins: 10_080,
        },
      ],
    },
  };
}

async function show(providers: readonly ServerProvider[]) {
  const map = new Map([
    [
      ENVIRONMENT,
      {
        entry: { target: { label: "Desk" } },
        serverConfig: { providers },
      },
    ],
  ]);
  appAtomRegistry.set(presentations.atom as never, map as never);
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsagePlanLimits selectedEnvironmentIds={null} hiddenProviders={new Set()} now={NOW} />
    </RegistryContext.Provider>,
  );
}

it("says so when no selected provider reports limits", async () => {
  await using screen = await show([]);

  await expect.element(screen.getByText("Plan limits")).toBeVisible();
  await expect
    .element(
      screen.getByText("No provider on the selected environments reports subscription limits."),
    )
    .toBeVisible();
});

it("fills the meter, remaining share and reset window from the reported limits", async () => {
  await using screen = await show([provider()]);

  await expect.element(screen.getByText("Codex")).toBeVisible();
  await expect.element(screen.getByText("Pro")).toBeVisible();
  await expect.element(screen.getByText("Session")).toBeVisible();
  await expect.element(screen.getByText("10%")).toBeVisible();
  await expect.element(screen.getByText("Weekly")).toBeVisible();
  await expect.element(screen.getByText("0%")).toBeVisible();
  await expect.element(screen.getByText(/Resets in 1h 0m · ahead of pace/)).toBeVisible();
  await expect.element(screen.getByText(/updated 2m ago/)).toBeVisible();
});

it("heads each account of one provider with its own plan and a redacted email", async () => {
  const work = provider();
  const personal: ServerProvider = {
    ...provider(),
    instanceId: ProviderInstanceId.make("codex_home"),
    displayName: undefined,
    auth: { status: "authenticated", email: "home@example.com", label: "Plus" },
  };
  await using screen = await show([{ ...work, displayName: "ChatGPT Work" }, personal]);

  await expect.element(screen.getByText("ChatGPT Work")).toBeVisible();
  await expect.element(screen.getByText("Pro")).toBeVisible();
  await expect.element(screen.getByText("Plus")).toBeVisible();
  await expect.element(screen.getByLabelText("Toggle account email visibility")).toBeVisible();
  expect(screen.container.textContent).not.toContain("home@example.com");
});

it("shows a window that reset since the last read as empty, not as spent", async () => {
  const stale: ServerProvider = {
    ...provider(),
    usageLimits: {
      checkedAt: "2026-10-31T10:00:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent: 90,
          resetsAt: "2026-10-31T11:00:00.000Z",
          windowDurationMins: 300,
        },
      ],
    },
  };
  await using screen = await show([stale]);

  await expect.element(screen.getByText("100%")).toBeVisible();
});

it("names a provider whose limits could not be read and one that has no reader", async () => {
  const failed: ServerProvider = {
    ...provider(),
    usageLimits: {
      checkedAt: CHECKED_AT,
      windows: [],
      unavailable: { reason: "probeFailed", message: "Could not read limits." },
    },
  };
  const { usageLimits: _none, ...codex } = provider();
  const kiro: ServerProvider = {
    ...codex,
    instanceId: ProviderInstanceId.make("kiro"),
    driver: ProviderDriverKind.make("kiro"),
    displayName: undefined,
  };
  await using screen = await show([failed, kiro]);

  await expect.element(screen.getByText(/ChatGPT Work: Could not read limits\./)).toBeVisible();
  await expect
    .element(screen.getByText(/does not report subscription limits to Houston\./))
    .toBeVisible();
});

it("keeps the bar and the reset time inside the card on a phone", async () => {
  await page.viewport(380, 760);
  using _restore = { [Symbol.dispose]: () => void page.viewport(1280, 720) };
  await using screen = await show([provider()]);

  const card = screen.container.querySelector("section")!.getBoundingClientRect();
  const bar = screen.container.querySelector('[role="group"] span.block')!.getBoundingClientRect();
  const reset = screen
    .getByText(/Resets in 1h 0m/)
    .element()
    .getBoundingClientRect();
  expect(bar.width).toBeGreaterThan(100);
  expect(reset.right).toBeLessThanOrEqual(card.right);
});
