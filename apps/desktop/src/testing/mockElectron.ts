import { vi } from "vite-plus/test";

// Importing `electron` under Node triggers its lazy binary downloader, causing parallel
// Vitest workers to race on `dist/`. Tests needing specific Electron APIs override this mock.
vi.mock("electron", () => ({}));
