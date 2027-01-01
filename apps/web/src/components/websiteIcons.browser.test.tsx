import { EnvironmentId, type ToolActivityIcon } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@houston-app/contracts/settings";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { laterRequestAnswered, watchAddresses } from "../../test/watchAddresses";
import "../index.css";

import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  persistClientSettingsPatch,
} from "../hooks/useSettings";
import ChatMarkdown from "./ChatMarkdown";
import { TimelineRowCtx, type TimelineRowSharedState } from "./chat/timelineRowContext";
import { ToolActivityIconView } from "./chat/TimelineToolActivityIcon";
import { PreviewFavicon } from "./RightPanelTabs";

// The icon service is stood in for by the test server, so nothing leaves the machine.
vi.mock(import("@houston-app/shared/favicon"), async (original) => ({
  ...(await original()),
  faviconUrlForOrigin: (url: string | null | undefined) =>
    url ? `${window.location.origin}/icon-192.png?site=${new URL(url).hostname}` : null,
}));

const iconAddress = (site: string) => `${window.location.origin}/icon-192.png?site=${site}`;
/** Renders with the default client settings, changed by `patch`. */
function mount(ui: ReactElement, patch: Partial<ClientSettings> = {}) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...patch });
  return render(ui);
}

const toolIcon = (icon: ToolActivityIcon) => (
  <TimelineRowCtx
    value={
      {
        resolvedTheme: "light",
        activeThreadEnvironmentId: EnvironmentId.make("local"),
      } as TimelineRowSharedState
    }
  >
    <ToolActivityIconView icon={icon} fallbackName="globe" className="size-3" muted={false} />
  </TimelineRowCtx>
);

/** Every place that shows a site's icon, with the address it asks for. */
const PLACES = [
  {
    place: "a link in a message",
    url: iconAddress("example.com"),
    ui: <ChatMarkdown cwd={undefined} text="[Docs](https://example.com)" />,
  },
  {
    place: "a preview tab",
    url: iconAddress("tab.example.com"),
    ui: <PreviewFavicon capturedUrl={null} url="https://tab.example.com/page" />,
  },
  {
    place: "a tool call that visited a page",
    url: iconAddress("visited.example"),
    ui: toolIcon({
      _tag: "website",
      pageUrl: "https://visited.example/page",
      faviconUrl: iconAddress("visited.example"),
    }),
  },
  {
    place: "a connector's tool call",
    url: iconAddress("connector.example"),
    ui: toolIcon({ _tag: "themed-logo", logoUrl: iconAddress("connector.example") }),
  },
];

describe("website icons", () => {
  it.each(PLACES)("shows the icon beside $place", async ({ url, ui }) => {
    using addresses = watchAddresses();
    await using _screen = await mount(ui);

    await expect.poll(() => addresses.carried(url)).toBe(true);
  });

  it.each(PLACES)(
    "shows a generic icon and asks for nothing beside $place when off",
    async ({ url, ui }) => {
      using addresses = watchAddresses();
      await using screen = await mount(ui, { websiteIconsEnabled: false });

      await expect.poll(() => screen.container.querySelector("svg")).not.toBeNull();
      await laterRequestAnswered();
      expect(addresses.carried(url)).toBe(false);
      expect(screen.container.querySelector("img")).toBeNull();
    },
  );

  it("asks for nothing while a saved off switch is still being read", async () => {
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    await persistClientSettingsPatch({ websiteIconsEnabled: false });
    __resetClientSettingsPersistenceForTests();
    using addresses = watchAddresses();
    await using screen = await render(PLACES[0]!.ui);

    await expect.poll(() => screen.container.querySelector("a svg")).not.toBeNull();
    await laterRequestAnswered();
    expect(addresses.carried(PLACES[0]!.url)).toBe(false);
    localStorage.clear();
  });

  it("keeps the icon the built-in browser captured for a tab when off", async () => {
    const captured =
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await using screen = await mount(
      <PreviewFavicon capturedUrl={captured} url="https://tab.example.com/page" />,
      { websiteIconsEnabled: false },
    );

    expect(screen.container.querySelector("img")?.getAttribute("src")).toBe(captured);
  });
});
