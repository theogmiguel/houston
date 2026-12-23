import { EnvironmentId } from "@houston-app/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({ servers: [] as PreviewableServer[] }));

vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));

import { PreviewEmptyState } from "./PreviewEmptyState";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

const SERVER = {
  host: "127.0.0.1",
  port: 5173,
  processName: "vite",
  source: "scanner",
  requestedUrl: "http://127.0.0.1:5173/",
} as unknown as PreviewableServer;

async function renderEmptyState() {
  const container = document.createElement("div");
  container.style.cssText = "width: 400px; height: 500px; position: relative;";
  return render(
    <PreviewEmptyState
      environmentId={ENVIRONMENT_ID}
      recentEntries={[]}
      onRemoveRecent={() => undefined}
      onOpenUrl={() => undefined}
    />,
    { container },
  );
}

describe("PreviewEmptyState with local servers", () => {
  it("lists the servers as plain rows under their heading, clear of the panel's top edge", async () => {
    mocks.servers = [SERVER];
    await using screen = await renderEmptyState();
    const heading = screen.getByRole("heading", { name: "Running in this thread" }).element();
    const top = heading.getBoundingClientRect().top - screen.container.getBoundingClientRect().top;
    expect(top).toBeGreaterThanOrEqual(40);
    const row = screen.getByRole("button", { name: /127\.0\.0\.1:5173/ }).element();
    expect(row.textContent).toContain("vite");
    expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      heading.getBoundingClientRect().bottom,
    );
  });
});

describe("PreviewEmptyState server rows", () => {
  it("marks each detected local server with a live dot", async () => {
    mocks.servers = [SERVER];
    await using screen = await renderEmptyState();
    const dot = screen.container.querySelector('[data-slot="live-dot"]');
    expect(dot?.getAttribute("aria-label")).toBe("Live");
  });
});
