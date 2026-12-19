import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { StyledDiffCodeView } from "../../components/diffs/StyledDiffCodeView";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { render } from "../../../test/render";
import { startDomMasker } from "./domMasker";
import { createTextMasker } from "./maskText";

const masker = createTextMasker({ accountNames: ["octocat", "theo"] });
const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

function shadowTextOf(host: Element): string {
  return host.shadowRoot?.textContent ?? "";
}

describe("shadow roots", () => {
  it("masks a shadow root that exists when masking starts", () => {
    const host = document.createElement("div");
    host.attachShadow({ mode: "open" }).append("open /home/theo/Houston");
    document.body.append(host);
    const dom = startDomMasker([document.body], masker);
    try {
      expect(shadowTextOf(host)).toBe("open ~/Houston");
    } finally {
      dom.stop();
      host.remove();
    }
    expect(shadowTextOf(host)).toBe("open /home/theo/Houston");
  });

  it("masks a shadow root attached and filled after masking starts, then restores the platform call", () => {
    const original = Element.prototype.attachShadow;
    const dom = startDomMasker([document.body], masker);
    const host = document.createElement("div");
    document.body.append(host);
    try {
      expect(Element.prototype.attachShadow).not.toBe(original);
      const shadow = host.attachShadow({ mode: "open" });
      const line = document.createElement("span");
      shadow.append(line);
      line.textContent = `jane@corp.io ${TOKEN}`;
      return vi
        .waitFor(() => expect(shadowTextOf(host)).toBe("‹e-mail› ‹token›"))
        .finally(() => {
          dom.stop();
          host.remove();
          expect(Element.prototype.attachShadow).toBe(original);
        });
    } catch (error) {
      dom.stop();
      host.remove();
      throw error;
    }
  });

  it("masks the title element", () => {
    const title =
      document.head.querySelector("title") ??
      document.head.appendChild(document.createElement("title"));
    const before = title.textContent;
    title.textContent = "Review /home/theo/Houston";
    const dom = startDomMasker([document.body, document.head], masker);
    try {
      expect(document.title).toBe("Review ~/Houston");
    } finally {
      dom.stop();
    }
    expect(document.title).toBe("Review /home/theo/Houston");
    title.textContent = before;
  });

  it("masks a path, an e-mail and a token drawn by the diff viewer", async () => {
    const id = "privacy-diff";
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,3 @@
 const keep = 1;
+const home = "/home/theo/Houston/app.ts"; // jane@corp.io ${TOKEN}
 const tail = 2;
`;
    const fileDiff = parsePatchFiles(patch, id)[0]!.files[0]!;
    const box = document.createElement("div");
    box.style.cssText = "width:640px;height:300px";
    await using _screen = await render(
      <StyledDiffCodeView
        className="h-full"
        items={[{ id, type: "diff", fileDiff, version: 1 }]}
        options={{
          diffStyle: "unified",
          lineDiffType: "none",
          overflow: "scroll",
          theme: resolveDiffThemeName("light"),
          themeType: "light",
        }}
      />,
      { container: box },
    );
    const drawn = () =>
      [...box.querySelectorAll("*")]
        .map((element) => element.shadowRoot?.textContent ?? "")
        .join(" ");
    await vi.waitFor(() => expect(drawn()).toContain("const home"), { timeout: 20_000 });
    expect(drawn()).toContain("/home/theo/Houston/app.ts");

    const dom = startDomMasker([document.body], masker);
    try {
      expect(drawn()).not.toContain("/home/theo");
      expect(drawn()).not.toContain("jane@corp.io");
      expect(drawn()).not.toContain(TOKEN);
      expect(drawn()).toContain("~/Houston/app.ts");
      expect(drawn()).toContain("‹e-mail›");
      expect(drawn()).toContain("‹token›");
    } finally {
      dom.stop();
    }
    expect(drawn()).toContain("/home/theo/Houston/app.ts");
    expect(drawn()).toContain(TOKEN);
  });
});

describe("shadow root tracking", () => {
  it("stops observing a shadow root once its host leaves the document", async () => {
    const OriginalObserver = globalThis.MutationObserver;
    let live = 0;
    globalThis.MutationObserver = class extends OriginalObserver {
      override observe(target: Node, options?: MutationObserverInit): void {
        live += 1;
        super.observe(target, options);
      }
      override disconnect(): void {
        live -= 1;
        super.disconnect();
      }
    };
    const dom = startDomMasker([document.body], masker);
    try {
      const baseline = live;
      for (let mount = 0; mount < 25; mount++) {
        const host = document.createElement("div");
        document.body.append(host);
        host.attachShadow({ mode: "open" }).append("open /home/theo/Houston");
        host.remove();
        // Observers deliver in a microtask, so each unmount is seen before the next mount.
        await Promise.resolve();
      }

      expect(live - baseline).toBe(0);
    } finally {
      dom.stop();
      globalThis.MutationObserver = OriginalObserver;
    }
  });

  it("masks a shadow root again when its host returns to the document", async () => {
    const dom = startDomMasker([document.body], masker);
    const host = document.createElement("div");
    try {
      document.body.append(host);
      host.attachShadow({ mode: "open" }).append("open /home/theo/Houston");
      host.remove();
      // The removal record is delivered in a microtask queued before this await resumes.
      await Promise.resolve();
      document.body.append(host);

      await vi.waitFor(() => expect(shadowTextOf(host)).toBe("open ~/Houston"));
    } finally {
      dom.stop();
      host.remove();
    }
    expect(shadowTextOf(host)).toBe("open /home/theo/Houston");
  });
});
