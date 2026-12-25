import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { SidebarControl } from "../../components/AppSidebarLayout";
import {
  SidebarBrandWidthProbe,
  SidebarChromeHeader,
} from "../../components/sidebar/SidebarChrome";
import { resolveThreadSidebarMinimumWidth } from "../../components/threadSidebarWidth";
import { SidebarProvider } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { render } from "../../../test/render";

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => (atom === primaryServerKeybindingsAtom ? [] : null)) as never,
}));

function setPrivacy(enabled: boolean, options: { stageBadge?: boolean } = {}) {
  // The stage badge some channels show beside the name is not what most tests are about.
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    privacyModeEnabled: enabled,
    environmentIdentificationMode: options.stageBadge === true ? "pill" : "none",
  });
  // PrivacyModeHost owns this attribute; the title bar's room for the pill follows it.
  if (enabled) document.documentElement.dataset.privacyMode = "on";
  onTestFinished(() => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    delete document.documentElement.dataset.privacyMode;
  });
}

const rect = (element: Element) => element.getBoundingClientRect();
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe("privacy pill placement", () => {
  it("sits in the sidebar's brand row between the name and the hide button", async () => {
    setPrivacy(true);
    const container = document.createElement("div");
    container.style.cssText = "width: 280px;";
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader isDesktopHost={false} />
      </SidebarProvider>,
      { container },
    );

    const pill = screen.getByRole("button", { name: /Privacy on/ }).element();
    const hide = screen.getByRole("button", { name: "Hide sidebar" }).element();
    const name = screen.getByText("Houston").element();

    expect(getComputedStyle(pill).position).not.toBe("fixed");
    expect(pill.textContent).toContain("Privacy on");
    expect(rect(pill).left).toBeGreaterThanOrEqual(rect(name).right);
    expect(overlaps(rect(pill), rect(hide))).toBe(false);
    expect(rect(pill).right).toBeLessThanOrEqual(280);
  });

  it("keeps the narrowest sidebar wide enough for the pill beside the name", async () => {
    setPrivacy(true);
    let probed = 0;
    await using _probe = await render(
      <SidebarBrandWidthProbe onWidthChange={(width) => (probed = width)} />,
    );
    await vi.waitFor(() => expect(probed).toBeGreaterThan(0));
    const minimum = resolveThreadSidebarMinimumWidth(probed);

    const container = document.createElement("div");
    container.style.cssText = `width: ${minimum}px;`;
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader isDesktopHost={false} />
      </SidebarProvider>,
      { container },
    );

    const pill = screen.getByRole("button", { name: /Privacy on/ }).element();
    const hide = screen.getByRole("button", { name: "Hide sidebar" }).element();
    expect(rect(pill).right).toBeLessThanOrEqual(rect(hide).left);
    expect(rect(hide).right).toBeLessThanOrEqual(minimum);
  });

  it("measures the stage badge in the brand row's minimum width", async () => {
    async function probedWidth(stageBadge: boolean) {
      setPrivacy(true, { stageBadge });
      let probed = 0;
      await using _probe = await render(
        <SidebarBrandWidthProbe onWidthChange={(width) => (probed = width)} />,
      );
      await vi.waitFor(() => expect(probed).toBeGreaterThan(0));
      return probed;
    }

    const without = await probedWidth(false);
    const withBadge = await probedWidth(true);

    // The badge, and the gap and margin the row puts before it, add to the width the row needs.
    expect(withBadge).toBeGreaterThan(without + 30);
  });

  it("is absent from the brand row while privacy mode is off", async () => {
    setPrivacy(false);
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader isDesktopHost={false} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Houston")).toBeVisible();
    expect(screen.getByRole("button", { name: /Privacy on/ }).elements()).toHaveLength(0);
  });

  it("sits beside the sidebar toggle once the sidebar is closed, clear of the header content", async () => {
    setPrivacy(true);
    await page.viewport(600, 400);
    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <SidebarControl />
        <div style={{ flex: 1 }}>
          <WorkspacePageHeader>
            <span data-testid="title">Thread title</span>
          </WorkspacePageHeader>
        </div>
      </SidebarProvider>,
    );

    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" }).element();
    const pill = screen.getByRole("button", { name: /Privacy on/ }).element();
    const title = screen.getByTestId("title").element();

    expect(getComputedStyle(pill).position).not.toBe("fixed");
    expect(rect(pill).left).toBeGreaterThanOrEqual(rect(toggle).right);
    expect(rect(pill).top).toBeGreaterThanOrEqual(0);
    expect(overlaps(rect(pill), rect(title))).toBe(false);
    expect(rect(title).left).toBeGreaterThanOrEqual(rect(pill).right);
  });

  it("leaves the title bar as it was while privacy mode is off", async () => {
    setPrivacy(false);
    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <SidebarControl />
        <WorkspacePageHeader>
          <span data-testid="title">Thread title</span>
        </WorkspacePageHeader>
      </SidebarProvider>,
    );

    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" }).element();
    expect(screen.getByRole("button", { name: /Privacy on/ }).elements()).toHaveLength(0);
    expect(rect(screen.getByTestId("title").element()).left).toBeGreaterThanOrEqual(
      rect(toggle).right,
    );
  });
});
