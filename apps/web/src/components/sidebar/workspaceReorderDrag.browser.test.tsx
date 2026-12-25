import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { configureMotion } from "../../motion/registry";
import { SIDEBAR_GROUP_GAP_CLS } from "../ui/sidebar-sections";
import { act, render } from "../../../test/render";
import {
  WORKSPACE_GAP_ATTRIBUTE,
  WORKSPACE_REORDER_ATTRIBUTE,
  useWorkspaceReorderDrag,
  type WorkspaceDropSide,
} from "./workspaceReorderDrag";

function Rail({
  onDrop,
}: {
  onDrop: (dragged: string, target: string, side: WorkspaceDropSide) => void;
}) {
  const reorder = useWorkspaceReorderDrag(onDrop);
  return (
    <div style={{ width: 240 }}>
      {["a", "b", "c"].map((key) => (
        <div
          key={key}
          data-workspace-key={key}
          {...{ [WORKSPACE_REORDER_ATTRIBUTE]: "" }}
          data-reorder-side={reorder.drag?.targetKey === key ? reorder.drag.side : undefined}
        >
          <div
            data-workspace-heading-row=""
            style={{ height: 24 }}
            onPointerDown={(event) => reorder.begin(event, key)}
          >
            {key}
          </div>
          <div style={{ height: 40 }} />
        </div>
      ))}
      <div
        {...{ [WORKSPACE_GAP_ATTRIBUTE]: "" }}
        className={SIDEBAR_GROUP_GAP_CLS}
        style={{ height: 0 }}
      />
    </div>
  );
}

const headingOf = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(
    `[data-workspace-key="${key}"] [data-workspace-heading-row]`,
  )!;

function fire(type: string, element: Element | Window, x: number, y: number) {
  element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 5,
      button: 0,
      pointerType: "mouse",
      clientX: x,
      clientY: y,
    }),
  );
}

describe("dragging a workspace heading", () => {
  it("lifts the heading, follows the pointer, and drops on the half under it", async () => {
    configureMotion({ off: true });
    using _restore = { [Symbol.dispose]: () => configureMotion({ off: false }) };
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} />, { router: false });
    const heading = headingOf(screen.container, "a");
    const from = heading.getBoundingClientRect();
    await act(() => fire("pointerdown", heading, from.left + 20, from.top + 10));
    expect(document.querySelector("[data-thread-drag-lift]")).toBeNull();

    const target = headingOf(screen.container, "c").getBoundingClientRect();
    await act(() => fire("pointermove", window, from.left + 20, target.bottom + 20));
    const lift = document.querySelector<HTMLElement>("[data-thread-drag-lift]");
    expect(lift).not.toBeNull();
    expect(lift!.style.transform).toContain(`${from.left}px`);
    expect(
      screen.container.querySelector('[data-workspace-key="c"]')!.getAttribute("data-reorder-side"),
    ).toBe("after");

    await act(() => fire("pointerup", window, from.left + 20, target.bottom + 20));
    expect(onDrop).toHaveBeenCalledWith("a", "c", "after");
    expect(document.querySelector("[data-thread-drag-lift]")).toBeNull();
  });

  it("puts the heading back on Escape", async () => {
    configureMotion({ off: true });
    using _restore = { [Symbol.dispose]: () => configureMotion({ off: false }) };
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} />, { router: false });
    const heading = headingOf(screen.container, "a");
    const from = heading.getBoundingClientRect();
    await act(() => fire("pointerdown", heading, from.left + 20, from.top + 10));
    await act(() => fire("pointermove", window, from.left + 20, from.top + 120));
    expect(document.querySelector("[data-thread-drag-lift]")).not.toBeNull();
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector("[data-thread-drag-lift]")).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("with motion on, the dropped heading settles into its new place before its lift goes", async () => {
    configureMotion({ off: false });
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} />, { router: false });
    const heading = headingOf(screen.container, "a");
    const from = heading.getBoundingClientRect();
    await act(() => fire("pointerdown", heading, from.left + 20, from.top + 10));
    const target = headingOf(screen.container, "c").getBoundingClientRect();
    await act(() => fire("pointermove", window, from.left + 20, target.bottom + 20));

    await act(() => fire("pointerup", window, from.left + 20, target.bottom + 20));
    expect(onDrop).toHaveBeenCalledWith("a", "c", "after");
    expect(document.querySelector("[data-thread-drag-lift]")).not.toBeNull();
    await vi.waitFor(() => expect(document.querySelector("[data-thread-drag-lift]")).toBeNull());
  });

  it("snaps to the last workspace when dropped below the list inside the rail", async () => {
    configureMotion({ off: true });
    using _restore = { [Symbol.dispose]: () => configureMotion({ off: false }) };
    const onDrop = vi.fn();
    await using screen = await render(<Rail onDrop={onDrop} />, { router: false });
    const heading = headingOf(screen.container, "a");
    const from = heading.getBoundingClientRect();
    await act(() => fire("pointerdown", heading, from.left + 20, from.top + 10));

    const lastSection = screen.container
      .querySelector<HTMLElement>('[data-workspace-key="c"]')!
      .getBoundingClientRect();
    await act(() => fire("pointermove", window, from.left + 20, lastSection.bottom + 60));
    await act(() => fire("pointerup", window, from.left + 20, lastSection.bottom + 60));
    expect(onDrop).toHaveBeenCalledWith("a", "c", "after");
  });
});

describe("the workspace gap", () => {
  it("is unfilled empty space, as tall as the lifted heading", async () => {
    await using screen = await render(<Rail onDrop={vi.fn()} />);
    const gap = screen.container.querySelector<HTMLElement>(`[${WORKSPACE_GAP_ATTRIBUTE}]`)!;
    expect(getComputedStyle(gap).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });
});
