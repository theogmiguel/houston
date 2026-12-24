import { expect, it, vi } from "vite-plus/test";

// Each factory records that its module was evaluated, then hands back the real module.
const evaluated = vi.hoisted(() => new Set<string>());
vi.mock("./browser/HostedBrowserWebview", async (importOriginal) => {
  evaluated.add("HostedBrowserWebview");
  return importOriginal();
});

// The first import transforms a large part of the renderer's module graph.
const COLD_IMPORT_TIMEOUT_MS = 60_000;

it(
  "loading the preview host evaluates no webview code before a tab exists",
  async () => {
    await import("./browser/ElectronBrowserHost");

    expect([...evaluated]).toEqual([]);
  },
  COLD_IMPORT_TIMEOUT_MS,
);
