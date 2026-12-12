import { buildFileLinkParentSuffixByPath } from "@houston-app/shared/fileLinks";
import { parseComposerContextHref } from "@houston-app/shared/composerContextReferences";
import { renderCodexInlineDirectivesAsMarkdown } from "@houston-app/shared/codexMarkdownDirectives";
import {
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  normalizeMarkdownLinkDestination,
} from "@houston-app/shared/markdownLinks";

import {
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  rewriteMarkdownFileUriHref,
  type MarkdownFileLinkMeta,
} from "../../markdown-links";
import { FinishedTextCache } from "./finishedTextCache";

const FILE_SCHEME = /^file:/i;
const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;

export function rewriteFileUriHref(href: string): string | null {
  // Browsers parse some scheme-like text (`d:alert(1)`) as a `file:` URL on
  // Windows, so only destinations authored as file URLs are rewritten.
  return FILE_SCHEME.test(href) ? rewriteMarkdownFileUriHref(href) : null;
}

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

interface FileLinkSources {
  readonly hrefs: ReadonlyArray<string>;
  readonly spans: ReadonlyArray<string>;
}

function scanFileLinkSources(
  text: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
): FileLinkSources {
  const hrefs = extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(text))
    .filter((href) => !parseComposerContextHref(href))
    .map(normalizeMarkdownLinkHrefKey)
    .filter((href) => resolveMarkdownFileLinkMeta(href, cwd, imageBaseDir ?? cwd));
  const spans = extractInlineCodeSpans(text).filter((span) =>
    resolveInlineCodeFileLinkMeta(span, cwd, imageBaseDir ?? cwd),
  );
  return { hrefs, spans };
}

function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
  }
  return cached;
}

function lruSet<V>(cache: Map<string, V>, key: string, value: V, limit: number): V {
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
  return value;
}

// Finished messages and their blocks, one entry each: a long thread's mounted messages at a hundred
// blocks or more apiece fit. An entry keeps its whole text alive, so the texts are bounded too:
// 4 MiB is about two million characters, more than a long thread's finished text.
const FINISHED_SOURCES_LIMIT = 4096;
const FINISHED_SOURCES_MAX_BYTES = 4 * 1024 * 1024;
const finishedSources = new FinishedTextCache<{
  readonly cwd: string | undefined;
  readonly imageBaseDir: string | undefined;
  readonly sources: FileLinkSources;
}>(FINISHED_SOURCES_LIMIT, FINISHED_SOURCES_MAX_BYTES);

function finishedFileLinkSources(
  text: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
): FileLinkSources {
  const cached = finishedSources.get(text);
  if (cached !== undefined && cached.cwd === cwd && cached.imageBaseDir === imageBaseDir) {
    return cached.sources;
  }
  const sources = scanFileLinkSources(text, cwd, imageBaseDir);
  finishedSources.set(text, { cwd, imageBaseDir, sources });
  return sources;
}

// A split message's links are found per block, so finished blocks keep their scans. A streaming
// message's growing last block is scanned without entering the finished cache: its prefixes would
// only evict finished messages. The caller skips this call while the displayed text is unchanged,
// and passes the split of `text` it already has; null scans the whole text, as the base code did.
export function fileLinkSourcesKey(
  text: string,
  isStreaming: boolean,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
  blocks: readonly string[] | null,
): string {
  const parts =
    blocks === null
      ? [
          isStreaming
            ? scanFileLinkSources(text, cwd, imageBaseDir)
            : finishedFileLinkSources(text, cwd, imageBaseDir),
        ]
      : blocks.map((block, index) =>
          isStreaming && index === blocks.length - 1
            ? scanFileLinkSources(block, cwd, imageBaseDir)
            : finishedFileLinkSources(block, cwd, imageBaseDir),
        );
  const hrefs = new Set(parts.flatMap((part) => part.hrefs));
  const spans = new Set(parts.flatMap((part) => part.spans));
  return JSON.stringify([[...hrefs], [...spans]]);
}

type ResolvedFileLinkSources = ReturnType<typeof resolveFileLinkSourcesUncached>;

// Read-only maps shared by every message with the same links; a mounted thread's distinct sets fit.
const RESOLVED_SOURCES_LIMIT = 256;
const resolvedSources = new Map<string, ResolvedFileLinkSources>();

export function resolveFileLinkSources(
  key: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
): ResolvedFileLinkSources {
  const cacheKey = `${cwd}\u0000${imageBaseDir}\u0000${key}`;
  return (
    lruGet(resolvedSources, cacheKey) ??
    lruSet(
      resolvedSources,
      cacheKey,
      resolveFileLinkSourcesUncached(key, cwd, imageBaseDir),
      RESOLVED_SOURCES_LIMIT,
    )
  );
}

function resolveFileLinkSourcesUncached(
  key: string,
  cwd: string | undefined,
  imageBaseDir: string | undefined,
) {
  const [hrefs, spans] = JSON.parse(key) as [string[], string[]];
  const markdownFileLinkMetaByHref = new Map<string, MarkdownFileLinkMeta>();
  for (const href of hrefs) {
    const meta = resolveMarkdownFileLinkMeta(href, cwd, imageBaseDir ?? cwd);
    if (meta) markdownFileLinkMetaByHref.set(href, meta);
  }
  const inlineCodeFileLinkMetaByText = new Map<string, MarkdownFileLinkMeta>();
  for (const span of spans) {
    const meta = resolveInlineCodeFileLinkMeta(span, cwd, imageBaseDir ?? cwd);
    if (meta) inlineCodeFileLinkMetaByText.set(span, meta);
  }
  const fileLinkParentSuffixByPath = buildFileLinkParentSuffixByPath([
    ...[...markdownFileLinkMetaByHref.values()].map((meta) => meta.filePath),
    ...[...inlineCodeFileLinkMetaByText.values()].map((meta) => meta.filePath),
  ]);
  return { markdownFileLinkMetaByHref, inlineCodeFileLinkMetaByText, fileLinkParentSuffixByPath };
}
