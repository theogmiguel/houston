import { createMemoryHistory } from "@tanstack/react-router";
import { ThreadId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithPendingApproval,
  threadWithPendingQuestion,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { loadEmptyLayout } from "../../../test/loadedLayout";
import { render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Boots the whole app; on a loaded 4-vCPU CI runner that has exceeded the default 15 s budget.
const APP_BOOT_TEST_TIMEOUT_MS = 45_000;

it(
  "never offers a decision on a request it does not show while a question is also open",
  async () => {
    const name = "approval-and-question";
    const approval = threadWithPendingApproval(name);
    const question = threadWithPendingQuestion(name);
    using _environment = installFakeEnvironment([
      {
        ...approval,
        items: [...approval.items, question.items.at(-1)!],
        runtimeRequests: [...approval.runtimeRequests!, ...question.runtimeRequests!],
      },
    ]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    loadEmptyLayout();
    await page.viewport(1440, 900);
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${ThreadId.make(name)}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });

    await expect
      .element(page.getByRole("button", { name: "Approve" }), { timeout: 10_000 })
      .toBeVisible();
    await expect
      .element(page.getByText("pnpm install --frozen-lockfile").first(), { timeout: 5_000 })
      .toBeVisible();
  },
  APP_BOOT_TEST_TIMEOUT_MS,
);
