import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ListGroup, ListItem, ListPage, ListSearch } from "./list-page";

it("starts and ends the controls row where the list does, at every width", async () => {
  await page.viewport(1440, 800);
  for (const width of [480, 820, 1400]) {
    const container = document.createElement("div");
    container.dataset.sidebarState = "collapsed";
    container.style.cssText = `width: ${width}px; height: 400px; display: flex; flex-direction: column; --workspace-titlebar-content-left: 80px;`;
    await using screen = await render(
      <ListPage
        title="List"
        filters={
          <ListSearch>
            <input data-first className="w-full" />
          </ListSearch>
        }
        trailing={<span data-last>New</span>}
      >
        <ListGroup label="Group">
          <ListItem glyph={null} title="Row" />
        </ListGroup>
      </ListPage>,
      { container },
    );
    const rect = (selector: string) =>
      screen.container.querySelector(selector)!.getBoundingClientRect();
    expect(rect("[data-first]").left, `start at ${width}`).toBeCloseTo(rect("section").left, 0);
    expect(rect("[data-last]").right, `end at ${width}`).toBeCloseTo(rect("section").right, 0);
  }
});
