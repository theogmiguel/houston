/** The frozen inputs of the streaming gates: reply text, delta size and rate, prompt directive. */

import { makeRandom } from "../../apps/server/scripts/db-load/random.ts";

export const REPLY_BYTES = 30 * 1024;
export const DELTAS_PER_SECOND = 20;
/** 615 deltas per reply, about 31 s at the fixed rate. */
export const DELTA_BYTES = 50;
export const REPLY_END_MARK = "PERF-REPLY-END";

const WORDS = (
  "the request reaches server thread and each event is written before client reads it " +
  "so a slow subscriber never blocks projection while renderer keeps one row per message " +
  "which means cost grows with length of reply rather than number of open threads"
).split(" ");

/**
 * The same markdown on every call: headings, paragraphs, a list, a code fence and a table,
 * ASCII only, exactly REPLY_BYTES long and ending with REPLY_END_MARK.
 */
export function buildReply(): string {
  const random = makeRandom(0x9e27);
  const word = () => WORDS[random.int(0, WORDS.length - 1)]!;
  const sentence = () => {
    const text = Array.from({ length: random.int(8, 16) }, word).join(" ");
    return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
  };
  const section = (index: number) =>
    [
      `## Step ${index}: ${word()} ${word()}`,
      "",
      `${sentence()} ${sentence()}\n${sentence()} **${word()} ${word()}** ${sentence()}`,
      "",
      `- ${sentence()}`,
      `- \`${word()}_${word()}\` ${sentence()}`,
      `- ${sentence()}`,
      "",
      "```ts",
      `export function ${word()}${index}(input: ReadonlyArray<number>) {`,
      `  return input.filter((value) => value > ${index}).map((value) => value * 2);`,
      "}",
      "```",
      "",
      "| Field | Value | Note |",
      "| --- | ---: | --- |",
      `| ${word()} | ${random.int(1, 999)} | ${word()} ${word()} |`,
      `| ${word()} | ${random.int(1, 999)} | ${word()} ${word()} |`,
      "",
      "",
    ].join("\n");
  const tail = `\n\n${REPLY_END_MARK}\n`;
  let body = "";
  for (let index = 1; body.length < REPLY_BYTES; index += 1) body += section(index);
  return `${body.slice(0, REPLY_BYTES - tail.length)}${tail}`;
}

export function chunkReply(reply: string, size = DELTA_BYTES): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < reply.length; index += size) {
    chunks.push(reply.slice(index, index + size));
  }
  return chunks;
}

/** What a prompt asks of the scripted agent; any other prompt gets a one-line answer. */
export const streamDirective = (replies: number) => `[[perf-stream replies=${replies}]]`;

export function parseStreamDirective(prompt: string): number | undefined {
  const match = [...prompt.matchAll(/\[\[perf-stream replies=(\d+)\]\]/gu)].at(-1);
  const replies = match === undefined ? 0 : Number(match[1]);
  return replies >= 1 ? replies : undefined;
}
