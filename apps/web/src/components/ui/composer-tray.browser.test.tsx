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
