import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { LayoutPageTab } from "./LayoutPageTab";

const tasksPage = vi.hoisted(() => ({ failing: true, renders: 0 }));

vi.mock(import("../components/tasks/TasksPage"), () => ({
  TasksPage: () => {
    tasksPage.renders += 1;
    if (tasksPage.failing) throw new Error("tasks page exploded");
    return <p>Tasks loaded</p>;
  },
}));

it("shows a failing page tab as a notice with Retry and renders the page once Retry succeeds", async () => {
  tasksPage.failing = true;
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await using screen = await render(
      <div>
        <p>rest of the app</p>
        <LayoutPageTab content={{ kind: "tasks" }} />
      </div>,
      { router: false },
    );

    await expect.element(screen.getByText("Couldn't load this page")).toBeVisible();
    await expect.element(screen.getByText("rest of the app")).toBeVisible();

    tasksPage.failing = false;
    await page.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText("Tasks loaded")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Couldn't load this page");
  } finally {
    consoleError.mockRestore();
  }
});
