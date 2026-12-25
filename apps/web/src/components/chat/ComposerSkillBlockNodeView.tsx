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
import {
  SKILL_BLOCK_ACTION_CLS,
  SKILL_BLOCK_BODY_CLS,
  SKILL_BLOCK_CODE_CLS,
  SKILL_BLOCK_META_CLS,
  SKILL_BLOCK_ROW_CLS,
  SKILL_BLOCK_SEPARATOR_CLS,
  SKILL_BLOCK_TOGGLE_CLS,
  skillBlockChevronClass,
  skillBlockClass,
} from "../ui/composer-skill-recipes";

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
      className={skillBlockClass(selected)}
      data-composer-skill-block={name}
      data-selected={selected ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
    >
      <div
        contentEditable={false}
        data-composer-skill-block-row="true"
        className={SKILL_BLOCK_ROW_CLS}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t("Skill {name}", { name })}
          onClick={toggle}
          className={SKILL_BLOCK_TOGGLE_CLS}
        >
          <ChevronRightIcon aria-hidden="true" className={skillBlockChevronClass(expanded)} />
          <span className="min-w-0 truncate">{name}</span>
        </button>
        <span className={SKILL_BLOCK_META_CLS}>
          ·{" "}
          {lines === 1 ? t("1 line") : t("{count} lines", { count: lines.toLocaleString("en-US") })}
        </span>
        <span aria-hidden="true" className={SKILL_BLOCK_SEPARATOR_CLS}>
          ·
        </span>
        <button type="button" onClick={toggle} className={SKILL_BLOCK_ACTION_CLS}>
          {expanded ? t("done") : t("edit")}
        </button>
      </div>
      <div className={cn(!expanded && "hidden")}>
        <pre className={SKILL_BLOCK_BODY_CLS}>
          <NodeViewContent<"code"> as="code" className={SKILL_BLOCK_CODE_CLS} />
        </pre>
      </div>
    </NodeViewWrapper>
  );
}
