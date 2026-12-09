import { useRef } from "react";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { useListFlip } from "./listFlip";
import { configureMotion } from "./registry";

const KEY = "data-row-key";

function List({ order }: { order: ReadonlyArray<string> }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useListFlip(ref, KEY);
  return (
    <div ref={ref}>
      {order.map((key) => (
        <div key={key} {...{ [KEY]: key }} style={{ height: 30 }}>
          {key}
        </div>
      ))}
    </div>
  );
}

const rowOf = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`[${KEY}="${key}"]`)!;

describe("useListFlip", () => {
  it("slides the rows that changed places and leaves the others alone", async () => {
    await using screen = await render(<List order={["a", "b", "c"]} />, { router: false });
    await screen.rerender(<List order={["b", "a", "c"]} />);
    expect(rowOf(screen.container, "a").getAnimations()).toHaveLength(1);
    expect(rowOf(screen.container, "b").getAnimations()).toHaveLength(1);
    expect(rowOf(screen.container, "c").getAnimations()).toHaveLength(0);
  });

  it("starts a row at the place it left", async () => {
    await using screen = await render(<List order={["a", "b"]} />, { router: false });
    await screen.rerender(<List order={["b", "a"]} />);
    const effect = rowOf(screen.container, "a").getAnimations()[0]!.effect as KeyframeEffect;
    expect(effect.getKeyframes()[0]!.transform).toBe("translateY(-30px)");
  });

  it("changes places without animating when animations are off", async () => {
    configureMotion({ off: true });
    using _restore = { [Symbol.dispose]: () => configureMotion({ off: false }) };
    await using screen = await render(<List order={["a", "b", "c"]} />, { router: false });
    await screen.rerender(<List order={["c", "b", "a"]} />);
    expect(screen.container.getAnimations({ subtree: true })).toHaveLength(0);
    expect(screen.container.firstElementChild!.firstElementChild!.textContent).toBe("c");
  });
});
