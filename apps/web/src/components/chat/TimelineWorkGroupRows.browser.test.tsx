import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { LiveActivityContent } from "./TimelineWorkGroupRows";

const LABEL = "Read src/components/chat/TimelineWorkGroupRows.tsx";

/** The animations the label subtree runs, in no particular order. */
function animationsIn(element: Element): CSSAnimation[] {
  return element.getAnimations({ subtree: true }) as CSSAnimation[];
}

function animatedProperties(animation: CSSAnimation): string[] {
  const frames = (animation.effect as KeyframeEffect).getKeyframes();
  const bookkeeping = new Set(["offset", "computedOffset", "easing", "composite"]);
  return [
    ...new Set(
      frames.flatMap((frame) => Object.keys(frame).filter((key) => !bookkeeping.has(key))),
    ),
  ];
}

describe("LiveActivityContent shine", () => {
  it("sweeps a bright copy under the compositor instead of repainting the label", async () => {
    await using screen = await render(
      <LiveActivityContent label={LABEL} iconName={undefined} active />,
      { router: false },
    );

    const label = screen.container.querySelector(".live-tool-shine");
    expect(label).not.toBeNull();
    expect(screen.container.querySelector(".live-tool-shine-paint")).toBeNull();

    const sweep = label!.querySelector(".live-tool-shine-sweep");
    expect(sweep?.getAttribute("aria-hidden")).toBe("true");
    expect(sweep?.querySelector(".live-tool-shine-copy")?.textContent).toBe(LABEL);

    const animations = animationsIn(label!);
    expect(animations.map((animation) => animation.animationName).sort()).toEqual([
      "live-tool-shine-counter",
      "live-tool-shine-sweep",
    ]);
    // A compositor-only sweep animates transforms; any other property would repaint the glyphs.
    for (const animation of animations)
      expect(animatedProperties(animation)).toEqual(["transform"]);
  });

  it("keeps the clipped-gradient sweep for a label that is not plain text", async () => {
    await using screen = await render(
      <LiveActivityContent
        label={<a href="https://example.com">Read the file</a>}
        iconName={undefined}
        active
      />,
      { router: false },
    );

    const label = screen.container.querySelector(".live-tool-shine-paint");
    expect(label).not.toBeNull();
    expect(screen.container.querySelector(".live-tool-shine-sweep")).toBeNull();
    expect(animationsIn(label!).map((animation) => animation.animationName)).toEqual([
      "live-tool-shine-paint",
    ]);
  });

  it("adds no sweep when the row is not active", async () => {
    await using screen = await render(<LiveActivityContent label={LABEL} iconName={undefined} />, {
      router: false,
    });

    expect(screen.container.querySelector(".live-tool-shine")).toBeNull();
    expect(screen.container.querySelector(".live-tool-shine-paint")).toBeNull();
    expect(screen.container.querySelector(".live-tool-shine-sweep")).toBeNull();
  });
});
