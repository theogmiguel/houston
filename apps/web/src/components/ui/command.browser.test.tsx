import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { CommandShortcut } from "./command";

async function keycaps(label: string): Promise<ReadonlyArray<string | null>> {
  await using screen = await render(<CommandShortcut>{label}</CommandShortcut>, {
    router: false,
  });
  return [...screen.container.querySelectorAll('[data-slot="kbd"]')].map((key) => key.textContent);
}

it("draws one keycap per key of a spelled-out shortcut", async () => {
  expect(await keycaps("Ctrl+Shift+N")).toEqual(["Ctrl", "Shift", "N"]);
});

it("draws one keycap per modifier glyph of a Mac shortcut", async () => {
  expect(await keycaps("⇧⌘N")).toEqual(["⇧", "⌘", "N"]);
});

it("keeps a trailing plus as the plus key", async () => {
  expect(await keycaps("Ctrl++")).toEqual(["Ctrl", "+"]);
});
