import {
  ProviderDriverKind,
  type HoustonSkillBody,
  type ServerProviderSkill,
} from "@houston-app/contracts";
import {
  COMPOSER_DRAFT_CLIPBOARD_MIME,
  unwrapSkillBlocks,
  wrapSkillBlock,
} from "@houston-app/shared/composerSkillBlock";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { createRef, useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { detectComposerTrigger } from "../../composer-logic";
import { serializeEditorDoc } from "../../composer-rich-text-doc";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { snapshotComposerSend } from "../ChatView.logic";
import { TooltipProvider } from "../ui/tooltip";
import { ComposerCommandMenu } from "./ComposerCommandMenu";
import { ComposerSkillPreview } from "./ComposerSkillPreview";
import { skillExpandMenuItems, skillExpansionReplacement } from "./composerSkillExpansion";
import type { SkillExpandPreview } from "./useSkillExpandPreview";

const PROVIDER = ProviderDriverKind.make("claudeAgent");
const t = (source: string, params?: Record<string, string | number>) =>
  params === undefined
    ? source
    : source.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`));

const skill = (name: string, description: string): ServerProviderSkill => ({
  name,
  description,
  path: `/skills/${name}/SKILL.md`,
  enabled: true,
  scope: "user",
});

const SKILLS = [
  skill("tdd", "Test-driven development with red-green-refactor"),
  skill("deploy", "Ship the app"),
  skill("triage", "Triage issues"),
];

const TDD_BODY =
  "# Test-driven development\n\nWrite the failing test first.\nMake it pass with the smallest change.\n\n```ts\nexpect(sum(1, 2)).toBe(3);\n```\n";

const body = (
  name: string,
  text: string,
  extra: Partial<HoustonSkillBody> = {},
): HoustonSkillBody => ({
  name,
  body: text,
  totalBytes: text.length,
  limitBytes: 65_536,
  truncated: false,
  ...extra,
});

type Previews = Readonly<Record<string, SkillExpandPreview>>;

function readyPreviews(): Previews {
  return {
    tdd: { status: "ready", name: "tdd", skill: body("tdd", TDD_BODY) },
    deploy: { status: "ready", name: "deploy", skill: body("deploy", "# Deploy\n\nShip it.\n") },
    triage: { status: "ready", name: "triage", skill: body("triage", "# Triage\n") },
  };
}

/** The real editor, trigger rule, menu items, menu and insertion text; only the skill read is faked. */
function Harness(props: {
  readonly skills?: ReadonlyArray<ServerProviderSkill>;
  readonly previews?: Previews;
  readonly initial?: string;
  readonly onValue?: (value: string) => void;
  readonly width?: number;
}) {
  const skills = props.skills ?? SKILLS;
  const previews = props.previews ?? readyPreviews();
  const initial = props.initial ?? "";
  const [state, setState] = useState({
    value: initial,
    cursor: initial.length,
    expanded: initial.length,
  });
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [suppressed, setSuppressed] = useState(false);
  const editorRef = createRef<ComposerPromptEditorHandle>();

  const trigger = suppressed ? null : detectComposerTrigger(state.value, state.expanded);
  const items =
    trigger?.kind === "skill-expand"
      ? skillExpandMenuItems({ skills, provider: PROVIDER, query: trigger.query, t })
      : [];
  const open = trigger?.kind === "skill-expand" && !(trigger.query !== "" && items.length === 0);
  const active = items.find((item) => item.id === highlighted) ?? items[0] ?? null;
  const preview: SkillExpandPreview =
    active?.type === "skill-expand"
      ? (previews[active.skill.name] ?? { status: "loading", name: active.skill.name })
      : { status: "idle" };

  const insert = () => {
    if (!trigger || active?.type !== "skill-expand" || preview.status !== "ready") return false;
    const replacement = skillExpansionReplacement({
      skill: preview.skill,
      textBefore: state.value.slice(0, trigger.rangeStart),
      asBlock: true,
    });
    const value =
      state.value.slice(0, trigger.rangeStart) + replacement + state.value.slice(trigger.rangeEnd);
    const cursor = trigger.rangeStart + replacement.length;
    setState({ value, cursor, expanded: cursor });
    setSuppressed(false);
    props.onValue?.(value);
    return true;
  };

  return (
    <TooltipProvider>
      <div style={{ width: props.width ?? 640 }} className="flex flex-col gap-1 bg-(--bg) p-3">
        {open ? (
          <ComposerCommandMenu
            listId="skill-expand-list"
            items={items}
            resolvedTheme="light"
            isLoading={false}
            triggerKind="skill-expand"
            emptyStateText={t("No local skills found.")}
            preview={<ComposerSkillPreview preview={preview} t={t} />}
            translate={t}
            activeItemId={active?.id ?? null}
            onHighlightedItemChange={setHighlighted}
            onSelect={insert}
          />
        ) : null}
        <div className="rounded-lg border border-(--border) bg-(--raised) p-3">
          <ComposerPromptEditor
            editorRef={editorRef}
            value={state.value}
            cursor={state.cursor}
            richTextEnabled
            contextRecords={new Map()}
            skills={[]}
            disabled={false}
            placeholder="Message"
            onChange={(value, cursor, expanded, suppress) => {
              setState({ value, cursor, expanded });
              setSuppressed(suppress);
              props.onValue?.(value);
            }}
            onCommandKeyDown={(key) => {
              if (!open || items.length === 0 || key !== "Enter") return false;
              insert();
              return true;
            }}
            onPaste={() => {}}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

const editorLocator = () => page.getByTestId("composer-editor");
const menuLocator = () => page.getByRole("listbox", { name: "Skills" });

function editorIn(container: HTMLElement) {
  const element = container.querySelector<HTMLElement & { editor: Editor }>(".tiptap");
  if (!element) throw new Error("Composer did not mount");
  return element.editor;
}

async function typeInto(text: string) {
  await userEvent.click(editorLocator());
  await userEvent.keyboard(text);
}

/** Switches the document theme for one test and restores it when the test's scope ends. */
function useTheme(theme: "light" | "dark"): Disposable {
  document.documentElement.classList.toggle("dark", theme === "dark");
  return { [Symbol.dispose]: () => document.documentElement.classList.remove("dark") };
}

describe("typing : opens the skill menu", () => {
  it("shows tdd with its preview, inserts a collapsed block, and sends the edited text", async () => {
    let value = "";
    await using screen = await render(<Harness onValue={(next) => (value = next)} />);

    await typeInto(":td");
    await expect.element(menuLocator()).toBeVisible();
    await expect.element(page.getByRole("option", { name: /:tdd/ })).toBeVisible();
    await expect.element(page.getByText(/Write the failing test first\./)).toBeVisible();
    expect(page.getByRole("option", { name: /:deploy/ }).elements()).toHaveLength(0);

    await userEvent.keyboard("{Enter}");
    const block = screen.container.querySelector<HTMLElement>('[data-composer-skill-block="tdd"]');
    expect(block).not.toBeNull();
    expect(block!.dataset.expanded).toBe("false");
    await expect.element(page.getByText(/tdd/).first()).toBeVisible();
    await expect.element(page.getByText(/· 7 lines|· 8 lines/)).toBeVisible();
    // The body stays in the document but is not shown while collapsed.
    expect(block!.querySelector("code")?.offsetParent).toBeNull();
    expect(value.startsWith("````skill:tdd\n")).toBe(true);

    await userEvent.click(page.getByRole("button", { name: "edit" }));
    expect(block!.dataset.expanded).toBe("true");
    await expect.element(page.getByText(/Write the failing test first\./).last()).toBeVisible();

    const editor = editorIn(screen.container);
    await act(async () => {
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, " Then refactor.");
    });
    expect(value).toContain("````skill:tdd\n");
    expect(value).toContain("Then refactor.");

    const sent = snapshotComposerSend({
      prompt: value,
      images: [],
      files: [],
      terminalContexts: [],
      sendableTerminalContexts: [],
      previewAnnotations: [],
      reviewComments: [],
      threadContexts: [],
      environmentContexts: [],
    }).messageText;
    expect(sent).toBe(unwrapSkillBlocks(value).trim());
    expect(sent).toContain("Write the failing test first.");
    expect(sent).toContain("Then refactor.");
    expect(sent).not.toContain("skill:tdd");
    expect(sent.startsWith("# Test-driven development")).toBe(true);
  });

  it.each(["10:30", "https://x", "see :smile:", "ok :)", "`:td"])(
    "does not open for %j",
    async (text) => {
      await using _screen = await render(<Harness />);
      await typeInto(text);
      expect(menuLocator().elements()).toHaveLength(0);
    },
  );

  it("shows nothing for a colon word that matches no skill", async () => {
    await using _screen = await render(<Harness />);
    await typeInto(":zzz");
    expect(menuLocator().elements()).toHaveLength(0);
  });

  it("starts the block on its own line when the colon follows prose", async () => {
    let value = "";
    await using _screen = await render(<Harness onValue={(next) => (value = next)} />);
    await typeInto("Use :td");
    await userEvent.keyboard("{Enter}");
    expect(value.startsWith("Use \n````skill:tdd\n")).toBe(true);
    expect(unwrapSkillBlocks(value).trim()).toBe(`Use \n${TDD_BODY.trimEnd()}`);
  });

  it("keeps a body that contains its own code fence intact through edit and send", async () => {
    let value = "";
    await using _screen = await render(<Harness onValue={(next) => (value = next)} />);
    await typeInto(":tdd");
    await userEvent.keyboard("{Enter}");
    expect(value.startsWith("````skill:tdd\n")).toBe(true);
    expect(unwrapSkillBlocks(value).trim()).toBe(TDD_BODY.trimEnd());
  });
});

describe("a saved draft with an expanded skill", () => {
  it("reopens collapsed and serializes back to the same text", async () => {
    const saved = `Intro\n${wrapSkillBlock("tdd", "Use $babysit and @src/a.ts\n\n- item\n```\nnot a fence end\n```")}\nOutro`;
    await using screen = await render(<Harness initial={saved} />);
    const block = screen.container.querySelector<HTMLElement>('[data-composer-skill-block="tdd"]');
    expect(block?.dataset.expanded).toBe("false");
    await expect.element(page.getByText(/· 6 lines/)).toBeVisible();
    expect(serializeEditorDoc(editorIn(screen.container).state.doc).value).toBe(saved);
  });

  it("collapses again with done and keeps the edited text", async () => {
    await using screen = await render(
      <Harness initial={`${wrapSkillBlock("tdd", "one")}\nafter`} />,
    );
    const block = screen.container.querySelector<HTMLElement>('[data-composer-skill-block="tdd"]')!;
    await userEvent.click(page.getByRole("button", { name: "edit" }));
    expect(block.dataset.expanded).toBe("true");
    await userEvent.click(page.getByRole("button", { name: "done" }));
    expect(block.dataset.expanded).toBe("false");
    expect(serializeEditorDoc(editorIn(screen.container).state.doc).value).toContain("one");
  });
});

function skillBlockOf(container: HTMLElement) {
  return container.querySelector<HTMLElement>('[data-composer-skill-block="tdd"]')!;
}

/** Tiptap applies a focus position on the next frame, so wait until the caret is really there. */
async function focusAt(editor: Editor, position: number | "end") {
  await act(async () => {
    editor.commands.focus(position);
  });
  await expect
    .poll(() => editor.view.hasFocus() && editor.state.selection.from)
    .toBe(position === "end" ? editor.state.doc.content.size - 1 : position);
}

function copySelection(editor: Editor): DataTransfer {
  const clipboardData = new DataTransfer();
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
  );
  return clipboardData;
}

describe("copying a skill block", () => {
  it("puts the skill text on the plain flavour and pastes back as a collapsed block", async () => {
    const saved = `Intro\n${wrapSkillBlock("tdd", "alpha\nbeta")}\nOutro`;
    let value = "";
    await using screen = await render(
      <Harness initial={saved} onValue={(next) => (value = next)} />,
    );
    const editor = editorIn(screen.container);
    await act(async () => {
      editor.commands.selectAll();
    });
    const clipboardData = copySelection(editor);

    expect(clipboardData.getData("text/plain")).toBe("Intro\nalpha\nbeta\nOutro");
    expect(clipboardData.getData("text/plain")).not.toContain("skill:");
    expect(clipboardData.getData(COMPOSER_DRAFT_CLIPBOARD_MIME)).toBe(saved);

    await act(async () => {
      editor.commands.setContent("");
    });
    await focusAt(editor, "end");
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
    await expect.poll(() => value).toBe(saved);
    expect(skillBlockOf(screen.container).dataset.expanded).toBe("false");
  });

  it("leaves a selection without a skill block as plain text only", async () => {
    await using screen = await render(<Harness initial="just words" />);
    const editor = editorIn(screen.container);
    await act(async () => {
      editor.commands.selectAll();
    });
    const clipboardData = copySelection(editor);
    expect(clipboardData.getData("text/plain")).toBe("just words");
    expect(clipboardData.getData(COMPOSER_DRAFT_CLIPBOARD_MIME)).toBe("");
  });
});

describe("keys next to a collapsed skill block", () => {
  const below = `${wrapSkillBlock("tdd", "alpha\nbeta")}\n`;
  const above = `before\n${wrapSkillBlock("tdd", "alpha\nbeta")}`;
  const endOfBefore = 1 + "before".length;

  const bodyOf = (editor: Editor) => editor.state.doc.child(0).textContent;

  it("selects the block on the first Backspace from the line below, and deletes it on the second", async () => {
    let value = "";
    await using screen = await render(
      <Harness initial={below} onValue={(next) => (value = next)} />,
    );
    const editor = editorIn(screen.container);
    await focusAt(editor, "end");
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");

    await userEvent.keyboard("{Backspace}");
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(skillBlockOf(screen.container).dataset.expanded).toBe("false");
    expect(skillBlockOf(screen.container).dataset.selected).toBe("true");
    expect(bodyOf(editor)).toBe("alpha\nbeta");

    await userEvent.keyboard("{Backspace}");
    expect(screen.container.querySelector("[data-composer-skill-block]")).toBeNull();
    expect(value).not.toContain("skill:tdd");
  });

  it("selects the block on Delete from the line above instead of pulling its text up", async () => {
    await using screen = await render(<Harness initial={above} />);
    const editor = editorIn(screen.container);
    await focusAt(editor, endOfBefore);
    await userEvent.keyboard("{Delete}");
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(editor.state.doc.child(0).textContent).toBe("before");
    expect(skillBlockOf(screen.container).dataset.expanded).toBe("false");
  });

  it.each([
    { key: "ArrowDown", start: endOfBefore },
    { key: "ArrowRight", start: endOfBefore },
    { key: "ArrowUp", start: "end" as const },
    { key: "ArrowLeft", start: "end" as const },
  ])("$key across the block never edits hidden text", async ({ key, start }) => {
    const between = `before\n${wrapSkillBlock("tdd", "alpha\nbeta")}\nafter`;
    await using screen = await render(<Harness initial={between} />);
    const editor = editorIn(screen.container);
    await focusAt(editor, start);
    await userEvent.keyboard(`{${key}}`);
    await userEvent.keyboard("X");
    const block = skillBlockOf(screen.container);
    const bodyText = block.querySelector("code")!.textContent;
    if (block.dataset.expanded === "false") expect(bodyText).toBe("alpha\nbeta");
    expect(editor.state.doc.textContent.split("X")).toHaveLength(2);
  });
});

describe("skill preview states", () => {
  it("shows the empty state for a bare colon with no skills", async () => {
    await using _screen = await render(<Harness skills={[]} />);
    await typeInto(":");
    await expect.element(page.getByText("No local skills found.")).toBeVisible();
  });

  it("shows a loading preview and does not insert until the skill is read", async () => {
    let value = "";
    await using _screen = await render(
      <Harness
        previews={{ tdd: { status: "loading", name: "tdd" } }}
        onValue={(next) => (value = next)}
      />,
    );
    await typeInto(":td");
    await expect.element(page.getByText("Reading skill…")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    expect(value).toBe(":td");
  });

  it("shows the read error with its message", async () => {
    await using _screen = await render(
      <Harness
        previews={{
          tdd: {
            status: "error",
            name: "tdd",
            message:
              'Skill "tdd" of provider instance claudeAgent could not be read at /skills/tdd/SKILL.md.',
          },
        }}
      />,
    );
    await typeInto(":td");
    await expect.element(page.getByText("This skill could not be read.")).toBeVisible();
    await expect.element(page.getByText(/SKILL\.md/)).toBeVisible();
  });

  it("names the limit when a skill was cut", async () => {
    const long = Array.from({ length: 80 }, (_, index) => `Line ${index + 1} of a long skill`).join(
      "\n",
    );
    await using _screen = await render(
      <Harness
        previews={{
          tdd: {
            status: "ready",
            name: "tdd",
            skill: body("tdd", long, { truncated: true, totalBytes: 120_000 }),
          },
        }}
      />,
    );
    await typeInto(":td");
    await expect
      .element(page.getByText("Truncated at 64 KB; the skill file is 117 KB."))
      .toBeVisible();
  });
});

const CAPTURE_DIR = import.meta.env.VITE_SKILL_EXPAND_CAPTURE_DIR as string | undefined;

const LONG_BODY = Array.from(
  { length: 90 },
  (_, index) => `${index + 1}. Step ${index + 1} of a long skill that keeps going past the pane.`,
).join("\n");

async function capture(container: HTMLElement, name: string) {
  await page.screenshot({
    element: container,
    path: `${CAPTURE_DIR}/${name}.png`,
    save: true,
  });
}

/** Writes the screenshots of every state when VITE_SKILL_EXPAND_CAPTURE_DIR names a folder. */
describe.skipIf(!CAPTURE_DIR)("skill expansion captures", () => {
  const scenarios: ReadonlyArray<{
    readonly name: string;
    readonly narrow: boolean;
    readonly run: (container: HTMLElement) => Promise<void>;
    readonly props: Partial<Parameters<typeof Harness>[0]>;
  }> = [
    {
      name: "menu-empty-no-skills",
      narrow: false,
      props: { skills: [] },
      run: async () => typeInto(":"),
    },
    {
      name: "menu-loading-preview",
      narrow: false,
      props: { previews: { tdd: { status: "loading", name: "tdd" } } },
      run: async () => typeInto(":td"),
    },
    {
      name: "menu-preview-error",
      narrow: false,
      props: {
        previews: {
          tdd: {
            status: "error",
            name: "tdd",
            message:
              'Skill "tdd" of provider instance claudeAgent could not be read at /home/dev/.claude/skills/tdd/SKILL.md: ENOENT: no such file or directory. Expected a readable skill file.',
          },
        },
      },
      run: async () => typeInto(":td"),
    },
    { name: "menu-preview-ready", narrow: false, props: {}, run: async () => typeInto(":td") },
    {
      name: "menu-long-skill-truncated",
      narrow: false,
      props: {
        previews: {
          tdd: {
            status: "ready",
            name: "tdd",
            skill: body("tdd", LONG_BODY, { truncated: true, totalBytes: 120_000 }),
          },
        },
      },
      run: async () => typeInto(":td"),
    },
    {
      name: "block-collapsed",
      narrow: false,
      props: {},
      run: async () => {
        await typeInto("Use :td");
        await userEvent.keyboard("{Enter}");
      },
    },
    {
      name: "block-expanded",
      narrow: false,
      props: {},
      run: async () => {
        await typeInto("Use :td");
        await userEvent.keyboard("{Enter}");
        await userEvent.click(page.getByRole("button", { name: "edit" }));
      },
    },
    {
      name: "narrow-menu-preview-ready",
      narrow: true,
      props: {},
      run: async () => typeInto(":td"),
    },
    {
      name: "narrow-menu-long-skill-truncated",
      narrow: true,
      props: {
        previews: {
          tdd: {
            status: "ready",
            name: "tdd",
            skill: body("tdd", LONG_BODY, { truncated: true, totalBytes: 120_000 }),
          },
        },
      },
      run: async () => typeInto(":td"),
    },
    {
      name: "narrow-block-expanded",
      narrow: true,
      props: {},
      run: async () => {
        await typeInto("Use :td");
        await userEvent.keyboard("{Enter}");
        await userEvent.click(page.getByRole("button", { name: "edit" }));
      },
    },
  ];

  it.each(
    scenarios.flatMap((scenario) => [
      { ...scenario, theme: "light" as const },
      { ...scenario, theme: "dark" as const },
    ]),
  )("$name ($theme)", async ({ name, theme, narrow, props, run }) => {
    using _theme = useTheme(theme);
    await page.viewport(narrow ? 400 : 720, 640);
    await using screen = await render(<Harness {...props} width={narrow ? 376 : 696} />);
    await run(screen.container);
    await expect.poll(() => document.getAnimations().length).toBe(0);
    await capture(screen.container, `${name}.${theme}`);
  });
});
