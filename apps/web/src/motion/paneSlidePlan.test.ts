import { describe, expect, it } from "vite-plus/test";

import { parseInset, planPaneSlides, type PanePlace } from "./paneSlidePlan";

const pane = (id: string, left: number, width: number, top = 0, height = 600): PanePlace => ({
  id,
  left,
  top,
  width,
  height,
});

const plan = (
  previous: PanePlace[],
  next: PanePlace[],
  rest: Partial<Parameters<typeof planPaneSlides>[0]> = {},
) =>
  planPaneSlides({
    previous,
    next,
    cameraBefore: 0,
    cameraNow: 0,
    cameraTravel: 0,
    inFlight: new Map(),
    anchorId: previous[0]?.id ?? null,
    side: null,
    ...rest,
  });

const enter = (id: string, x: number, y = 0) => ({
  id,
  entering: true,
  x,
  y,
  right: 0,
  bottom: 0,
});

describe("planPaneSlides", () => {
  const one = [pane("a", 0, 1000)];

  it("brings a new pane in from the side of its neighbour it was made on", () => {
    expect(plan(one, [pane("a", 0, 496), pane("b", 504, 496)])).toEqual([enter("b", 504)]);
    expect(
      plan(one, [pane("b", 0, 496), pane("a", 504, 496)]).find((slide) => slide.id === "b"),
    ).toEqual(enter("b", -504));
    expect(plan(one, [pane("a", 0, 1000, 0, 296), pane("b", 0, 1000, 304, 296)])).toEqual([
      enter("b", 0, 304),
    ]);
  });

  it("takes the side from a drop rather than from the neighbour", () => {
    const next = [pane("a", 0, 328), pane("b", 336, 328), pane("c", 672, 328)];
    const slides = plan([pane("a", 0, 496), pane("c", 504, 496)], next, {
      anchorId: "c",
      side: "right",
    });
    expect(slides.find((slide) => slide.id === "b")).toEqual(enter("b", 336));
  });

  it("does not repeat the way the camera already carries a new pane", () => {
    const next = [pane("a", 0, 496), pane("b", 504, 496)];
    expect(plan(one, next, { cameraTravel: 600 })).toEqual([]);
    expect(plan(one, next, { cameraTravel: 100 })).toEqual([enter("b", 404)]);
  });

  it("starts a moved pane at its old place and covers only what it gained", () => {
    expect(plan([pane("a", 0, 496), pane("b", 504, 496)], [pane("b", 0, 1000)])).toEqual([
      { id: "b", entering: false, x: 504, y: 0, right: 504, bottom: 0 },
    ]);
    expect(plan([pane("a", 0, 496), pane("b", 504, 496)], [pane("a", 0, 1000)])).toEqual([
      { id: "a", entering: false, x: 0, y: 0, right: 504, bottom: 0 },
    ]);
  });

  it("leaves a pane the camera alone moves to the camera", () => {
    const panes = [pane("a", 0, 500), pane("b", 508, 500)];
    expect(plan(panes, panes, { cameraBefore: 200, cameraNow: 200 })).toEqual([]);
  });

  it("slides a pane the browser's scroll clamp moved on screen", () => {
    const panes = [pane("a", 0, 500)];
    expect(plan(panes, panes, { cameraBefore: 200, cameraNow: 0 })).toEqual([
      { id: "a", entering: false, x: -200, y: 0, right: 0, bottom: 0 },
    ]);
  });

  it("continues a pane moved again from where it is on screen", () => {
    expect(
      plan([pane("a", 0, 1000)], [pane("a", 504, 496)], {
        inFlight: new Map([["a", { x: 200, y: 0, right: 100, bottom: 0 }]]),
      }),
    ).toEqual([{ id: "a", entering: false, x: -304, y: 0, right: 0, bottom: 0 }]);
  });

  it("slides nothing into a strip that had no pane", () => {
    expect(plan([], one)).toEqual([]);
  });
});

describe("parseInset", () => {
  it("reads the cover left on the right and bottom in any shorthand", () => {
    expect(parseInset("inset(0px 120px 0px 0px)")).toEqual({ right: 120, bottom: 0 });
    expect(parseInset("inset(0px 0px 40px)")).toEqual({ right: 0, bottom: 40 });
    expect(parseInset("inset(0px 12px)")).toEqual({ right: 12, bottom: 0 });
    expect(parseInset("none")).toEqual({ right: 0, bottom: 0 });
  });
});
