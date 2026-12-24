import { expect, it, vi } from "vite-plus/test";

// Each factory records that its module was evaluated, then hands back the real module.
const evaluated = vi.hoisted(() => new Set<string>());
vi.mock("./browser/HostedBrowserWebview", async (importOriginal) => {
  evaluated.add("HostedBrowserWebview");
  return importOriginal();
});
vi.mock("./components/chat/TraitsPicker", async (importOriginal) => {
  evaluated.add("TraitsPicker");
  return importOriginal();
});

// The first import transforms a large part of the renderer's module graph.
const COLD_IMPORT_TIMEOUT_MS = 120_000;

it(
  "loading boot modules evaluates no preview webview or composer controls",
  async () => {
    await import("./browser/ElectronBrowserHost");
    await import("./modelSelection");

    expect([...evaluated]).toEqual([]);
  },
  COLD_IMPORT_TIMEOUT_MS,
);
