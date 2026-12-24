import { createRef } from "react";
import { expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { PreviewChromeRow } from "./PreviewChromeRow";

function row(loaded: boolean, url = "") {
  return (
    <PreviewChromeRow
      url={url}
      loading={false}
      canGoBack={loaded}
      canGoForward={false}
      refreshDisabled={!loaded}
      urlInputRef={createRef<HTMLInputElement>()}
      onBack={() => {}}
      onForward={() => {}}
      onRefresh={() => {}}
      onSubmit={() => {}}
    />
  );
}

it("keeps back, forward and reload in place, disabled until a page has loaded", async () => {
  await using empty = await render(row(false));
  for (const name of ["Back", "Forward", "Reload"]) {
    expect(
      empty.container.querySelector(`[aria-label="${name}"]`)?.getAttribute("aria-disabled"),
    ).toBe("true");
  }
  expect(empty.container.querySelector("input")).not.toBeNull();
});

it("says so only when the address is not secure", async () => {
  for (const [url, label] of [
    ["https://example.com/a", null],
    ["http://localhost:5173/a", null],
    ["http://example.com/a", "Not secure"],
  ] as const) {
    await using screen = await render(row(true, url));
    expect(screen.container.textContent?.includes("Not secure")).toBe(label !== null);
  }
});
