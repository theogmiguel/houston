import type { ChatAttachment } from "@houston-app/contracts";
import { assistantCitationsToPlainText } from "@houston-app/shared/assistantCitations";
import { replaceComposerContextReferences } from "@houston-app/shared/composerContextReferences";
import { truncate } from "@houston-app/shared/String";

import { collectComposerModelMentions } from "../composerModelMentions.ts";

export interface ThreadTitleSeedInput {
  readonly text: string;
  readonly attachments: ReadonlyArray<Pick<ChatAttachment, "type" | "name">>;
  readonly fallbackLabels?: ReadonlyArray<string | null | undefined>;
}

const WHITESPACE_RUN = /\s+/gu;
const FENCE_LINE = /^[ \t]{0,3}(?:`{3,}|~{3,})[^\n]*$/u;
const HORIZONTAL_RULE_LINE = /^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/u;
const LINE_MARKER =
  /^[ \t]*(?:#{1,6}[ \t]+|(?:>[ \t]?)+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)/u;
const IMAGE_OR_LINK = /!?\[([^\]\n]*)\]\([^)\n]*\)/gu;
const INLINE_CODE = /`+([^`\n]+)`+/gu;
const STAR_EMPHASIS = /(?<![\p{L}\p{N}/*])(\*{1,3})(?=\S)([^*\n]*?\S)\1(?![\p{L}\p{N}])/gu;
const UNDERSCORE_EMPHASIS = /(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^_\n]*?\S)\1(?![\p{L}\p{N}_])/gu;
const STRIKETHROUGH = /~~(?=\S)([^~\n]*?\S)~~/gu;

function normalizeTitleSeed(value: string): string {
  return assistantCitationsToPlainText(value).trim().replace(WHITESPACE_RUN, " ");
}

/**
 * The words of a Markdown source line by line: fences, rules and block markers go, and links,
 * code spans and emphasis keep their text. A prompt that opens with an expanded skill or a
 * pasted document then titles the thread by its words, not by its syntax.
 */
export function stripMarkdownSyntax(value: string): string {
  const lines: string[] = [];
  for (const line of value.split("\n")) {
    if (FENCE_LINE.test(line) || HORIZONTAL_RULE_LINE.test(line)) continue;
    lines.push(line.replace(LINE_MARKER, ""));
  }
  return lines
    .join("\n")
    .replace(IMAGE_OR_LINK, "$1")
    .replace(INLINE_CODE, "$1")
    .replace(STAR_EMPHASIS, "$2")
    .replace(UNDERSCORE_EMPHASIS, "$2")
    .replace(STRIKETHROUGH, "$1");
}

function modelMentionsAsSlugs(value: string): string {
  let result = "";
  let cursor = 0;
  for (const mention of collectComposerModelMentions(value)) {
    result += value.slice(cursor, mention.start) + mention.model;
    cursor = mention.end;
  }
  return result + value.slice(cursor);
}

export function threadTitleTextFromPrompt(value: string): string {
  const imageIds = new Set<string>();
  const prose = replaceComposerContextReferences(value, (reference) => {
    if (reference.kind === "image") {
      imageIds.add(reference.contextId);
      return "";
    }
    return reference.label;
  });
  return (
    normalizeTitleSeed(stripMarkdownSyntax(modelMentionsAsSlugs(prose))) ||
    (imageIds.size > 0 ? (imageIds.size === 1 ? "Attached image" : "Attached images") : "")
  );
}

export function deriveThreadTitleSeed(input: ThreadTitleSeedInput): string {
  const text = threadTitleTextFromPrompt(input.text);
  if (text.length > 0) {
    return truncate(text);
  }

  const images = input.attachments.filter((attachment) => attachment.type === "image");
  if (images.length > 0) {
    return images.length === 1 ? "Attached image" : "Attached images";
  }

  const attachmentName = normalizeTitleSeed(input.attachments[0]?.name ?? "");
  if (attachmentName.length > 0) {
    return truncate(`File: ${attachmentName}`);
  }

  for (const label of input.fallbackLabels ?? []) {
    const normalized = normalizeTitleSeed(label ?? "");
    if (normalized.length > 0) {
      return truncate(normalized);
    }
  }

  return "New thread";
}
