// Method A render scenario for account identity: the whole AppRoot against fakeEnvironment.ts,
// with synthetic accounts only. Captures are made from the proof phase; this test shows the
// display renders with an account and with none.
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { redactedPlaceholder } from "~/components/settings/RedactedSensitiveText";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "./fakeEnvironment";
import { loadEmptyLayout } from "./loadedLayout";
import { render } from "./render";

// The socket is the only fake layer: client-runtime's driver hands every connection the
// in-process session. A string path, since a typed import pulls client-runtime's sources
// into this project, and imports inside, since the factory runs before this file's own.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("./fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The fake server leaves most requests unanswered, which would raise the slow-request toast
// 15s of wall clock after each one, at a different point in every run.
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const THREAD = threadWithHistory("account-thread", 1);
const ACCOUNT = {
  id: "opaque-account-digest",
  email: "dev@example.com",
  plan: "Max",
  organization: "Acme",
};
const SUBSCRIPTION_AUTH = {
  status: "authenticated" as const,
  type: "claude_max_subscription",
  label: "Claude Max Subscription",
  email: "dev@example.com",
};

loadEmptyLayout();
await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

async function mountThread() {
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${THREAD.id}`] }),
  );
  await router.load();
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1400px;";
  return render(<AppRoot router={router} />, { container, router: false });
}

async function openPickerEntry() {
  await expect
    .poll(() => document.querySelector<HTMLElement>("[data-chat-provider-model-picker]"))
    .not.toBeNull();
  await userEvent.click(document.querySelector<HTMLElement>("[data-chat-provider-model-picker]")!);
  await expect
    .poll(() => document.querySelector<HTMLElement>('[data-model-picker-provider="codex"]'))
    .not.toBeNull();
  return document.querySelector<HTMLElement>('[data-model-picker-provider="codex"] button')!;
}

it("names the account beside the instance in the model picker", async () => {
  using _environment = installFakeEnvironment([THREAD], {
    providerAuth: SUBSCRIPTION_AUTH,
    providerAccount: ACCOUNT,
  });
  await using _screen = await mountThread();
  const entry = await openPickerEntry();
  const label = entry.getAttribute("aria-label") ?? "";
  // The email is redacted as Settings hides it; the plan and organization stay visible.
  expect(label).not.toContain("dev@example.com");
  expect(label).toContain(redactedPlaceholder("dev@example.com"));
  expect(label).toContain("Max");
  expect(label).toContain("Acme");
});

it("states an unknown account for an instance that stores none", async () => {
  using _environment = installFakeEnvironment([THREAD]);
  await using _screen = await mountThread();
  const entry = await openPickerEntry();
  expect(entry.getAttribute("aria-label")).toContain("Account unknown");
});
