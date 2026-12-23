import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SurfaceBar, SurfaceBarButton } from "./surface-bar";

it("is 40px with the location between its two ends", async () => {
  await page.viewport(1024, 700);
  await using screen = await render(
    <SurfaceBar start={<span>start</span>} actions={<span>end</span>}>
      <span>where</span>
    </SurfaceBar>,
  );
  const bar = screen.container.querySelector<HTMLElement>("[data-surface-bar]")!;
  expect(bar.getBoundingClientRect().height).toBe(40);
  const left = (text: string) => screen.getByText(text).element().getBoundingClientRect().left;
  expect(left("start")).toBeLessThan(left("where"));
  expect(left("where")).toBeLessThan(left("end"));
});

it("does not run a disabled button and keeps it focusable for its reason", async () => {
  const onClick = vi.fn();
  await using screen = await render(
    <SurfaceBarButton label="Split" disabled disabledReason="Four at most" onClick={onClick}>
      x
    </SurfaceBarButton>,
  );
  const button = screen.getByRole("button", { name: "Split" });
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(button, { force: true });
  expect(onClick).not.toHaveBeenCalled();
  await userEvent.unhover(button);
  await userEvent.hover(button, { force: true });
  await vi.waitFor(
    () =>
      expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(
        "Four at most",
      ),
    { timeout: 10_000 },
  );
});
