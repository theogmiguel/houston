import { skillNameFromBlockInfo } from "@houston-app/shared/composerSkillBlock";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";

/**
 * Backspace or Delete at the edge of a textblock next to a skill block selects the block instead
 * of joining the two, so hidden text is never edited. Returns null when no block is adjacent.
 */
export function selectAdjacentSkillBlock(
  state: EditorState,
  direction: "backward" | "forward",
): NodeSelection | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code === true) return null;
  const atEdge =
    direction === "backward"
      ? $from.parentOffset === 0
      : $from.parentOffset === $from.parent.content.size;
  if (!atEdge) return null;
  const boundary = state.doc.resolve(direction === "backward" ? $from.before() : $from.after());
  const neighbour = direction === "backward" ? boundary.nodeBefore : boundary.nodeAfter;
  if (!neighbour || !isSkillBlockNode(neighbour)) return null;
  const position = direction === "backward" ? boundary.pos - neighbour.nodeSize : boundary.pos;
  return NodeSelection.create(state.doc, position);
}

function isSkillBlockNode(node: { type: { name: string }; attrs: Record<string, unknown> }) {
  return (
    node.type.name === "codeBlock" &&
    typeof node.attrs.language === "string" &&
    skillNameFromBlockInfo(node.attrs.language) !== null
  );
}
