import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { buildHelpIndex, parseHelpDocument, type HelpIndex } from "./helpDocs.ts";

/** Folder name the build copies docs/user into, beside the server bundle. */
export const BUNDLED_HELP_DOCS_DIRECTORY = "docs";

// This file sits at apps/server/src/houston/help, five levels under the repository root.
const REPOSITORY_ROOT_FROM_HERE = "../../../../..";

/**
 * Where the user docs can be: beside the server bundle in an installed build, or the repository's
 * docs/user when the server runs from source.
 */
export const helpDocsDirectories = Effect.fn("HelpDocs.directories")(function* (
  here: string = import.meta.dirname,
) {
  const path = yield* Path.Path;
  return [
    path.resolve(here, BUNDLED_HELP_DOCS_DIRECTORY),
    path.resolve(here, REPOSITORY_ROOT_FROM_HERE, "docs", "user"),
  ];
});

/** The docs never change while the server runs, so each folder is read once. */
const indexes = new Map<string, HelpIndex>();

export class HelpDocsUnavailableError extends Data.TaggedError("HelpDocsUnavailableError")<{
  readonly directories: ReadonlyArray<string>;
}> {
  override get message() {
    return `Houston's user documentation is not installed: no Markdown files in ${this.directories.join(" or ")}. The build copies docs/user into "${BUNDLED_HELP_DOCS_DIRECTORY}" beside the server.`;
  }
}

export class HelpDocsUnreadableError extends Data.TaggedError("HelpDocsUnreadableError")<{
  readonly file: string;
  readonly cause: unknown;
}> {
  override get message() {
    return `Houston's user documentation page ${this.file} could not be read (${String(this.cause)}); expected a readable Markdown file. Reinstall Houston if the file is missing or unreadable.`;
  }
}

/**
 * Reads the first folder that holds Markdown pages; fails naming every folder it tried, or the
 * page it could not read. A failed read is not cached, so the next search tries again.
 */
export const loadHelpIndex = Effect.fn("HelpDocs.load")(function* (
  directories: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const directory of directories) {
    const cached = indexes.get(directory);
    if (cached !== undefined) return cached;
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    const pages = names.filter((name) => name.endsWith(".md")).toSorted();
    if (pages.length === 0) continue;
    const sections = [];
    for (const name of pages) {
      const file = path.join(directory, name);
      const markdown = yield* fs
        .readFileString(file)
        .pipe(Effect.mapError((cause) => new HelpDocsUnreadableError({ file, cause })));
      sections.push(...parseHelpDocument(name.slice(0, -".md".length), markdown));
    }
    const index = buildHelpIndex(sections);
    indexes.set(directory, index);
    return index;
  }
  return yield* new HelpDocsUnavailableError({ directories });
});
