import { describe, expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { LayoutPaneBody } from "../components/ui/layout-pane";
import { LayoutChatGate } from "./LayoutChatGate";
import { LayoutPaneContext, LONE_PANE } from "./layoutPaneContext";

const ROWS = 2000;
const target = {
  kind: "server",
  threadRef: { environmentId: "environment", threadId: "thread" },
} as Parameters<typeof LayoutChatGate>[0]["target"];

/** A stand-in for a long chat: many nodes, built once so the test holds no list of them. */
function Transcript() {
  return (
    <div>
      {Array.from({ length: ROWS }, (_, row) => (
        <p key={row}>
          row <b>{row}</b>
        </p>
      ))}
    </div>
  );
}

function Pane({ shown }: { shown: boolean }) {
  return (
    <div style={{ width: 800, height: 600, position: "relative" }}>
      <LayoutPaneBody hidden={!shown} placement="window">
        <LayoutPaneContext
          value={{ ...LONE_PANE, tabId: "tab", visible: shown, near: shown, kept: shown }}
        >
          <LayoutChatGate target={target}>
            <Transcript />
          </LayoutChatGate>
        </LayoutPaneContext>
      </LayoutPaneBody>
    </div>
  );
}

async function liveNodes(): Promise<number> {
  const session = cdp() as unknown as {
    send: (method: string) => Promise<{ nodes: number }>;
  };
  for (let pass = 0; pass < 4; pass++) await session.send("HeapProfiler.collectGarbage");
  return (await session.send("Memory.getDOMCounters")).nodes;
}

describe("releasing a chat in a hidden pane body", () => {
  it("frees the chat's DOM nodes while the pane stays hidden", async () => {
    await using screen = await render(<Pane shown />, { router: false });
    await vi.waitFor(() => expect(screen.container.querySelector("p")).not.toBeNull());
    await screen.rerender(<Pane shown={false} />);
    const drawn = await liveNodes();

    // The release delay is long enough for the hidden body to be rendered before the chat leaves.
    await vi.waitFor(() => expect(screen.container.querySelector("p")).toBeNull(), {
      timeout: 5000,
    });

    // Each row is at least a paragraph, a bold and their text.
    expect(drawn - (await liveNodes())).toBeGreaterThan(ROWS * 3);
    const body = screen.container.querySelector<HTMLElement>("[data-layout-pane-body]")!;
    expect(getComputedStyle(body).contentVisibility).toBe("hidden");
    expect(body.getAttribute("style")).toBeFalsy();
  });
});
