import { useWorkerPool } from "@pierre/diffs/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";

// The provider mounts its children only once every worker has started.
function StartedWorkers() {
  return <output>{useWorkerPool()?.getStats().totalWorkers}</output>;
}

describe("DiffWorkerPoolProvider", () => {
  it("starts two workers however many cores the machine has", async () => {
    vi.spyOn(navigator, "hardwareConcurrency", "get").mockReturnValue(32);

    await render(
      <DiffWorkerPoolProvider>
        <StartedWorkers />
      </DiffWorkerPoolProvider>,
    );

    // Longer than the default: a cold worker start compiles the highlighter in each worker.
    await vi.waitFor(() => expect(document.querySelector("output")?.textContent).toBe("2"), 10_000);
  });
});
