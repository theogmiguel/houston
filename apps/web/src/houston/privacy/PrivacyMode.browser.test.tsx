import { MessageId, EnvironmentId } from "@houston-app/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@houston-app/contracts/settings";
import * as Option from "effect/Option";
import { createRef, type ComponentProps } from "react";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";

import { CommandBlock } from "../../components/CommandBlock";
import { MessagesTimeline } from "../../components/chat/MessagesTimeline";
import { ToastProvider, toastManager } from "../../components/ui/toast";
import { __setClientSettingsForTests, updateClientSettings } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { PrivacyModeHost, PrivacyModePill } from "./PrivacyModeHost";
import { selectionTextWithOriginals } from "./domMasker";

const identity = vi.hoisted(() => ({
  configs: new Map([
    [
      "environment-local",
      {
        cwd: "/home/theo/Houston",
        keybindingsConfigPath: "/home/theo/.houston/keybindings.json",
      },
    ],
  ]),
}));

vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() => identity.configs) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: {
      sourceControlProviders: [{ auth: { account: Option.some("octocat"), accounts: [] } }],
    },
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: () => {},
  })) as never,
}));

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const SECRET_LINE = `Open /home/theo/Houston/app.ts, ask jane@corp.io, thanks octocat, token ${TOKEN}`;

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

function message(text: string, role: "user" | "assistant", id: string): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  };
}

function timelineProps(entries: ReadonlyArray<Entry>): TimelineProps {
  return {
    isWorking: false,
    listRef: createRef(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenTurnDiff: () => {},
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: EnvironmentId.make("environment-local"),
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
    timelineEntries: entries as Entry[],
  };
}

function setPrivacy(enabled: boolean) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: enabled });
  onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
}

async function renderTimelineWithHost() {
  const container = document.createElement("div");
  container.style.cssText = "height: 700px; width: 900px; display: flex; flex-direction: column;";
  return render(
    <>
      <MessagesTimeline
        {...timelineProps([
          message(SECRET_LINE, "user", "user-1"),
          message(
            `Edited \`/home/theo/Houston/app.ts\` for jane@corp.io.\n\n\`\`\`sh\ncat /home/theo/.config/token ${TOKEN}\n\`\`\`\n\nLogin: octocat`,
            "assistant",
            "assistant-1",
          ),
        ])}
      />
      <CommandBlock command={`cat /home/theo/Houston/notes.txt ${TOKEN}`} />
      <PrivacyModeHost />
      <PrivacyModePill />
    </>,
    { container },
  );
}

const ORIGINALS = ["/home/theo", "jane@corp.io", "octocat", TOKEN];

describe("privacy mode", () => {
  it("renders only markers for a home path, e-mail, login and token", async () => {
    setPrivacy(true);
    await using screen = await renderTimelineWithHost();

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("~/Houston/app.ts");
    });
    const text = screen.container.textContent ?? "";
    for (const original of ORIGINALS) expect(text).not.toContain(original);
    expect(text).toContain("‹e-mail›");
    expect(text).toContain("‹account›");
    expect(text).toContain("‹token›");
    expect(document.documentElement.dataset.privacyMode).toBe("on");
  });

  it("shows the pill and nothing is masked while off", async () => {
    setPrivacy(false);
    await using screen = await renderTimelineWithHost();

    await expect.element(screen.getByText("ask jane@corp.io", { exact: false })).toBeVisible();
    expect(document.querySelector("[data-slot=privacy-pill]")).toBeNull();
    expect(screen.container.textContent).toContain(TOKEN);
  });

  it("shows the pill with a red dot while on", async () => {
    setPrivacy(true);
    await using _screen = await renderTimelineWithHost();

    const pill = page.getByRole("button", { name: /Privacy on/ });
    await expect.element(pill).toBeVisible();
    await expect.element(pill).toHaveTextContent("Privacy on");
    const dot = pill.element().querySelector("span")!;
    expect(getComputedStyle(dot).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("words the pill and its accessible name in the interface language", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      privacyModeEnabled: true,
      language: "pt-BR",
    });
    onTestFinished(() => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS));
    await using _screen = await renderTimelineWithHost();

    const pill = page.getByRole("button", { name: "Privacidade ativa. Clique para desativar." });
    await expect.element(pill).toHaveTextContent("Privacidade ativa");
    expect(document.querySelector("[data-slot=privacy-pill]")?.textContent).not.toContain(
      "Privacy",
    );
  });

  it("restores the original text when switched off, and masks again when switched on", async () => {
    setPrivacy(true);
    await using screen = await renderTimelineWithHost();
    await vi.waitFor(() => expect(screen.container.textContent).toContain("‹token›"));

    await act(() => updateClientSettings({ privacyModeEnabled: false }));
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain(TOKEN);
      expect(screen.container.textContent).toContain("jane@corp.io");
      expect(screen.container.textContent).not.toContain("‹token›");
    });
    expect(document.querySelector("[data-slot=privacy-pill]")).toBeNull();

    await act(() => updateClientSettings({ privacyModeEnabled: true }));
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain(TOKEN));
  });

  it("turns privacy mode off when the pill is clicked", async () => {
    setPrivacy(true);
    await using screen = await renderTimelineWithHost();
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain(TOKEN));

    await page.getByRole("button", { name: /Privacy on/ }).click();

    await vi.waitFor(() => expect(screen.container.textContent).toContain(TOKEN));
    expect(document.querySelector("[data-slot=privacy-pill]")).toBeNull();
  });

  it("copies the real command from a masked command block", async () => {
    setPrivacy(true);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using screen = await renderTimelineWithHost();
    const command = `cat /home/theo/Houston/notes.txt ${TOKEN}`;
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain(command));

    await page.getByRole("button", { name: "Copy command" }).click();

    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(command));
  });

  it("copies the real code from a masked code block", async () => {
    setPrivacy(true);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using screen = await renderTimelineWithHost();
    await vi.waitFor(() => expect(screen.container.textContent).toContain("‹token›"));

    await page.getByRole("button", { name: "Copy code" }).click();

    await vi.waitFor(() =>
      expect(write).toHaveBeenCalledWith(`cat /home/theo/.config/token ${TOKEN}\n`),
    );
  });

  it.each([
    {
      where: "a user message",
      prefix: "Open ~/Houston/app.ts",
      expected: SECRET_LINE,
      clipboard: SECRET_LINE,
    },
    {
      where: "a markdown paragraph",
      prefix: "Edited ",
      expected: "Edited app.ts for jane@corp.io.",
      clipboard: "Edited `/home/theo/Houston/app.ts` for jane@corp.io.",
    },
  ])(
    "puts the original text on the clipboard when masked text in $where is copied",
    async ({ prefix, expected, clipboard }) => {
      setPrivacy(true);
      await using screen = await renderTimelineWithHost();
      await vi.waitFor(() => expect(screen.container.textContent).toContain("‹token›"));
      // Descendants follow their ancestors, so the last match is the innermost element.
      const target = [...screen.container.querySelectorAll("*")]
        .filter((element) => element.textContent?.startsWith(prefix))
        .at(-1);
      expect(target).toBeDefined();

      const selection = window.getSelection()!;
      selection.selectAllChildren(target!);

      // The browser puts line breaks around inline chips in any selection; only the words matter here.
      const words = (text: string | undefined) => text?.replace(/\s+/g, " ").trim();
      expect(words(selectionTextWithOriginals(selection)?.text)).toBe(expected);
      const data = new DataTransfer();
      const copy = new ClipboardEvent("copy", {
        clipboardData: data,
        cancelable: true,
        bubbles: true,
      });
      target!.dispatchEvent(copy);
      expect(copy.defaultPrevented).toBe(true);
      expect(words(data.getData("text/plain"))).toBe(clipboard);
      expect(data.getData("text/html")).not.toContain("‹");
      selection.removeAllRanges();
    },
  );

  it("keeps the markdown a response copies and puts the real values back in it", async () => {
    setPrivacy(true);
    const markdown = [
      "Changed these:",
      "",
      "- `/home/theo/Houston/app.ts`",
      "- mail jane@corp.io",
      "",
      "```sh",
      "cat /home/theo/Houston/notes.txt",
      "```",
      "",
      "| file | owner |",
      "| --- | --- |",
      "| /home/theo/Houston/a.ts | octocat |",
    ].join("\n");
    const container = document.createElement("div");
    container.style.cssText = "height: 700px; width: 900px; display: flex; flex-direction: column;";
    await using screen = await render(
      <>
        <MessagesTimeline {...timelineProps([message(markdown, "assistant", "assistant-md")])} />
        <PrivacyModeHost />
      </>,
      { container },
    );
    await vi.waitFor(() => expect(screen.container.textContent).toContain("‹e-mail›"));
    const target = [...screen.container.querySelectorAll("*")]
      .filter(
        (element) =>
          element.textContent?.startsWith("Changed these:") &&
          element.textContent.includes("owner"),
      )
      .at(-1)!;
    const selection = window.getSelection()!;
    selection.selectAllChildren(target);

    const data = new DataTransfer();
    const copy = new ClipboardEvent("copy", {
      clipboardData: data,
      cancelable: true,
      bubbles: true,
    });
    target.dispatchEvent(copy);

    const text = data.getData("text/plain");
    expect(copy.defaultPrevented).toBe(true);
    expect(text).toContain("/home/theo/Houston/app.ts");
    expect(text).toContain("cat /home/theo/Houston/notes.txt");
    expect(text).toContain("jane@corp.io");
    expect(text).not.toMatch(/[‹›]/);
    // The markdown the response was written in survives: list markers, the fence, table pipes.
    expect(text).toMatch(/^- .*app\.ts/m);
    expect(text).toContain("```");
    expect(text).toMatch(/\|.*a\.ts.*\|.*octocat.*\|/);
    const html = data.getData("text/html");
    expect(html).not.toMatch(/[‹›]/);
    expect(html).toContain("/home/theo/Houston/app.ts");
    expect(html).toContain("<table");
    selection.removeAllRanges();
  });

  it("leaves editable text alone", async () => {
    setPrivacy(true);
    await using screen = await render(
      <>
        <div contentEditable suppressContentEditableWarning data-testid="draft">
          {SECRET_LINE}
        </div>
        <textarea defaultValue={SECRET_LINE} />
        <PrivacyModeHost />
      </>,
      { router: false },
    );
    await vi.waitFor(() => expect(document.documentElement.dataset.privacyMode).toBe("on"));

    expect(screen.getByTestId("draft").element().textContent).toBe(SECRET_LINE);
  });

  it("masks text React adds or changes after privacy mode is on", async () => {
    setPrivacy(true);
    function Counter({ value }: { value: string }) {
      return <p data-testid="live">{value}</p>;
    }
    await using screen = await render(
      <>
        <Counter value="nothing yet" />
        <PrivacyModeHost />
      </>,
      { router: false },
    );
    await vi.waitFor(() => expect(document.documentElement.dataset.privacyMode).toBe("on"));

    await screen.rerender(
      <>
        <Counter value="/home/theo/new.ts" />
        <PrivacyModeHost />
      </>,
    );

    await vi.waitFor(() =>
      expect(screen.getByTestId("live").element().textContent).toBe("~/new.ts"),
    );
    await screen.rerender(
      <>
        <Counter value="plain again" />
        <PrivacyModeHost />
      </>,
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId("live").element().textContent).toBe("plain again"),
    );
  });

  it("masks a toast and restores it when switched off", async () => {
    setPrivacy(true);
    await using _screen = await render(
      <ToastProvider>
        <PrivacyModeHost />
      </ToastProvider>,
    );
    await vi.waitFor(() => expect(document.documentElement.dataset.privacyMode).toBe("on"));

    toastManager.add({
      id: "privacy-toast",
      title: "Saved /home/theo/Houston for jane@corp.io",
      timeout: 0,
    });

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Saved ~/Houston for ‹e-mail›"),
    );
    expect(document.body.textContent).not.toContain("/home/theo");
    await act(() => updateClientSettings({ privacyModeEnabled: false }));
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("Saved /home/theo/Houston for jane@corp.io"),
    );
    toastManager.close("privacy-toast");
  });

  it("masks title and aria-label text", async () => {
    setPrivacy(true);
    await using screen = await render(
      <>
        {/* oxlint-disable-next-line houston/no-native-title-tooltip -- the title attribute is what the test masks */}
        <button type="button" title="/home/theo/Houston" aria-label="Open /home/theo/Houston">
          open
        </button>
        <PrivacyModeHost />
      </>,
      { router: false },
    );
    const button = screen.container.querySelector("button")!;
    await vi.waitFor(() => expect(button.getAttribute("title")).toBe("~/Houston"));
    expect(button.getAttribute("aria-label")).toBe("Open ~/Houston");

    await act(() => updateClientSettings({ privacyModeEnabled: false }));
    await vi.waitFor(() => expect(button.getAttribute("title")).toBe("/home/theo/Houston"));
    expect(button.getAttribute("aria-label")).toBe("Open /home/theo/Houston");
  });
});
