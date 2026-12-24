import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { useCompactChipTier } from "./useCompactChipTier";

/** A toolbar whose content needs 300px, less 100px for each tier, beside one neighbour. */
function Toolbar({ neighbour }: { readonly neighbour: number }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const tier = useCompactChipTier(node, true, 400);
  return (
    <div style={{ display: "flex", width: 400 }}>
      <div ref={setNode} data-tier={tier} style={{ display: "flex", flex: "1 1 0", minWidth: 0 }}>
        <div style={{ flex: "none", width: 300 - tier * 100, height: 10 }} />
      </div>
      <div style={{ flex: "none", width: neighbour }} />
    </div>
  );
}

it("takes its labels back when a neighbour gives the toolbar room again", async () => {
  const tier = () => document.querySelector("[data-tier]")?.getAttribute("data-tier");
  await using screen = await render(<Toolbar neighbour={50} />, { router: false });
  await vi.waitFor(() => expect(tier()).toBe("0"));

  await screen.rerender(<Toolbar neighbour={250} />);
  await vi.waitFor(() => expect(tier()).toBe("2"));

  await screen.rerender(<Toolbar neighbour={150} />);
  await vi.waitFor(() => expect(tier()).toBe("1"));

  await screen.rerender(<Toolbar neighbour={50} />);
  await vi.waitFor(() => expect(tier()).toBe("0"));
});
