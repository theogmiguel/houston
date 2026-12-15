import { beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import "./i18nSetup";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    /** Defined in vite.config.ts. Moves Playwright's mouse off the page. */
    resetPointer: () => Promise<void>;
    /** Defined in vite.config.ts. The directory HOUSTON_CAPTURE_DIR names, or null when unset. */
    captureDirectory: () => Promise<string | null>;
    /** Defined in vite.config.ts. Saves a PNG (base64) as `<name>.png` in that directory. */
    writeCapture: (name: string, base64: string) => Promise<void>;
  }
}

// Playwright's mouse outlives each test and each file, so whatever the next test mounts
// under its last position starts hovered. Registered here rather than in render() so tests
// that mount without it are covered too. Before each test, not after: a timed-out test keeps
// running and can move the mouse after its own afterEach.
beforeEach(async () => {
  await commands.resetPointer();
});
