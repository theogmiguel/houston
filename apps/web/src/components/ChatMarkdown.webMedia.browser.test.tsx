import { EnvironmentId, SOURCE_CONTROL_MEDIA_ASSET } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@houston-app/contracts/settings";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../test/render";
import { laterRequestAnswered, uniqueQuery, watchAddresses } from "../../test/watchAddresses";
import "../index.css";

import { __setClientSettingsForTests } from "../hooks/useSettings";
import ChatMarkdown from "./ChatMarkdown";
import { ChatMarkdownAssetImage } from "./chat/ChatMarkdownMedia";
import type { ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { HostImageUrlContext } from "./chat/hostImageUrl";
import { PullRequestMarkdown } from "./pullRequest/PullRequestMarkdown";

// The server cannot fetch any host media here, so each asset falls back to the host's address.
vi.mock(import("~/state/assets"), async (original) => {
  const { Cause } = await import("effect");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const failed = Atom.make(() => AsyncResult.failure(Cause.fail(new Error("unreachable")))).pipe(
    Atom.keepAlive,
  );
  const actual = await original();
  return {
    ...actual,
    assetEnvironment: { ...actual.assetEnvironment, createUrl: () => failed as never },
  };
});

// Every address here is on the test server, so nothing leaves the machine.
function address(file = "icon-192.png"): string {
  return `${window.location.origin}/${file}?web-media=${uniqueQuery()}`;
}

// The default buffer of 250 entries fills with the test's own modules.
performance.setResourceTimingBufferSize(100_000);
const requested = (url: string) =>
  performance.getEntriesByType("resource").some((entry) => entry.name === url);

/** Renders with the default client settings, changed by `patch`. */
function mount(ui: ReactElement, patch: Partial<ClientSettings> = {}) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, ...patch });
  return render(ui);
}

const host = () => window.location.host;
/** A loaded image in a message is the button that opens its preview. */
const shown = (screen: Screen, alt: string) =>
  screen.getByRole("button", { name: `Preview ${alt}` });
const message = (text: string) => <ChatMarkdown cwd={undefined} text={text} />;
// A path on the host loads through the page's own route, without asking.
const hostImages = (text: string, onImageExpand?: (preview: ExpandedImagePreview) => void) => (
  <HostImageUrlContext value={(path) => `${window.location.origin}/icon-192.png?path=${path}`}>
    <ChatMarkdown cwd={undefined} text={text} onImageExpand={onImageExpand} />
  </HostImageUrlContext>
);

describe("web media in a message", () => {
  it.each([
    ["an image", "image", (url: string) => `![chart](${url})`, "icon-192.png"],
    ["an image within a line", "image", (url: string) => `See ![chart](${url}).`, "icon-192.png"],
    ["a video", "video", (url: string) => `![chart](${url})`, "clip.mp4"],
    ["an audio file", "audio", (url: string) => `![chart](${url})`, "clip.mp3"],
    [
      "a protocol-relative image",
      "image",
      (url: string) => `![chart](${url.replace(/^https?:/, "")})`,
      "icon-192.png",
    ],
    [
      "a <picture> source",
      "image",
      (url: string) =>
        `<picture><source media="(prefers-color-scheme: light)" srcset="${url}"><source media="(prefers-color-scheme: dark)" srcset="${url}"><img src="/work/light.png" alt="chart"></picture>`,
      "icon-192.png",
    ],
  ])("loads %s only after a click", async (_name, kind, markdown, file) => {
    const url = address(file);
    using addresses = watchAddresses();
    await using screen = await mount(message(markdown(url)));
    const load = screen.getByRole("button", { name: `Load ${kind} from ${host()}` });
    await expect.element(load).toBeVisible();
    await expect.element(screen.getByText("chart", { exact: false })).toBeVisible();
    await laterRequestAnswered();
    expect(addresses.carried(url)).toBe(false);
    expect(requested(url)).toBe(false);

    await load.click();

    await expect.poll(() => addresses.carried(url)).toBe(true);
    await expect.element(load).not.toBeInTheDocument();
  });

  it("asks for the exact address it showed, and sends no referrer for an image", async () => {
    const url = address();
    await using screen = await mount(message(`![chart](${url})`));

    await screen.getByRole("button", { name: `Load image from ${host()}` }).click();

    const image = shown(screen, "chart");
    await expect.element(image).toHaveAttribute("src", url);
    await expect.element(image).toHaveAttribute("referrerpolicy", "no-referrer");
    await expect.poll(() => requested(url)).toBe(true);
  });

  it("loads with the keyboard", async () => {
    const url = address();
    await using screen = await mount(message(`![chart](${url})`));
    const load = screen.getByRole("button", { name: `Load image from ${host()}` });
    await expect.element(load).toBeVisible();

    (load.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(shown(screen, "chart")).toHaveAttribute("src", url);
  });

  it("remembers the address across renders, and only that address", async () => {
    const url = address();
    const other = `${url}&d=secret`;
    {
      await using screen = await mount(message(`![first](${url})\n\n![again](${url})`));
      await screen
        .getByRole("button", { name: `Load image from ${host()}` })
        .first()
        .click();
      await expect.element(shown(screen, "again")).toHaveAttribute("src", url);
    }

    using addresses = watchAddresses();
    await using screen = await mount(message(`![same](${url})\n\n![other](${other})`));
    await expect.element(shown(screen, "same")).toHaveAttribute("src", url);
    await expect
      .element(screen.getByRole("button", { name: `Load image from ${host()}` }))
      .toBeVisible();
    await laterRequestAnswered();
    expect(addresses.carried(other)).toBe(false);
  });

  it("loads at once with automatic loading turned on", async () => {
    const url = address();
    await using screen = await mount(message(`![chart](${url})`), { autoLoadWebMedia: true });

    await expect.element(shown(screen, "chart")).toHaveAttribute("src", url);
    expect(screen.container.textContent).not.toContain("Load");
  });

  it("loads a file on the host at once", async () => {
    await using screen = await mount(hostImages("![shot](/work/shot.png)"));

    await expect.element(shown(screen, "shot")).toBeInTheDocument();
    expect(screen.container.textContent).not.toContain("Load");
  });

  it("loads an image in a link without following the link", async () => {
    const url = address();
    const target = `${window.location.origin}/somewhere`;
    let followed = false;
    await using screen = await mount(
      <div onClick={(event) => (followed ||= !event.defaultPrevented)}>
        {message(`[![badge](${url})](${target})`)}
      </div>,
    );

    await screen.getByRole("button", { name: `Load image from ${host()}` }).click();

    await expect.element(screen.getByRole("img", { name: "badge" })).toHaveAttribute("src", url);
    expect(followed).toBe(false);
    expect(screen.container.querySelector("a")!.getAttribute("href")).toBe(target);
  });

  it("drops a <source> nested where the sanitizer would lift it into its <picture>", async () => {
    const url = address();
    using addresses = watchAddresses();
    await using screen = await mount(
      hostImages(
        `<picture><abbr><source srcset="${url}"></abbr><img src="/work/chart.png" alt="chart"></picture>`,
      ),
    );

    await expect.element(shown(screen, "chart")).toBeInTheDocument();
    await laterRequestAnswered();
    expect(screen.container.querySelector("source")).toBeNull();
    expect(addresses.carried(url)).toBe(false);
  });

  it("keeps a linked address out of the gallery until it has been chosen", async () => {
    const linked = address("full.png");
    let preview: ExpandedImagePreview | undefined;
    await using screen = await mount(
      hostImages(
        `[![thumb](/work/thumb.png)](${linked})\n\n![other](/work/other.png)`,
        (next) => (preview = next),
      ),
    );
    await expect.element(shown(screen, "other")).toBeInTheDocument();

    await shown(screen, "other").click();

    await expect.poll(() => preview?.images.length).toBe(2);
    expect(preview?.images.map((image) => image.src)).not.toContain(linked);
  });
});

describe("web media outside the message renderer", () => {
  it("loads a pull request video only after a click", async () => {
    const url = address().replace("icon-192.png?", "clip.mp4?");
    using addresses = watchAddresses();
    await using screen = await mount(
      <PullRequestMarkdown text={url} cwd="/repo" environmentId={EnvironmentId.make("local")} />,
    );
    const load = screen.getByRole("button", { name: `Load video from ${host()}` });
    await expect.element(load).toBeVisible();
    await laterRequestAnswered();
    expect(addresses.carried(url)).toBe(false);

    await load.click();

    await expect.poll(() => addresses.carried(url)).toBe(true);
  });

  it.each(["image", "video"] as const)(
    "asks before a %s the server could not fetch loads from its host",
    async (kind) => {
      const url = address(kind === "image" ? "icon-192.png" : "clip.mp4");
      using addresses = watchAddresses();
      await using screen = await mount(
        <ChatMarkdownAssetImage
          environmentId={EnvironmentId.make("local")}
          resource={{ _tag: SOURCE_CONTROL_MEDIA_ASSET, cwd: "/repo", url }}
          fallbackSrc={url}
          kind={kind}
          alt="upload"
        />,
      );
      const load = screen.getByRole("button", { name: `Load ${kind} from ${host()}` });
      await expect.element(load).toBeVisible();
      await laterRequestAnswered();
      expect(addresses.carried(url)).toBe(false);

      await load.click();

      await expect.poll(() => addresses.carried(url)).toBe(true);
    },
  );
});
