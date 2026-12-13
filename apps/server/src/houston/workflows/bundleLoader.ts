// An approved workflow runs from memory, never from the disk. The signed bundle's sources are
// registered here by path, and the module loader is answered from them: the files a workflow may
// import are exactly the files it was approved with, and their text is the text that was signed,
// not whatever the disk holds when Node gets round to reading it.
import * as NodeModule from "node:module";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the module hooks are synchronous and decide on paths.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { specifierKind } from "./bundleSyntax.ts";

/** The `?n` a reloaded module's address ends in. */
export const RELOAD_SUFFIX = /\?\d+$/;
const RESOLVE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs", ".json"] as const;
// A TypeScript file imports its sibling `x.ts` as `./x.js`.
const SOURCE_FOR_COMPILED: Readonly<Record<string, string>> = { ".js": ".ts", ".mjs": ".mts" };
const TYPESCRIPT_FILE = /\.m?ts$/;
const JSON_FILE = /\.json$/;
// Enough names to see which file was meant without a refusal the size of the bundle.
const LISTED_PATHS = 12;

interface Registered {
  /** The directory of the bundle: the bundles directory and the hash. */
  readonly directory: string;
  readonly source: string;
  /** What the module loader gets, computed on first use for a TypeScript file. */
  javaScript: string | undefined;
}

/** Every file of every registered bundle, by the path it would have if it were on disk. */
const files = new Map<string, Registered>();
const directories = new Set<string>();

/** Registers `bundle` under `root`/`hash` and returns the path of its entry file. */
export const registerBundle = (
  root: string,
  hash: string,
  bundle: ReadonlyArray<{ readonly path: string; readonly source: string }>,
): string => {
  const directory = NodePath.join(NodePath.resolve(root), hash);
  directories.add(directory);
  for (const file of bundle) {
    files.set(NodePath.join(directory, file.path), {
      directory,
      source: file.source,
      javaScript: undefined,
    });
  }
  return NodePath.join(directory, bundle[0]!.path);
};

/** The files of the registered bundle at `directory`, by path relative to it. */
export const filesOf = (directory: string): ReadonlyArray<readonly [string, string]> =>
  [...files]
    .filter(([, registered]) => registered.directory === directory)
    .map(([file, registered]) => [NodePath.relative(directory, file), registered.source] as const);

/** Forgets every registered bundle. */
export const clearBundles = () => {
  files.clear();
  directories.clear();
};

/** The registered bundle a file path is in, or undefined. */
export const bundleOf = (file: string): string | undefined => {
  const registered = files.get(file);
  return registered?.directory;
};

/** The path a module address names, without a `?n`, or undefined for an address that is not a file. */
export const pathOfUrl = (url: string): string | undefined =>
  url.startsWith("file:")
    ? NodeURL.fileURLToPath(url.replace(RELOAD_SUFFIX, ""))
    : undefined;

const candidatesFor = (base: string): ReadonlyArray<string> => {
  const compiled = SOURCE_FOR_COMPILED[NodePath.extname(base)];
  return [
    base,
    ...(compiled === undefined
      ? []
      : [base.slice(0, base.length - NodePath.extname(base).length) + compiled]),
    ...RESOLVE_EXTENSIONS.map((extension) => base + extension),
    ...RESOLVE_EXTENSIONS.map((extension) => NodePath.join(base, `index${extension}`)),
  ];
};

export class BundleImportRefused extends Error {
  override readonly name = "BundleImportRefused";
}

/**
 * The registered file `specifier` names from the file `parent`, which is in the bundle at
 * `directory`. Throws, naming the specifier and what is allowed, for anything that is not one of
 * the bundle's files by a relative path, or a Node built-in other than `node:module`.
 */
export const resolveWithin = (
  directory: string,
  parent: string,
  specifier: string,
): { readonly kind: "file"; readonly path: string } | { readonly kind: "builtin" } => {
  const kind = specifierKind(specifier);
  if (kind === "builtin") {
    if (specifier === "node:module" || specifier === "module") {
      throw new BundleImportRefused(
        `"${specifier}" can load or redirect code that was not approved. A workflow file imports only the files approved with it, by a relative path, and Node built-ins other than node:module.`,
      );
    }
    return { kind: "builtin" };
  }
  if (kind !== "relative") {
    throw new BundleImportRefused(
      `"${specifier.slice(0, 80)}" is ${kind === "package" ? "a package" : "an absolute path or URL"}. A workflow file imports only the files approved with it, by a relative path, and Node built-ins.`,
    );
  }
  const base = NodePath.resolve(NodePath.dirname(parent), specifier);
  for (const candidate of candidatesFor(base)) {
    if (files.get(candidate)?.directory === directory) return { kind: "file", path: candidate };
  }
  const approved = [...files]
    .filter(([, registered]) => registered.directory === directory)
    .map(([file]) => NodePath.relative(directory, file));
  throw new BundleImportRefused(
    `"${specifier}" from ${NodePath.relative(directory, parent)} is not one of the files approved with this workflow (${approved.slice(0, LISTED_PATHS).join(", ")}${approved.length > LISTED_PATHS ? ", …" : ""}). Approve it with the file: it must exist, inside the workflows folder, when the file is approved.`,
  );
};

/** What the module loader gets for a registered file, or undefined for any other path. */
export const sourceOf = (
  file: string,
  stripTypes: (source: string) => string,
): { readonly format: "module" | "json"; readonly source: string } | undefined => {
  const registered = files.get(file);
  if (registered === undefined) return undefined;
  if (JSON_FILE.test(file)) return { format: "json", source: registered.source };
  registered.javaScript ??= TYPESCRIPT_FILE.test(file)
    ? stripTypes(registered.source)
    : registered.source;
  return { format: "module", source: registered.javaScript };
};

/** Node's own stripper, which leaves every character where it was, so a stack names the real line. */
export const stripTypes = (source: string): string => NodeModule.stripTypeScriptTypes(source);
