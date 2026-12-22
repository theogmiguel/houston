import { InfoIcon } from "lucide-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { bannerTrayLines } from "../chat/composerTrayLines";
import { ComposerTray, ComposerTrayRow, type TrayLine, type TrayLineKind } from "./composer-tray";

function line(kind: TrayLineKind, key: string = kind, pinned = false): TrayLine {
  return { key, kind, pinned, row: <ComposerTrayRow>{key}</ComposerTrayRow> };
}

const texts = () => document.querySelector("[data-composer-tray]")!.textContent;

it("draws nothing without lines", async () => {
  await using screen = await render(<ComposerTray lines={[]} />, { router: false });

  expect(screen.container.querySelector("[data-composer-tray]")).toBeNull();
});

it("orders lines by kind, whatever order they arrive in", async () => {
  await using _screen = await render(
    <ComposerTray lines={[line("changes"), line("queue"), line("limit")]} />,
    { router: false },
  );

  expect(texts()).toBe("limitqueuechanges");
});

it("folds everything past three lines, keeping the pinned one in sight", async () => {
  await using _screen = await render(
    <ComposerTray
      lines={[
        line("limit"),
        line("banner"),
        line("queue", "first"),
        line("queue", "second"),
        line("changes", "editing", true),
      ]}
    />,
    { router: false },
  );

  expect(texts()).toBe("limitbannerediting2 more");
  await page.getByRole("button", { name: "2 more" }).click();
  expect(texts()).toBe("limitbannerfirstsecondeditingShow less");
});

it("puts machine notices first and dismisses a dismissible one", async () => {
  const onDismiss = vi.fn();
  const notice = { variant: "default", icon: <InfoIcon /> } as const;
  await using screen = await render(
    <ComposerTray
      lines={bannerTrayLines([
        { ...notice, id: "branch", title: "Branch changed", onDismiss, dismissLabel: "Dismiss" },
        { ...notice, id: "offline", title: "Offline", group: "environment" },
      ])}
    />,
    { router: false },
  );

  expect(texts()).toBe("OfflineBranch changed");
  await screen.getByRole("button", { name: "Dismiss" }).click();
  expect(onDismiss).toHaveBeenCalledOnce();
});

it("gives a narrow notice's detail its own line, with one details button for whatever is cut", async () => {
  const notice = (description: string): TrayLine[] =>
    bannerTrayLines([
      {
        id: "limit",
        variant: "warning",
        icon: <InfoIcon />,
        title: "Usage limit reached",
        description,
        actions: <button type="button">Resume at reset</button>,
      },
    ]);
  const tray = (width: number, description: string) => (
    <div className="@container/composer-surface" style={{ width }}>
      <ComposerTray lines={notice(description)} />
    </div>
  );
  const box = (text: string) => page.getByText(text, { exact: true }).element();
  const details = page.getByRole("button", { name: "Show details: Usage limit reached" });

  await using screen = await render(tray(360, "Resets 14:32"), { router: false });
  const title = box("Usage limit reached");
  expect(box("Resets 14:32").getBoundingClientRect().top).toBeGreaterThanOrEqual(
    title.getBoundingClientRect().bottom,
  );
  expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  await expect.element(details).not.toBeInTheDocument();

  const long = "Resets 14:32 · 3 automatic starts wait until the limit resets (overdue)";
  await screen.rerender(tray(360, long));
  await expect.element(details).toBeVisible();
  expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  await details.click();
  await expect
    .element(page.getByLabelText("Notice details"))
    .toHaveTextContent(`Usage limit reached ${long}`);

  await screen.rerender(tray(720, "Resets 14:32"));
  expect(box("Resets 14:32").getBoundingClientRect().top).toBeCloseTo(
    title.getBoundingClientRect().top,
    0,
  );
});
