import { skillBlockLineCount } from "@houston-app/shared/composerSkillBlock";
import {
  NodeViewContent,
  NodeViewWrapper,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";

/**
 * An expanded skill in the composer: a collapsed row that opens into an editable text area.
 * The body stays mounted while collapsed so the editor keeps it in the draft, and a caret that
 * lands inside opens the block so typing is never invisible.
 */
export function ComposerSkillBlockNodeView({
  node,
  editor,
  getPos,
  name,
  selected,
}: NodeViewProps & { readonly name: string }) {
  const t = useT();
  const [opened, setOpened] = useState(false);
  const caretInside = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const position = getPos();
      if (typeof position !== "number") return false;
      const { from, to } = current.state.selection;
      return from > position && to < position + node.nodeSize;
    },
  });
  const expanded = opened || caretInside;
  const lines = skillBlockLineCount(node.textContent);

  const toggle = () => {
    const position = getPos();
    if (typeof position !== "number") return;
    if (expanded) {
      setOpened(false);
      if (caretInside) {
        const after = position + node.nodeSize;
        editor.view.dispatch(
          editor.state.tr.setSelection(Selection.near(editor.state.doc.resolve(after), 1)),
        );
        editor.view.focus();
      }
      return;
    }
    setOpened(true);
    editor
      .chain()
      .focus(position + 1 + node.content.size)
      .run();
  };

  return (
    <NodeViewWrapper
      className={cn(
        "my-1 overflow-hidden rounded-(--r-ctl) border border-(--border) bg-(--raised)",
        selected && "border-(--houston) ring-2 ring-(--houston)/40",
      )}
      data-composer-skill-block={name}
      data-selected={selected ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
    >
      <div
        contentEditable={false}
        data-composer-skill-block-row="true"
        className="flex min-h-7 min-w-0 items-center gap-1.5 px-2 text-headline leading-4"
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t("Skill {name}", { name })}
          onClick={toggle}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-(--r-ctl) text-left text-(--t1) outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-(--houston) transition-transform",
              expanded && "rotate-90",
            )}
          />
          <span className="min-w-0 truncate">{name}</span>
        </button>
        <span className="shrink-0 text-(--houston) text-xs">
          ·{" "}
          {lines === 1 ? t("1 line") : t("{count} lines", { count: lines.toLocaleString("en-US") })}
        </span>
        <span aria-hidden="true" className="text-(--houston) text-xs">
          ·
        </span>
        <button
          type="button"
          onClick={toggle}
          className="shrink-0 cursor-pointer rounded-(--r-ctl) text-(--houston) text-xs outline-none hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {expanded ? t("done") : t("edit")}
        </button>
      </div>
      <div className={cn(!expanded && "hidden")}>
        <pre className="max-h-64 max-w-full overflow-auto border-t border-(--border) px-3 py-2">
          <NodeViewContent<"code">
            as="code"
            className="block min-h-[1lh] font-mono text-xs whitespace-pre-wrap text-inherit [overflow-wrap:anywhere]"
          />
        </pre>
      </div>
    </NodeViewWrapper>
  );
}
